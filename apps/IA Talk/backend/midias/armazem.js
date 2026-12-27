'use strict';

// P1 (docs/contratos.md §10): guarda de mídia. O arquivo vai cifrado (AES-256-GCM, chave mestra) para
// <dados>/midias/<empresa>/<AAAA-MM>/<id>.bin; no banco só a descrição. O tipo vale pelo CONTEÚDO
// (lib/midia, G4), nunca pelo nome ou pelo que o remetente declarou. Sem caminho = não guardado
// (motivo: grande, recusado, falhou, com motivo_detalhe desde a migração 20) ou removido manualmente.
// Recebido e enviado têm listas diferentes: guardar o que chegou (ex.: vídeo) não habilita enviá-lo.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { novoId, agora } = require('../ids');
const { erro } = require('../erros');
const { cifrarBytes, decifrarBytes } = require('../seguranca/cifra');
const { detectarMime } = require('../lib/midia');
const { CAPACIDADES_WWEB } = require('../provedores/wweb');

const MAX_BYTES = CAPACIDADES_WWEB.max_midia_bytes; // envio
const MAX_RECEBIDO_BYTES = config.maxMidiaRecebidaBytes();
const MB_RECEBIDO = Math.floor(MAX_RECEBIDO_BYTES / (1024 * 1024));
const MIMES_ACEITOS = new Set(CAPACIDADES_WWEB.mimes_aceitos);
// Tipos reconhecidos no que CHEGOU pelo WhatsApp (os demais são guardados como genéricos): os de envio e mais vídeo MP4, áudio M4A, GIF e PowerPoint.
// Todos detectáveis pelo conteúdo (lib/midia); continuam saindo com nosniff e sandbox (rotas/atendimento.js).
const MIMES_GUARDA_RECEBIDOS = new Set([...MIMES_ACEITOS, 'video/mp4', 'audio/mp4', 'image/gif',
  'application/zip', 'application/msword', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation']);
// Texto claro de cada motivo (contrato §10.2). Nunca diz que o conteúdo foi preservado quando não foi.
const DETALHES = Object.freeze({
  acima_do_limite: `Arquivo acima de ${MB_RECEBIDO} MB: não foi baixado nem guardado.`,
  tipo_nao_suportado: 'Tipo de arquivo não aceito para guarda (por segurança): o conteúdo não foi guardado.',
  arquivo_vazio: 'O WhatsApp entregou o arquivo vazio: nada foi guardado.',
  download_falhou: 'O WhatsApp não entregou o arquivo: o conteúdo não foi guardado.',
  tempo_esgotado: 'O download do arquivo passou do tempo de espera: o conteúdo não foi guardado.',
  erro_armazenamento: 'Falha ao gravar o arquivo no servidor: o conteúdo não foi guardado.',
});
const TEXTOS_MOTIVO = Object.freeze({
  grande: DETALHES.acima_do_limite,
  recusado: DETALHES.tipo_nao_suportado,
  falhou: DETALHES.download_falhou,
  ausente: 'O arquivo não foi encontrado no armazenamento do servidor.',
  expirado: 'Arquivo apagado anteriormente pela regra antiga de prazo de guarda.',
});
// A coluna existente é obrigatória; este valor representa guarda sem vencimento automático.
const SEM_VENCIMENTO = '9999-12-31T23:59:59.999Z';

const tipoDoMime = (mime) => {
  const m = String(mime);
  return m.startsWith('image/') ? 'imagem' : m.startsWith('audio/') ? 'audio' : m.startsWith('video/') ? 'video' : 'documento';
};
const previaDaMidia = (tipo) => ({ imagem: '📎 Imagem', audio: '🎤 Áudio', documento: '📎 Documento', video: '📎 Vídeo' }[tipo] || '📎 Arquivo');
const nomeSeguro = (nome, padrao = 'arquivo') => String(nome || '').replace(/[\\/\u0000-\u001f"<>|:*?]/g, '_').trim().slice(0, 120) || padrao;
const dirMidias = () => path.join(config.DIR_DADOS, 'midias');

// Confere tamanho e tipo real. Devolve { mime, tipo } ou lança 413/422 no formato do contrato.
// recebido: arquivo que chegou pelo WhatsApp. Nenhum tipo é recusado (decisão de 27/12/2026): o que não é
// reconhecido entra como application/octet-stream, que nunca abre no navegador, só baixa. O limite é o tamanho.
// Log do Protheus traz caracteres de controle soltos e pode vir em UTF-16: continua reconhecido como texto.
const MIME_GENERICO = 'application/octet-stream';
const MAX_CONTROLE_TEXTO = 0.05;
function _pareceTexto(buf) {
  if ((buf[0] === 0x4d && buf[1] === 0x5a) || (buf[0] === 0x7f && buf.toString('latin1', 1, 4) === 'ELF')) return false;
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) return true; // UTF-16
  let controle = 0;
  for (const b of buf) if (b < 0x20 && !(b >= 0x09 && b <= 0x0d) && b !== 0x1a && b !== 0x1b) controle++;
  return controle <= buf.length * MAX_CONTROLE_TEXTO;
}

function _ehOle2(buf) {
  return buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0
    && buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1;
}

function conferirArquivo(dados, { recebido = false, nome = '' } = {}) {
  if (!Buffer.isBuffer(dados) || !dados.length) throw erro('requisicao_invalida', 'Envie o arquivo.', { campos: { arquivo: 'Arquivo vazio.' } });
  if (dados.length > (recebido ? MAX_RECEBIDO_BYTES : MAX_BYTES)) throw erro('arquivo_grande', `O arquivo passa de ${recebido ? MB_RECEBIDO : 16} MB.`, { status: 413 });
  let mime = detectarMime(dados);
  if (!mime && recebido && /\.(?:txt|log|csv)$/i.test(String(nome || '')) && _pareceTexto(dados)) {
    mime = /\.csv$/i.test(nome) ? 'text/csv' : 'text/plain';
  } else if (!mime && recebido && _ehOle2(dados)) {
    if (/\.doc$/i.test(String(nome || ''))) mime = 'application/msword';
    else if (/\.xls$/i.test(String(nome || ''))) mime = 'application/vnd.ms-excel';
  }
  if (recebido && !MIMES_GUARDA_RECEBIDOS.has(mime)) mime = MIME_GENERICO;
  if (!recebido && !MIMES_ACEITOS.has(mime)) throw erro('tipo_nao_suportado', 'Este tipo de arquivo não pode ser enviado pelo WhatsApp do IA Talk.', { status: 422 });
  return { mime, tipo: tipoDoMime(mime) };
}

// Erro ao guardar um arquivo recebido → { motivo, detalhe } da linha indisponível, ou null (erro de
// banco: quem chama repassa). Cobre validação do arquivo e falha de escrita no disco.
function motivoDoErro(err) {
  if (err?.codigo === 'arquivo_grande') return { motivo: 'grande', detalhe: 'acima_do_limite' };
  if (err?.codigo === 'tipo_nao_suportado') return { motivo: 'recusado', detalhe: 'tipo_nao_suportado' };
  if (err?.codigo === 'requisicao_invalida') return { motivo: 'falhou', detalhe: 'arquivo_vazio' };
  if (typeof err?.code === 'string' && /^E[A-Z]+$/.test(err.code) && !/^SQLITE/.test(err.code)) return { motivo: 'falhou', detalhe: 'erro_armazenamento' };
  return null;
}

// Guarda um arquivo já conferido (ou confere aqui). Devolve a linha gravada.
// recebido: chegou pelo WhatsApp (lista de guarda). Lança o erro de validação ou de disco.
function guardar(db, { empresaId, canalId = null, conversaId = null, direcao, nome, dados, voz = false, recebido = false, agoraMs = Date.now() }) {
  const { mime } = conferirArquivo(dados, { recebido, nome });
  const id = novoId('midia');
  const relativo = path.join(empresaId, new Date(agoraMs).toISOString().slice(0, 7), `${id}.bin`);
  const absoluto = path.join(dirMidias(), relativo);
  fs.mkdirSync(path.dirname(absoluto), { recursive: true });
  fs.writeFileSync(absoluto, cifrarBytes(dados), { flag: 'wx' });
  try {
    db.prepare(`INSERT INTO midias (id, empresa_id, canal_id, conversa_id, direcao, nome, mime, tamanho, voz, sha256, caminho, criada_em, expira_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, canalId, conversaId, direcao, nomeSeguro(nome), mime, dados.length, voz ? 1 : 0,
      crypto.createHash('sha256').update(dados).digest('hex'), relativo.split(path.sep).join('/'), new Date(agoraMs).toISOString(),
      SEM_VENCIMENTO);
  } catch (err) {
    fs.rmSync(absoluto, { force: true }); // sem linha no banco, o arquivo não fica órfão
    throw err;
  }
  return buscar(db, empresaId, id);
}

// Mídia que não foi guardada (grande, recusada, falhou): a mensagem aparece com a explicação.
// detalhe: chave de DETALHES (migração 20); sem a coluna, fica só o motivo curto.
function registrarIndisponivel(db, { empresaId, canalId = null, conversaId = null, direcao = 'entrada', nome, mime = null, tamanho = 0, voz = false, motivo, detalhe = null }) {
  const id = novoId('midia');
  const t = agora();
  db.prepare(`INSERT INTO midias (id, empresa_id, canal_id, conversa_id, direcao, nome, mime, tamanho, voz, motivo, criada_em, expira_em)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, empresaId, canalId, conversaId, direcao, nomeSeguro(nome), mime, tamanho, voz ? 1 : 0, motivo, t, t);
  if (detalhe && DETALHES[detalhe] && temDetalhe(db)) db.prepare('UPDATE midias SET motivo_detalhe = ? WHERE id = ?').run(detalhe, id);
  return buscar(db, empresaId, id);
}

// A coluna motivo_detalhe só existe a partir da migração 20 (bancos parciais dos testes antigos).
const _comDetalhe = new WeakMap();
function temDetalhe(db) {
  if (!_comDetalhe.has(db)) _comDetalhe.set(db, db.prepare("SELECT 1 FROM pragma_table_info('midias') WHERE name = 'motivo_detalhe'").get() != null);
  return _comDetalhe.get(db);
}

function buscar(db, empresaId, id) {
  return db.prepare('SELECT * FROM midias WHERE id = ? AND empresa_id = ?').get(String(id || ''), empresaId) || null;
}

// Datas de vencimento antigas não tornam um arquivo ainda existente indisponível.
const disponivel = (m) => !!m?.caminho && !m.apagada_em && fs.existsSync(path.join(dirMidias(), m.caminho));

// Forma pública (§10.2).
function paraMidia(m, agoraMs = Date.now()) {
  if (!m) return null;
  const ok = disponivel(m, agoraMs);
  const motivo = ok ? null : (m.motivo || (m.caminho && !m.apagada_em ? 'ausente' : 'expirado'));
  return { id: m.id, nome: m.nome, mime: m.mime, tamanho: m.tamanho, voz: !!m.voz, disponivel: ok,
    motivo, motivo_texto: ok ? null : (DETALHES[m.motivo_detalhe] || TEXTOS_MOTIVO[motivo] || null), expira_em: null,
    // Fase 4 (aditivo): só aparece quando o áudio passou pela transcrição.
    ...(m.transcricao_status ? { transcricao: { status: m.transcricao_status, texto: m.transcricao_texto || null } } : {}) };
}

// Conteúdo decifrado, ou null se não está disponível.
function ler(m) {
  if (!disponivel(m)) return null;
  try { return decifrarBytes(fs.readFileSync(path.join(dirMidias(), m.caminho))); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

// Tira o arquivo do disco quando a gravação da mensagem não aconteceu (a linha voltou com a transação).
function descartar(m) {
  if (m?.caminho) fs.rmSync(path.join(dirMidias(), m.caminho), { force: true });
}

// Compatibilidade com chamadores antigos: a guarda não expira automaticamente.
function apagarVencidas() { return 0; }

module.exports = {
  MAX_BYTES, MAX_RECEBIDO_BYTES, MIMES_ACEITOS, MIMES_GUARDA_RECEBIDOS, DETALHES, SEM_VENCIMENTO, conferirArquivo, motivoDoErro, guardar, registrarIndisponivel, buscar, paraMidia, ler,
  apagarVencidas, descartar, tipoDoMime, previaDaMidia, nomeSeguro, disponivel,
};
