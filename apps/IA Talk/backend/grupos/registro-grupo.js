'use strict';

// PROVA ISOLADA (Fase 1, docs/especificacao-modelo-dados-fase1.md §1.1–§1.3): registro das mensagens
// de grupos corporativos e das observações de cada sessão. Não está ligada ao supervisor, ao provedor
// nem a rota alguma, e o esquema abaixo NÃO é migração: só os testes o aplicam, em banco temporário.
// Regras:
//  - grupo só é registrado se UMA empresa do canal o marcou como corporativo; fora disso nada do
//    conteúdo nem do grupo é gravado, só a contagem do canal (como o modo de teste);
//  - observação por sessão: chave (canal_id, id_provedor). O mesmo evento repetido na mesma sessão
//    não cria nada; sessões diferentes nunca se fundem (D1 pendente): mesmo id final vira outra
//    mensagem marcada como possível duplicata (regra conservadora do Codex, lib/possiveis-duplicatas);
//  - nada some sem rastro: o que não pode ser gravado com segurança num grupo corporativo vira um
//    sinal (contagem por motivo, sem conteúdo), e o que pode ser gravado sem chave fica marcado;
//  - origem de mensagem própria só é afirmada com prova (ver _origemPropria e concluirOrigens);
//  - autor: telefone (@c.us) e código interno (@lid) em campos separados, nunca misturados.

const { comparar } = require('../lib/possiveis-duplicatas');
const { planejarLote } = require('../lib/recuperacao-grupo');
const { novoId, agora } = require('../ids');
const armazemMidias = require('../midias/armazem');
const gruposCorporativos = require('../grupos-corporativos');
const associacaoAtendimento = require('./associacao-atendimento');
const recebimento = require('../recebimento');

const ESQUEMA_PROVA = `
  CREATE TABLE conversas_whatsapp (
    id             TEXT PRIMARY KEY,
    empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    tipo           TEXT NOT NULL CHECK (tipo IN ('individual', 'grupo')),
    canal_id       TEXT REFERENCES canais(id) ON DELETE CASCADE,
    contato_id     TEXT REFERENCES contatos(id) ON DELETE CASCADE,
    grupo_ref      TEXT,
    nome           TEXT,
    importacao     TEXT NOT NULL CHECK (importacao IN ('corporativa', 'pendente', 'ignorada')),
    criada_em      TEXT NOT NULL,
    atualizada_em  TEXT NOT NULL,
    CHECK ((tipo = 'grupo' AND grupo_ref IS NOT NULL AND canal_id IS NULL AND contato_id IS NULL)
        OR (tipo = 'individual' AND grupo_ref IS NULL AND canal_id IS NOT NULL AND contato_id IS NOT NULL))
  );
  CREATE UNIQUE INDEX idx_cw_grupo ON conversas_whatsapp (empresa_id, grupo_ref) WHERE tipo = 'grupo';
  CREATE UNIQUE INDEX idx_cw_individual ON conversas_whatsapp (canal_id, contato_id) WHERE tipo = 'individual';

  CREATE TABLE conversa_canais (
    conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
    canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    participa             INTEGER NOT NULL DEFAULT 1 CHECK (participa IN (0, 1)),
    primeira_vez_em       TEXT NOT NULL,
    ultima_vez_em         TEXT NOT NULL,
    saiu_em               TEXT,
    PRIMARY KEY (conversa_whatsapp_id, canal_id)
  );

  CREATE TABLE conversa_mensagens (
    id                    TEXT PRIMARY KEY,
    conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
    direcao               TEXT NOT NULL CHECK (direcao IN ('entrada', 'saida')),
    -- 'fora_da_central' = própria que comprovadamente não saiu pela central do Talk (celular ou outro
    -- aparelho conectado, como o IA Command no número compartilhado). 'celular' não é comprovável.
    origem                TEXT NOT NULL CHECK (origem IN ('recebida', 'central', 'fora_da_central', 'desconhecida')),
    autor_tipo            TEXT NOT NULL CHECK (autor_tipo IN ('participante', 'proprio', 'desconhecido')),
    autor_telefone        TEXT,
    autor_lid             TEXT,
    tipo                  TEXT NOT NULL,
    texto                 TEXT,
    midia_id              TEXT,
    em                    TEXT NOT NULL,
    mensagem_id           TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
    -- 'formato_desconhecido' = identificador do provedor fora do formato esperado (serve de chave da
    -- sessão, sem id final); 'sem_identificador' = sem chave nenhuma (repetição não detectável).
    identificacao         TEXT NOT NULL DEFAULT 'completa' CHECK (identificacao IN ('completa', 'formato_desconhecido', 'sem_identificador')),
    -- D1 pendente: sem chave nem índice único; a fusão só virá por regra versionada.
    chave_dedup           TEXT,
    chave_versao          INTEGER,
    possivel_duplicata_de TEXT REFERENCES conversa_mensagens(id) ON DELETE SET NULL,
    criada_em             TEXT NOT NULL,
    CHECK (autor_telefone IS NULL OR autor_lid IS NULL)
  );
  CREATE INDEX idx_cm_conversa ON conversa_mensagens (conversa_whatsapp_id, em);
  CREATE UNIQUE INDEX idx_cm_envio ON conversa_mensagens (mensagem_id) WHERE mensagem_id IS NOT NULL;

  CREATE TABLE mensagem_observacoes (
    canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    id_provedor           TEXT NOT NULL,
    conversa_mensagem_id  TEXT NOT NULL REFERENCES conversa_mensagens(id) ON DELETE CASCADE,
    id_final              TEXT,
    forma_autor           TEXT CHECK (forma_autor IN ('c.us', 'lid')),
    via                   TEXT NOT NULL CHECK (via IN ('evento', 'recuperacao', 'criacao', 'envio')),
    observada_em          TEXT NOT NULL,
    PRIMARY KEY (canal_id, id_provedor)
  );
  CREATE INDEX idx_mo_final ON mensagem_observacoes (id_final);
  CREATE INDEX idx_mo_mensagem ON mensagem_observacoes (conversa_mensagem_id);

  -- Observação sem identificador: não tem chave, então cada entrega vira uma linha.
  CREATE TABLE observacoes_sem_identificador (
    id                    TEXT PRIMARY KEY,
    canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    conversa_mensagem_id  TEXT NOT NULL REFERENCES conversa_mensagens(id) ON DELETE CASCADE,
    via                   TEXT NOT NULL,
    observada_em          TEXT NOT NULL
  );

  -- O que não foi gravado num grupo corporativo, por motivo (nunca o conteúdo).
  CREATE TABLE grupo_sinais (
    canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
    conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
    motivo                TEXT NOT NULL CHECK (motivo IN ('conflito_identificador', 'dados_inconsistentes',
                            'conteudo_divergente', 'sem_identificador_na_recuperacao', 'falha_gravacao')),
    quantidade            INTEGER NOT NULL DEFAULT 0,
    primeiro_em           TEXT NOT NULL,
    ultimo_em             TEXT NOT NULL,
    PRIMARY KEY (canal_id, conversa_whatsapp_id, motivo)
  );
`;

function aplicarEsquemaProva(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversas_whatsapp'").get()) return;
  db.exec(ESQUEMA_PROVA);
}

const GRUPO = /^\d+(?:-\d+)?@g\.us$/;
const ID_FINAL = /^[A-Za-z0-9]{6,64}$/;
const VIAS = new Set(['evento', 'recuperacao', 'criacao']);
const MAX_ID = 300;

// Mesma separação do IA Command (channel-store.identidadeRemetente): um único "@", dígitos e um
// domínio conhecido. Qualquer outra coisa não identifica ninguém.
function autorDoGrupo(valor) {
  if (valor == null || valor === '') return { autor_tipo: 'desconhecido', autor_telefone: null, autor_lid: null, forma_autor: null };
  const partes = String(valor).split('@');
  if (partes.length === 2 && /^\d+$/.test(partes[0])) {
    if (partes[1] === 'c.us') return { autor_tipo: 'participante', autor_telefone: partes[0], autor_lid: null, forma_autor: 'c.us' };
    if (partes[1] === 'lid') return { autor_tipo: 'participante', autor_telefone: null, autor_lid: partes[0], forma_autor: 'lid' };
  }
  return { autor_tipo: 'desconhecido', autor_telefone: null, autor_lid: null, forma_autor: null };
}

// Classifica a observação que o adaptador entrega (wweb.js, evento 'observacao_grupo'):
//   { grupoRef: '<n>@g.us', idProvedor: _serialized, idFinal: id.id, propria: fromMe,
//     autor: '<n>@lid' | '<n>@c.us' | null, tipo, texto?, em, via }
// Resultado:
//   { invalida: motivo }               sem grupo/origem confiável: nem dá para saber de qual grupo é;
//   { conflito: motivo }               grupo conhecido, mas os dados se contradizem: só sinal;
//   { inconsistente: motivo }          grupo conhecido, conteúdo sem tipo/horário: só sinal;
//   { identificacao, idProvedor, idFinal }  gravável.
// _serialized de grupo esperado: "<fromMe>_<grupo>_<id.id>[_<autor>]".
function classificar(o) {
  if (!o || typeof o !== 'object') return { invalida: 'observação ausente' };
  if (typeof o.grupoRef !== 'string' || !GRUPO.test(o.grupoRef)) return { invalida: 'grupo inválido' };
  if (typeof o.propria !== 'boolean') return { invalida: 'origem da mensagem não informada' };
  if (!VIAS.has(o.via)) return { invalida: 'via inválida' };
  if (typeof o.tipo !== 'string' || !o.tipo || typeof o.em !== 'string' || Number.isNaN(Date.parse(o.em))) {
    return { inconsistente: 'tipo ou horário inválido' };
  }
  const idFinalInformado = typeof o.idFinal === 'string' && ID_FINAL.test(o.idFinal) ? o.idFinal : null;
  const id = o.idProvedor;
  if (typeof id !== 'string' || !id || id !== id.trim() || id.length > MAX_ID || /\s/.test(id)) {
    return { identificacao: 'sem_identificador', idProvedor: null, idFinal: idFinalInformado };
  }
  // Outro grupo citado no identificador: pode ser mensagem de outra conversa (talvez não autorizada).
  const grupos = id.match(/[\d-]+@g\.us/g) || [];
  if (grupos.some(g => g !== o.grupoRef)) return { conflito: 'identificador cita outro grupo' };
  if (id.startsWith(`${!o.propria}_${o.grupoRef}_`)) return { conflito: 'identificador contradiz mensagem própria/recebida' };
  const prefixo = `${o.propria}_${o.grupoRef}_`;
  if (id.startsWith(prefixo)) {
    const segmento = id.slice(prefixo.length).split('_')[0];
    if (ID_FINAL.test(segmento)) {
      if (o.idFinal != null && o.idFinal !== '' && o.idFinal !== segmento) return { conflito: 'identificador final diverge' };
      return { identificacao: 'completa', idProvedor: id, idFinal: segmento };
    }
  }
  // Formato que a prova não reconhece, sem contradição: a chave da sessão continua valendo,
  // mas sem id final (não entra na marca de possível duplicata).
  return { identificacao: 'formato_desconhecido', idProvedor: id, idFinal: null };
}

class RegistroGrupos {
  // janelaOrigemMs: quanto tempo depois de uma mensagem própria a central ainda pode registrar o envio.
  constructor({ db, janelaOrigemMs = 2 * 60 * 1000, midias = armazemMidias, associacao = associacaoAtendimento }) {
    this.db = db;
    this.janelaOrigemMs = janelaOrigemMs;
    this.midias = midias;
    this.associacao = associacao;
  }

  // Marca o grupo como corporativo na empresa. Quem pode fazer isso (rotina e tela) não está decidido;
  // aqui só os testes chamam.
  autorizarGrupo({ empresaId, grupoRef, nome = null }) {
    if (!GRUPO.test(String(grupoRef || ''))) throw new TypeError('Grupo inválido.');
    const em = agora();
    this.db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, criada_em, atualizada_em)
      VALUES (?, ?, 'grupo', ?, ?, 'corporativa', ?, ?)
      ON CONFLICT (empresa_id, grupo_ref) WHERE tipo = 'grupo' DO UPDATE SET importacao = 'corporativa', atualizada_em = excluded.atualizada_em`)
      .run(novoId('conversa'), empresaId, grupoRef, nome, em, em);
    return this.db.prepare(`SELECT * FROM conversas_whatsapp WHERE tipo = 'grupo' AND empresa_id = ? AND grupo_ref = ?`).get(empresaId, grupoRef);
  }

  // A única conversa corporativa do grupo entre as empresas do canal, ou o motivo de não haver.
  // Mais de uma empresa = ambíguo (decisão pendente): não grava.
  _destino(canalId, grupoRef) {
    const destino = gruposCorporativos.destinoDoGrupo(this.db, canalId, grupoRef);
    return destino.conversa ? destino : { estado: destino.estado === 'invalido' ? 'invalida' : 'descartada' };
  }

  podeDespachar({ empresaId, canalId, grupoRef }) {
    if (!GRUPO.test(String(grupoRef || ''))) return false;
    const destino = this._destino(canalId, grupoRef);
    if (!destino.conversa || destino.conversa.empresa_id !== empresaId) return false;
    const participacao = this.db.prepare(`SELECT participa FROM conversa_canais
      WHERE conversa_whatsapp_id = ? AND canal_id = ?`).get(destino.conversa.id, canalId);
    // A primeira saída pode ocorrer antes da primeira observação; ausência ainda não prova que saiu.
    return !participacao || participacao.participa === 1;
  }

  _contarDescarte(canalId) {
    this.db.prepare('UPDATE canais SET recebidas_descartadas = recebidas_descartadas + 1 WHERE id = ?').run(canalId);
  }

  _sinalizar(canalId, conversaId, motivo) {
    const em = agora();
    this.db.prepare(`INSERT INTO grupo_sinais (canal_id, conversa_whatsapp_id, motivo, quantidade, primeiro_em, ultimo_em)
      VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT (canal_id, conversa_whatsapp_id, motivo)
      DO UPDATE SET quantidade = quantidade + 1, ultimo_em = excluded.ultimo_em`).run(canalId, conversaId, motivo, em, em);
  }

  // Grava uma observação da sessão (canal). Estados: 'gravada' | 'repetida' | 'descartada' (grupo não
  // corporativo) | 'ambigua' | 'invalida' | 'sinalizada' (grupo corporativo, sem conteúdo gravado) |
  // 'falhou' (erro do banco; sinalizado). Nunca guarda texto em log.
  registrar(canalId, o) {
    if (!this.db.prepare('SELECT 1 FROM canais WHERE id = ?').get(canalId)) return { estado: 'invalida', motivo: 'canal inexistente' };
    const c = classificar(o);
    if (c.invalida) {
      this._contarDescarte(canalId);
      return { estado: 'invalida', motivo: c.invalida };
    }
    const destino = this._destino(canalId, o.grupoRef);
    if (!destino.conversa) {
      this._contarDescarte(canalId);
      return { estado: destino.estado };
    }
    const conversa = destino.conversa;
    if (c.conflito || c.inconsistente) {
      this._sinalizar(canalId, conversa.id, c.conflito ? 'conflito_identificador' : 'dados_inconsistentes');
      return { estado: 'sinalizada', motivo: c.conflito || c.inconsistente };
    }
    // Sem chave, a recuperação traria a mesma mensagem a cada reconexão: lá vira sinal (limite do provedor).
    if (c.identificacao === 'sem_identificador' && o.via === 'recuperacao') {
      this._sinalizar(canalId, conversa.id, 'sem_identificador_na_recuperacao');
      return { estado: 'sinalizada', motivo: 'recuperada sem identificador' };
    }
    // Apagada pela limpeza manual (contratos §16.4): não volta pela recuperação. Destino final: o ponto avança.
    const chaveObs = c.idProvedor ? recebimento.chaves.grupoObservacao(canalId, c.idProvedor) : null;
    const chaveFinal = c.idFinal ? recebimento.chaves.grupoFinal(o.grupoRef, c.idFinal) : null;
    if (recebimento.foiApagada(this.db, conversa.empresa_id, [chaveObs, chaveFinal])) {
      gruposCorporativos.avancarPonto(this.db, conversa.id, canalId, { ate: o.em, id: c.idFinal });
      recebimento.resolver(this.db, canalId, chaveObs, 'apagada');
      return { estado: 'apagada' };
    }
    const guardadas = [];
    try {
      return this.db.transaction(() => {
        const resultado = this._gravar(canalId, conversa, o, c, guardadas);
        if (['gravada', 'repetida'].includes(resultado.estado)) {
          gruposCorporativos.avancarPonto(this.db, conversa.id, canalId, { ate: o.em, id: c.idFinal });
          if (resultado.conversaMensagemId) resultado.associacao = this.associacao.associarRecebida(this.db, resultado.conversaMensagemId);
          recebimento.resolver(this.db, canalId, chaveObs);
        }
        return resultado;
      })();
    } catch (_) {
      guardadas.forEach((m) => this.midias.descartar?.(m));
      try { this._sinalizar(canalId, conversa.id, 'falha_gravacao'); } catch (_) { /* banco indisponível */ }
      // Consultável e com horário: a recuperação do grupo começa antes desta falha (supervisor.iniciar).
      recebimento.registrar(this.db, { empresaId: conversa.empresa_id, canalId, conversaWhatsappId: conversa.id, escopo: 'grupo',
        tipo: 'falha_gravacao', motivo: 'erro_banco', detalhe: 'Mensagem de grupo corporativo não gravada; a recuperação tenta de novo na reconexão.',
        chave: chaveObs, mensagemEm: o.em });
      return { estado: 'falhou' };
    }
  }

  _gravar(canalId, conversa, o, c, guardadas = []) {
    if (c.idProvedor) {
      const ja = this.db.prepare(`SELECT mo.conversa_mensagem_id, mo.id_final, cm.conversa_whatsapp_id, cm.tipo, cm.texto
          FROM mensagem_observacoes mo JOIN conversa_mensagens cm ON cm.id = mo.conversa_mensagem_id
         WHERE mo.canal_id = ? AND mo.id_provedor = ?`).get(canalId, c.idProvedor);
      if (ja) {
        // Repetida só se for a mesma coisa: mesma conversa e mesmo id final. Senão, conflito.
        if (ja.conversa_whatsapp_id !== conversa.id || (ja.id_final || null) !== (c.idFinal || null)) {
          this._sinalizar(canalId, conversa.id, 'conflito_identificador');
          return { estado: 'sinalizada', motivo: 'identificador já usado por outra mensagem' };
        }
        const texto = typeof o.texto === 'string' ? o.texto : null;
        if (ja.tipo !== o.tipo || (ja.texto ?? null) !== texto) this._sinalizar(canalId, conversa.id, 'conteudo_divergente');
        return { estado: 'repetida', conversaMensagemId: ja.conversa_mensagem_id };
      }
    }
    const em = agora();
    this.db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, primeira_vez_em, ultima_vez_em)
      VALUES (?, ?, 1, ?, ?) ON CONFLICT (conversa_whatsapp_id, canal_id) DO UPDATE SET ultima_vez_em = excluded.ultima_vez_em`)
      .run(conversa.id, canalId, em, em);

    const autor = o.propria
      ? { autor_tipo: 'proprio', autor_telefone: null, autor_lid: null, forma_autor: null }
      : autorDoGrupo(o.autor);
    if (autor.autor_tipo === 'participante') this._registrarParticipante(conversa.id, autor, o.autorNome, em);
    const origem = o.propria ? this._origemPropria(canalId, conversa, c.idProvedor) : { origem: 'recebida', mensagemId: null };
    if (origem.mensagemId) {
      // A central já registrou este envio (registrarEnvioCentral): é a mesma mensagem, só ganha a observação.
      const doEnvio = this.db.prepare('SELECT id FROM conversa_mensagens WHERE mensagem_id = ?').get(origem.mensagemId);
      if (doEnvio) {
        this._observar(canalId, c, doEnvio.id, null, o.via, em);
        return { estado: 'repetida', conversaMensagemId: doEnvio.id };
      }
    }
    const parecida = c.idFinal ? this._possivelDuplicata(conversa, c.idFinal) : null;
    const midia = this._guardarMidia({ canalId, conversa, o, guardadas });
    const id = novoId('item');
    this.db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, autor_telefone, autor_lid,
        tipo, texto, midia_id, em, mensagem_id, identificacao, possivel_duplicata_de, criada_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, conversa.id, o.propria ? 'saida' : 'entrada', origem.origem, autor.autor_tipo, autor.autor_telefone, autor.autor_lid,
        o.tipo, typeof o.texto === 'string' ? o.texto : null, midia?.id || null, o.em, origem.mensagemId, c.identificacao, parecida, em);
    this._observar(canalId, c, id, autor.forma_autor, o.via, em);
    return { estado: 'gravada', conversaMensagemId: id, empresaId: conversa.empresa_id, origem: origem.origem,
      identificacao: c.identificacao, possivelDuplicataDe: parecida };
  }

  _registrarParticipante(conversaId, autor, nome, em) {
    return gruposCorporativos.registrarParticipante(this.db, conversaId, {
      telefone: autor.autor_telefone, lid: autor.autor_lid, nome,
    }, em);
  }

  _guardarMidia({ canalId, conversa, o, guardadas }) {
    const base = { empresaId: conversa.empresa_id, canalId, conversaId: null, direcao: o.propria ? 'saida' : 'entrada' };
    // Não guardado: linha indisponível com o motivo real e ocorrência consultável (sem conteúdo).
    const indisponivel = (linha) => {
      const md = this.midias.registrarIndisponivel(this.db, { ...base, ...linha });
      recebimento.registrar(this.db, { empresaId: conversa.empresa_id, canalId, conversaWhatsappId: conversa.id, escopo: 'grupo',
        tipo: 'midia_nao_guardada', motivo: linha.detalhe || linha.motivo, detalhe: armazemMidias.DETALHES[linha.detalhe] || 'Anexo não guardado.', mensagemEm: o.em });
      return md;
    };
    if (o.arquivo?.base64) {
      const dados = Buffer.from(o.arquivo.base64, 'base64');
      try {
        const m = this.midias.guardar(this.db, { ...base, nome: o.arquivo.nome, dados, voz: !!o.arquivo.voz, recebido: true });
        guardadas.push(m);
        return m;
      } catch (err) {
        // Erro de banco sobe (a transação volta e vira falha_gravacao); validação e disco viram indisponível.
        const motivo = armazemMidias.motivoDoErro(err) || (err?.codigo ? { motivo: 'recusado', detalhe: 'tipo_nao_suportado' } : null);
        if (!motivo) throw err;
        return indisponivel({ nome: o.arquivo.nome, tamanho: dados.length, voz: !!o.arquivo.voz, ...motivo });
      }
    }
    if (o.arquivo_falha) {
      const f = o.arquivo_falha;
      const motivo = ['grande', 'recusado', 'falhou'].includes(f.motivo) ? f.motivo : 'falhou';
      return indisponivel({ nome: f.nome, mime: f.mime, tamanho: Number(f.tamanho) || 0, voz: !!f.voz, motivo,
        detalhe: motivo === 'grande' ? 'acima_do_limite' : motivo === 'recusado' ? 'tipo_nao_suportado'
          : (armazemMidias.DETALHES[f.detalhe] ? f.detalhe : 'download_falhou') });
    }
    return null;
  }

  _observar(canalId, c, conversaMensagemId, formaAutor, via, em) {
    if (c.idProvedor) {
      this.db.prepare(`INSERT INTO mensagem_observacoes (canal_id, id_provedor, conversa_mensagem_id, id_final, forma_autor, via, observada_em)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(canalId, c.idProvedor, conversaMensagemId, c.idFinal, formaAutor, via, em);
    } else {
      this.db.prepare(`INSERT INTO observacoes_sem_identificador (id, canal_id, conversa_mensagem_id, via, observada_em) VALUES (?, ?, ?, ?, ?)`)
        .run(novoId('evento'), canalId, conversaMensagemId, via, em);
    }
  }

  // Própria: 'central' só quando o identificador é o que o provedor devolveu ao envio da fila, para
  // este grupo. Fora isso fica 'desconhecida' (o envio pode estar em andamento; o 'message_create'
  // chega antes do retorno do sendMessage) até concluirOrigens.
  _origemPropria(canalId, conversa, idProvedor) {
    if (!idProvedor) return { origem: 'desconhecida', mensagemId: null };
    const envio = this.db.prepare('SELECT id, destino FROM mensagens WHERE canal_id = ? AND id_provedor = ?').get(canalId, idProvedor);
    if (envio && envio.destino === conversa.grupo_ref) return { origem: 'central', mensagemId: envio.id };
    return { origem: 'desconhecida', mensagemId: null };
  }

  // Chamado quando a fila recebe do provedor o identificador de um envio a grupo (hoje o despachante
  // só envia a telefone: é o encaixe futuro). Se a observação já chegou, ela passa a 'central';
  // senão cria a mensagem, e a observação que vier depois cai como repetida. Nunca duas linhas.
  registrarEnvioCentral(canalId, mensagemId) {
    const envio = this.db.prepare('SELECT * FROM mensagens WHERE id = ? AND canal_id = ?').get(mensagemId, canalId);
    if (!envio || !envio.id_provedor || !GRUPO.test(String(envio.destino || ''))) return { estado: 'invalida' };
    const destino = this._destino(canalId, envio.destino);
    if (!destino.conversa || destino.conversa.empresa_id !== envio.empresa_id) return { estado: destino.estado || 'descartada' };
    const conversa = destino.conversa;
    const c = classificar({ grupoRef: envio.destino, idProvedor: envio.id_provedor, propria: true, via: 'criacao', tipo: envio.tipo, em: envio.criada_em });
    if (c.conflito || !c.idProvedor) {
      this._sinalizar(canalId, conversa.id, 'conflito_identificador');
      return { estado: 'sinalizada' };
    }
    return this.db.transaction(() => {
      const vincularAtendimento = (cmId) => {
        const item = this.db.prepare(`SELECT i.id, i.conversa_id FROM conversa_itens i JOIN conversas a ON a.id = i.conversa_id
          WHERE i.mensagem_id = ? AND a.empresa_id = ? AND a.conversa_whatsapp_id = ?`).get(envio.id, envio.empresa_id, conversa.id);
        if (!item) return;
        this.db.prepare("UPDATE conversa_mensagens SET atendimento_id = ?, associacao = 'automatica', midia_id = ? WHERE id = ?").run(item.conversa_id, envio.midia_id, cmId);
        this.db.prepare('UPDATE conversa_itens SET conversa_mensagem_id = ? WHERE id = ? AND (conversa_mensagem_id IS NULL OR conversa_mensagem_id = ?)').run(cmId, item.id, cmId);
      };
      const ja = this.db.prepare(`SELECT mo.conversa_mensagem_id, cm.conversa_whatsapp_id FROM mensagem_observacoes mo
          JOIN conversa_mensagens cm ON cm.id = mo.conversa_mensagem_id WHERE mo.canal_id = ? AND mo.id_provedor = ?`).get(canalId, c.idProvedor);
      if (ja) {
        if (ja.conversa_whatsapp_id !== conversa.id) {
          this._sinalizar(canalId, conversa.id, 'conflito_identificador');
          return { estado: 'sinalizada' };
        }
        this.db.prepare(`UPDATE conversa_mensagens SET origem = 'central', mensagem_id = ? WHERE id = ? AND origem IN ('desconhecida', 'fora_da_central', 'central')`)
          .run(envio.id, ja.conversa_mensagem_id);
        vincularAtendimento(ja.conversa_mensagem_id);
        return { estado: 'vinculada', conversaMensagemId: ja.conversa_mensagem_id };
      }
      const ja2 = this.db.prepare('SELECT id FROM conversa_mensagens WHERE mensagem_id = ?').get(envio.id);
      if (ja2) { vincularAtendimento(ja2.id); return { estado: 'repetida', conversaMensagemId: ja2.id }; }
      const em = agora();
      const id = novoId('item');
      const parecida = c.idFinal ? this._possivelDuplicata(conversa, c.idFinal) : null;
      this.db.prepare(`INSERT INTO conversa_mensagens (id, conversa_whatsapp_id, direcao, origem, autor_tipo, tipo, texto, em, mensagem_id,
          identificacao, possivel_duplicata_de, criada_em) VALUES (?, ?, 'saida', 'central', 'proprio', ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, conversa.id, envio.tipo, envio.tipo === 'texto' ? envio.conteudo : null, envio.criada_em, envio.id, c.identificacao, parecida, em);
      this.db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, primeira_vez_em, ultima_vez_em)
        VALUES (?, ?, 1, ?, ?) ON CONFLICT (conversa_whatsapp_id, canal_id) DO UPDATE SET ultima_vez_em = excluded.ultima_vez_em`).run(conversa.id, canalId, em, em);
      this._observar(canalId, { ...c, via: 'envio' }, id, null, 'envio', em);
      vincularAtendimento(id);
      return { estado: 'gravada', conversaMensagemId: id };
    })();
  }

  // A ausência de uma fila criada perto do horário não prova origem externa: uma mensagem pode
  // permanecer na fila, ser enviada com atraso ou ter identificador ainda não reconciliado.
  // Mantém a origem desconhecida até existir evidência confiável. Não altera o histórico.
  concluirOrigens(canalId, agoraMs = Date.now()) {
    const pendentes = this.db.prepare(`
      SELECT DISTINCT cm.id, cm.em, cw.grupo_ref FROM conversa_mensagens cm
        JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id
        JOIN mensagem_observacoes mo ON mo.conversa_mensagem_id = cm.id AND mo.canal_id = ?
       WHERE cm.origem = 'desconhecida' AND cm.direcao = 'saida'`).all(canalId);
    return { concluidas: 0, mantidas: pendentes.length };
  }

  // Entrada/saída do número no grupo (evento do provedor ainda não ligado: group_join/group_leave).
  // Saída mantém o histórico; só deixa de valer para ver e enviar por este número.
  registrarParticipacao(canalId, grupoRef, participa) {
    if (typeof participa !== 'boolean' || !GRUPO.test(String(grupoRef || ''))) return { estado: 'invalida' };
    const destino = this._destino(canalId, grupoRef);
    if (!destino.conversa) return { estado: destino.estado };
    const em = agora();
    if (participa) {
      this.db.prepare(`INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, primeira_vez_em, ultima_vez_em)
        VALUES (?, ?, 1, ?, ?) ON CONFLICT (conversa_whatsapp_id, canal_id) DO UPDATE SET participa = 1, saiu_em = NULL, ultima_vez_em = excluded.ultima_vez_em`)
        .run(destino.conversa.id, canalId, em, em);
    } else {
      this.db.prepare('UPDATE conversa_canais SET participa = 0, saiu_em = ? WHERE conversa_whatsapp_id = ? AND canal_id = ?').run(em, destino.conversa.id, canalId);
    }
    return { estado: 'registrada' };
  }

  // Mesma conversa (logo, mesma empresa e grupo) e mesmo id final: só indício. Vale também na mesma
  // sessão com outro _serialized (o autor pode vir @lid no evento e @c.us na recuperação).
  _possivelDuplicata(conversa, idFinal) {
    const candidata = this.db.prepare(`
      SELECT mo.conversa_mensagem_id, mo.id_final, cw.empresa_id, cw.grupo_ref FROM mensagem_observacoes mo
        JOIN conversa_mensagens cm ON cm.id = mo.conversa_mensagem_id
        JOIN conversas_whatsapp cw ON cw.id = cm.conversa_whatsapp_id
       WHERE cm.conversa_whatsapp_id = ? AND mo.id_final = ?
       ORDER BY mo.observada_em LIMIT 1`).get(conversa.id, idFinal);
    if (!candidata) return null;
    // Conferência com o que está gravado (a consulta já restringe à conversa; aqui não se confia nela).
    const veredito = comparar(
      { empresaId: conversa.empresa_id, grupoRef: conversa.grupo_ref, idFinal },
      { empresaId: candidata.empresa_id, grupoRef: candidata.grupo_ref, idFinal: candidata.id_final });
    return veredito === 'possivel_duplicata' ? candidata.conversa_mensagem_id : null;
  }

  // Recuperação após reconexão (D4/D13 pendentes). Toda posição passa por registrar(), que confere a
  // observação antes de chamá-la de repetida (a lista de IDs já gravados não é aceita às cegas).
  // Repetições dentro do lote (planejarLote, do Codex) são processadas juntas, em ordem: só uma é
  // gravada; se a primeira falhar, a próxima do mesmo identificador ainda pode gravar.
  registrarRecuperacao(canalId, grupoRef, observacoes) {
    const lista = Array.isArray(observacoes) ? observacoes : [];
    const r = { gravadas: 0, repetidas: 0, sinalizadas: 0, descartadas: 0, falhas: 0 };
    const destino = GRUPO.test(String(grupoRef || '')) ? this._destino(canalId, grupoRef) : { estado: 'descartada' };
    if (!destino.conversa) {
      for (let i = 0; i < lista.length; i++) this._contarDescarte(canalId);
      r.descartadas = lista.length;
      return r;
    }
    // O lote é de um grupo: uma posição que diz ser de outro é conflito, nunca é regravada como deste.
    const normalizadas = lista.map(o => (o && typeof o === 'object'
      ? { ...o, grupoRef: o.grupoRef === undefined ? grupoRef : o.grupoRef, via: 'recuperacao' } : null));
    const plano = planejarLote({
      autorizado: true, idsPersistidos: [],
      eventos: normalizadas.map(o => ({ tipoEvento: 'mensagem', idProvedor: o?.idProvedor })),
    });
    const seguintes = new Map(); // posição → próximas com o mesmo identificador
    for (const grupo of plano.repeticoes) seguintes.set(grupo[0], grupo.slice(1));
    const pular = new Set(plano.repeticoes.flatMap(g => g.slice(1)));
    const contar = (estado) => {
      if (estado === 'gravada') r.gravadas++;
      else if (estado === 'repetida') r.repetidas++;
      else if (estado === 'sinalizada') r.sinalizadas++;
      else if (estado === 'falhou') r.falhas++;
      else r.descartadas++;
    };
    for (const i of plano.processar) {
      if (pular.has(i)) continue;
      // As demais cópias do lote passam logo depois pela própria registrar(): viram repetição
      // conferida, ou, se a primeira falhou, a primeira que gravar é a que fica.
      for (const j of [i, ...(seguintes.get(i) || [])]) {
        const o = normalizadas[j];
        if (o && o.grupoRef !== grupoRef) {
          this._sinalizar(canalId, destino.conversa.id, 'conflito_identificador');
          r.sinalizadas++;
          continue;
        }
        contar(this.registrar(canalId, o).estado);
      }
    }
    return r;
  }
}

module.exports = { RegistroGrupos, aplicarEsquemaProva, ESQUEMA_PROVA, autorDoGrupo, classificar };
