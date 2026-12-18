'use strict';

const ROTULO_CREDENCIAL = String.raw`(?:senha|password|passwd|pwd|pass|token|api[\s_-]?key|apikey|chave\s+(?:de\s+)?api|chave\s+secreta|client[\s_-]?secret|secret|segredo|access[\s_-]?key|bearer|authorization|pin|otp|passcode|c[oó]digo(?:\s+(?:de\s+)?(?:verifica[cç][aã]o|acesso|seguran[cç]a))?)`;
const QUALIFICADOR_CREDENCIAL = String.raw`(?:\s+[\p{L}\d_.-]{1,30}){0,3}?`;
const SEPARADOR_CREDENCIAL = String.raw`(?:\s*[:=#]\s*|\s*-\s*|\s+(?:é|eh|is)\s+)`;
const NAO_MARCA_INTERNA = String.raw`(?!(?:\u0000JAADE_(?:EMAIL|CODIGO|SVC_DADO|SVC_EMAIL)\u0000)(?=[\s.,;:!?)]|$))`;
const VALOR_EXPLICITO = String.raw`${NAO_MARCA_INTERNA}(?:(?:bearer|basic)\s+)?(?:(?:"[^"\r\n]*"|'[^'\r\n]*'|“[^”\r\n]*”)\S*|["'“][^\r\n]*|\S+)`;
const VALOR_IMPLICITO = String.raw`${NAO_MARCA_INTERNA}(\S+)`;
const REGEX_CREDENCIAL = new RegExp(
  String.raw`(?<![\p{L}\d_])${ROTULO_CREDENCIAL}(?:${QUALIFICADOR_CREDENCIAL}${SEPARADOR_CREDENCIAL}${VALOR_EXPLICITO}|\s+${VALOR_IMPLICITO})`,
  'giu'
);
const REGEX_EMAIL = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/giu;
const REGEX_TOKEN_LONGO = /(?<![\p{L}\d_+=.-])[A-Za-z0-9_+=.-]{32,}(?![\p{L}\d_+=-])/gu;
const REGEX_VALOR_SUSPEITO = /[\d@#$%&*+=_/\\~^!?|[\]{}<>]|\p{Ll}\S*\p{Lu}|\p{Lu}{2}/u;
const REGEX_DOC_FISCAL = /^(?:NFe|NFCe|CTe|CTeOS|MDFe)?\d{44}$/i;

function tokenPareceAleatorio(t) {
  return /[A-Za-z]/.test(t) && (/\d/.test(t) || /[A-Z]/.test(t) || !/[_.-]/.test(t));
}

/**
 * P2 / P2.1 / P2.2 / P2.2-E: Saneia texto livre alinhado ao jaade-protecao.js do IA Service:
 * - Protege credenciais com rótulo (separador explícito: qualquer valor sem limite até espaço/|;
 *   sem separador: apenas quando o valor tem indício suspeito, preservando "senha expirada",
 *   "token expirado" e "código de erro 500").
 * - Protege e-mails e tokens longos aleatórios (32+ chars).
 * - Preserva documentos fiscais (NFe/NFCe/CTe/MDFe + 44 dígitos), NFs e protocolos.
 * - Estritamente idempotente e compatível com marcas do IA Service.
 * @param {string|null} texto
 * @returns {string|null}
 */
function sanearTextoLivre(texto) {
  if (texto === null || texto === undefined) return null;
  let limpo = String(texto);
  const MARCA_EMAIL = '\u0000JAADE_EMAIL\u0000';
  const MARCA_CODIGO = '\u0000JAADE_CODIGO\u0000';
  const MARCA_SVC_DADO = '\u0000JAADE_SVC_DADO\u0000';
  const MARCA_SVC_EMAIL = '\u0000JAADE_SVC_EMAIL\u0000';

  limpo = limpo.replace(/\[email protegido\]/gi, MARCA_EMAIL);
  limpo = limpo.replace(/\[codigo protegido\]/gi, MARCA_CODIGO);
  limpo = limpo.replace(/\[dado protegido\]/gi, MARCA_SVC_DADO);
  limpo = limpo.replace(/\[e-mail oculto\]/gi, MARCA_SVC_EMAIL);

  // 1. Credenciais com rótulo (explícitas ou implícitas suspeitas)
  limpo = limpo.replace(REGEX_CREDENCIAL, (todo, implicito) => (
    implicito === undefined || REGEX_VALOR_SUSPEITO.test(implicito) ? MARCA_CODIGO : todo
  ));

  // 2. E-mails
  limpo = limpo.replace(REGEX_EMAIL, MARCA_EMAIL);

  // 3. Tokens longos isolados (preserva documentos fiscais e nomes de rotina em minúsculas)
  limpo = limpo.replace(REGEX_TOKEN_LONGO, (t) => (
    tokenPareceAleatorio(t) && !REGEX_DOC_FISCAL.test(t) ? MARCA_CODIGO : t
  ));

  limpo = limpo.split(MARCA_EMAIL).join('[email protegido]');
  limpo = limpo.split(MARCA_CODIGO).join('[codigo protegido]');
  limpo = limpo.split(MARCA_SVC_DADO).join('[dado protegido]');
  limpo = limpo.split(MARCA_SVC_EMAIL).join('[e-mail oculto]');
  return limpo;
}

/**
 * Gerenciador de rascunho versionado da Jaade IA (F03.2 / A5).
 * Garante versionamento estrito, vínculo inequívoco com a prévia apresentada,
 * invalidação de confirmação antiga após correção, controle de expiração por
 * referência confiável de tempo e prevenção contra duplicidade de abertura.
 */
class RascunhoAtendimento {
  /**
   * @param {object} [dadosIniciais]
   * @param {object} [opcoes]
   * @param {number} [opcoes.ttlMs] Tempo de validade do rascunho em ms (padrão 30 min)
   * @param {number|string} [opcoes.agoraMs] Instante inicial confiável
   */
  constructor(dadosIniciais = {}, opcoes = {}) {
    this.versao = 1;
    this.ttlMs = Number.isFinite(opcoes.ttlMs) ? opcoes.ttlMs : 30 * 60 * 1000;
    const agoraMs = RascunhoAtendimento.normalizarMs(opcoes.agoraMs);
    this.atualizadoEmMs = agoraMs;
    this.expiraEmMs = agoraMs + this.ttlMs;

    this.dados = {
      sistema: dadosIniciais.sistema || null,
      ambiente: dadosIniciais.ambiente || null,
      relato: sanearTextoLivre(dadosIniciais.relato),
      urgencia: dadosIniciais.urgencia || null,
      chamadoRelacionado: dadosIniciais.chamadoRelacionado || null,
    };

    this.confirmadoNaVersao = null;
    this.previaId = null;
    this.previaEmitidaEmMs = null;
    this.exigeVinculoInequivoco = false;
    this.chamadoRegistradoProtocolo = null;
    this.cancelado = false;
  }

  static normalizarMs(valor) {
    if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
    if (typeof valor === 'string') {
      const parsed = Date.parse(valor);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now();
  }

  estaExpirado(agoraRef) {
    const agoraMs = RascunhoAtendimento.normalizarMs(agoraRef);
    return agoraMs > this.expiraEmMs;
  }

  /**
   * Marca a emissão de uma prévia para a versão atual do rascunho.
   */
  registrarPreviaEmitida(agoraRef) {
    this.previaId = `prev-v${this.versao}`;
    this.previaEmitidaEmMs = RascunhoAtendimento.normalizarMs(agoraRef);
    return this.previaId;
  }

  /**
   * Atualiza campos do rascunho. Se houver alteração real de conteúdo,
   * incrementa a versão, invalida confirmação anterior e exige vínculo inequívoco
   * quando o rascunho já havia sido apresentado em prévia.
   */
  atualizar(alteracoes = {}, agoraRef) {
    let alterado = false;
    const camposPermitidos = ['sistema', 'ambiente', 'relato', 'urgencia', 'chamadoRelacionado'];

    for (const campo of camposPermitidos) {
      if (alteracoes[campo] !== undefined) {
        const valorNovo = campo === 'relato' ? sanearTextoLivre(alteracoes[campo]) : alteracoes[campo];
        if (valorNovo !== this.dados[campo]) {
          this.dados[campo] = valorNovo;
          alterado = true;
        }
      }
    }

    const agoraMs = RascunhoAtendimento.normalizarMs(agoraRef);
    this.atualizadoEmMs = agoraMs;
    this.expiraEmMs = agoraMs + this.ttlMs;

    let confirmacaoInvalidada = false;
    if (alterado) {
      const jaTevePrevia = this.previaId !== null || this.confirmadoNaVersao !== null;
      this.versao += 1;
      if (this.confirmadoNaVersao !== null) {
        this.confirmadoNaVersao = null;
        confirmacaoInvalidada = true;
      }
      if (jaTevePrevia) {
        this.exigeVinculoInequivoco = true;
      }
      this.previaId = null;
      this.previaEmitidaEmMs = null;
    }

    return { alterado, versao: this.versao, confirmacaoInvalidada };
  }

  /**
   * Tenta confirmar a versão informada, validando expiração, atraso na entrega
   * e vínculo inequívoco com a prévia mostrada (A5).
   */
  confirmar({
    versaoAlvo = null,
    previaIdAlvo = null,
    mensagemEm = null,
    agoraRef = null,
  } = {}) {
    if (this.cancelado) {
      return { aceita: false, motivo: 'rascunho_cancelado', versao: this.versao };
    }
    if (this.chamadoRegistradoProtocolo) {
      return {
        aceita: false,
        motivo: 'rascunho_ja_registrado',
        versao: this.versao,
        protocolo: this.chamadoRegistradoProtocolo,
      };
    }
    if (this.estaExpirado(agoraRef)) {
      return { aceita: false, motivo: 'rascunho_expirado', versao: this.versao };
    }

    // Se a mensagem original foi criada ANTES da prévia atual ser emitida, é resposta atrasada.
    if (mensagemEm && this.previaEmitidaEmMs !== null) {
      const msgMs = Date.parse(mensagemEm);
      if (Number.isFinite(msgMs) && msgMs < this.previaEmitidaEmMs) {
        return { aceita: false, motivo: 'resposta_atrasada_previa_anterior', versao: this.versao };
      }
    }

    if (versaoAlvo !== null && versaoAlvo !== undefined && Number(versaoAlvo) !== this.versao) {
      return { aceita: false, motivo: 'versao_rascunho_desatualizada', versao: this.versao };
    }

    if (previaIdAlvo && this.previaId && previaIdAlvo !== this.previaId) {
      return { aceita: false, motivo: 'previa_citada_desatualizada', versao: this.versao };
    }

    // Após correção de prévia já apresentada, exige vínculo inequívoco (versaoRascunho ou previaId)
    // caso não haja certeza absoluta de que o "sim" se refere à nova prévia.
    if (this.exigeVinculoInequivoco && (versaoAlvo === null || versaoAlvo === undefined) && !previaIdAlvo) {
      return { aceita: false, motivo: 'confirmacao_ambigua_apos_correcao', versao: this.versao };
    }

    this.confirmadoNaVersao = this.versao;
    this.exigeVinculoInequivoco = false;
    return { aceita: true, motivo: 'confirmado', versao: this.versao, previaId: this.previaId };
  }

  marcarChamadoRegistrado(protocolo, tipoProtocolo = 'softexpert') {
    this.chamadoRegistradoProtocolo = protocolo;
    this.tipoProtocolo = tipoProtocolo;
  }

  /**
   * Exporta snapshot serializável do rascunho versionado (sem segredos).
   */
  exportar() {
    return {
      versao: this.versao,
      ttlMs: this.ttlMs,
      atualizadoEmMs: this.atualizadoEmMs,
      expiraEmMs: this.expiraEmMs,
      dados: { ...this.dados },
      confirmadoNaVersao: this.confirmadoNaVersao,
      previaId: this.previaId,
      previaEmitidaEmMs: this.previaEmitidaEmMs,
      exigeVinculoInequivoco: this.exigeVinculoInequivoco,
      chamadoRegistradoProtocolo: this.chamadoRegistradoProtocolo,
      tipoProtocolo: this.tipoProtocolo || null,
      cancelado: this.cancelado,
    };
  }

  /**
   * Restaura instância de RascunhoAtendimento a partir de snapshot exportado.
   */
  static restaurar(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') {
      throw new Error('Snapshot de rascunho inválido');
    }
    const inst = new RascunhoAtendimento(snapshot.dados || {}, {
      ttlMs: snapshot.ttlMs,
      agoraMs: snapshot.atualizadoEmMs,
    });
    inst.versao = Number(snapshot.versao) || 1;
    inst.atualizadoEmMs = Number(snapshot.atualizadoEmMs) || inst.atualizadoEmMs;
    inst.expiraEmMs = Number(snapshot.expiraEmMs) || (inst.atualizadoEmMs + inst.ttlMs);
    inst.confirmadoNaVersao = snapshot.confirmadoNaVersao ?? null;
    inst.previaId = snapshot.previaId ?? null;
    inst.previaEmitidaEmMs = snapshot.previaEmitidaEmMs ?? null;
    inst.exigeVinculoInequivoco = Boolean(snapshot.exigeVinculoInequivoco);
    inst.chamadoRegistradoProtocolo = snapshot.chamadoRegistradoProtocolo ?? null;
    inst.tipoProtocolo = snapshot.tipoProtocolo ?? null;
    inst.cancelado = Boolean(snapshot.cancelado);
    return inst;
  }

  cancelar() {
    this.cancelado = true;
    this.confirmadoNaVersao = null;
    this.previaId = null;
    this.previaEmitidaEmMs = null;
  }

  gerarResumoTexto() {
    const partes = [];
    const ambiente = { producao: 'produção', homologacao: 'homologação' }[this.dados.ambiente] || this.dados.ambiente;
    const onde = [this.dados.sistema, ambiente].filter(Boolean).join(' em ');
    if (onde) partes.push(onde);
    if (this.dados.relato) partes.push(this.dados.relato);
    if (this.dados.urgencia) partes.push(`Urgência informada — ${this.dados.urgencia}`);
    return partes.join('\n');
  }

  pedirConfirmacao() {
    const pergunta = this.exigeVinculoInequivoco
      ? `Se estiver tudo certo, responda “confirmo o resumo ${this.versao}”.`
      : 'Está tudo certo? Posso registrar sua solicitação localmente para a equipe analisar?';
    return `${this.gerarResumoTexto()}\n\n${pergunta}\nEsse registro não abre chamado no SoftExpert.`;
  }
}

module.exports = {
  RascunhoAtendimento,
  sanearTextoLivre,
};
