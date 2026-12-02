'use strict';

// Aceitar uma mensagem para envio (C3): as mesmas regras para a API v1 e para o
// envio de teste da tela. Só grava na fila; quem envia é o despachante.

const { erro } = require('../erros');
const telefone = require('../seguranca/telefone');
const repo = require('./repositorio');
const regras = require('../canais/regras');

const TEXTO_MAXIMO = 4096;
const LEGENDA_MAXIMA = 1024;
const TIPOS_COM_ARQUIVO = new Set(['imagem', 'documento', 'audio']); // vídeo fica para depois (§10.1)
const CORRELACAO_MAXIMA = 128;
const METADADOS_MAXIMO_BYTES = 4096;

// Mídia (§10): tipo imagem/documento/audio com midiaId de um arquivo já guardado (midias/armazem.js);
// o texto, quando vem, é a legenda.
function aceitarEnvio(db, { empresaId, canalId, para, tipo = 'texto', texto, origem, aplicacaoId = null, usuarioId = null,
  correlacaoId = null, metadados = {}, exigirConectado = false, midiaId = null, grupoRef = null, loteItemId = null, parte = null }) {
  const canal = db.prepare('SELECT * FROM canais WHERE id = ?').get(String(canalId || ''));
  if (!canal) throw erro('nao_encontrado', 'Canal não encontrado.');
  const usaCanal = canal.empresa_dona_id === empresaId
    || db.prepare('SELECT 1 FROM canal_empresas WHERE canal_id = ? AND empresa_id = ?').get(canal.id, empresaId);
  if (!usaCanal) throw erro('canal_nao_autorizado', 'Sua empresa não usa este canal.');

  if (tipo !== 'texto' && !TIPOS_COM_ARQUIVO.has(tipo)) throw erro('recurso_nao_suportado', 'Vídeo ainda não é enviado pelo IA Talk.');
  if (tipo !== 'texto' && !midiaId) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { arquivo: 'Envie o arquivo.' } });
  const campos = {};
  const corpo = String(texto ?? '').trim();
  if (tipo === 'texto' && !corpo) campos.texto = 'Escreva a mensagem.';
  else if (tipo === 'texto' && corpo.length > TEXTO_MAXIMO) campos.texto = `Use no máximo ${TEXTO_MAXIMO} caracteres.`;
  else if (tipo !== 'texto' && corpo.length > LEGENDA_MAXIMA) campos.legenda = `Use no máximo ${LEGENDA_MAXIMA} caracteres.`;
  const destinoGrupo = grupoRef !== null;
  if (destinoGrupo) {
    if (!/^\d+(?:-\d+)?@g\.us$/.test(String(grupoRef || '')) || String(para) !== String(grupoRef)) campos.para = 'Informe um grupo corporativo válido.';
    else if (!db.prepare(`SELECT 1 FROM conversas_whatsapp cw JOIN conversa_canais cc ON cc.conversa_whatsapp_id = cw.id
      WHERE cw.empresa_id = ? AND cw.grupo_ref = ? AND cw.tipo = 'grupo' AND cw.importacao = 'corporativa'
        AND cw.situacao = 'ativa' AND cc.canal_id = ? AND cc.participa = 1 AND cc.observa = 1`).get(empresaId, grupoRef, canal.id)) {
      campos.para = 'O grupo não está ativo neste número.';
    }
  } else if (!telefone.valido(para)) campos.para = 'Informe o número com DDI e DDD (ex.: +5565999990000).';
  if (correlacaoId !== null && String(correlacaoId).length > CORRELACAO_MAXIMA) campos.correlacao_id = `Use no máximo ${CORRELACAO_MAXIMA} caracteres.`;
  if (metadados !== null && (typeof metadados !== 'object' || Array.isArray(metadados))) campos.metadados = 'Use um objeto JSON.';
  else if (Buffer.byteLength(JSON.stringify(metadados || {})) > METADADOS_MAXIMO_BYTES) campos.metadados = 'Metadados acima de 4 KB.';
  if (Object.keys(campos).length) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos });

  if (canal.envio_modo === 'desligado') throw erro('envio_desligado', 'O envio está desligado neste canal. A administração da plataforma liga quando for liberado.');
  if (!canal.ligado) throw erro('canal_desconectado', 'O canal está parado. Conecte-o antes de enviar.');
  if (exigirConectado && canal.estado !== 'conectado') throw erro('canal_desconectado', 'Conecte o canal antes de enviar.');

  const destino = destinoGrupo ? String(grupoRef) : telefone.normalizar(para);
  if (!destinoGrupo && !regras.podeEnviarPara(canal, destino)) {
    throw erro('sem_permissao', 'Este canal envia só para os números de teste da lista.', { campos: { para: 'Fora da lista de teste.' } });
  }
  // Grupo em canal de teste (§17.4): a API não envia; a resposta do atendente no grupo segue como antes.
  if (destinoGrupo && origem === 'api' && !regras.podeEnviarParaGrupoPelaApi(canal)) {
    throw erro('sem_permissao', regras.TEXTOS.grupoEmTeste, { campos: { destino: 'Canal em modo de teste: grupo não recebe pela API.' } });
  }

  return repo.criar(db, {
    empresaId, canalId: canal.id, aplicacaoId, usuarioId, origem, destino, tipo, conteudo: corpo || null, midiaId,
    correlacaoId: correlacaoId === null ? null : String(correlacaoId), metadados: metadados || {},
    detalhe: origem === 'teste_tela' ? 'Envio de teste pela tela.' : null, loteItemId, parte,
  });
}

module.exports = { aceitarEnvio, TEXTO_MAXIMO, LEGENDA_MAXIMA };
