'use strict';

const { INTENCOES, identificarIntencao, normalizarTexto, temConteudoDeRelato } = require('./intencoes');
const { ESTADOS, FLUXOS, RESPONSAVEIS, podeTransicionar, normalizarResponsavel } = require('./estados');
const { criarCapacidadesPadrao, criarAdaptadores } = require('./capacidades');
const { RascunhoAtendimento, sanearTextoLivre } = require('./rascunho');

// Orientação fixa quando o cliente pede para corrigir sem dizer o quê (nunca altera o resumo).
const GUIA_CORRECAO = 'Tudo bem, ainda não registrei nada. O que deseja corrigir?\n• Para trocar o sistema, responda *Protheus* ou *SoftExpert*.\n• Para reescrever o relato, responda *alterar relato*.\n• Para trocar o anexo, envie o novo arquivo.\nSe preferir encerrar, é só dizer *cancelar*.';

/**
 * Orquestrador lógico da Jaade IA (F03.1 + F03.2 + F03.3 em simulação, Contrato v1.1).
 */
class OrquestradorJaade {
  /**
   * @param {object} [opcoes]
   * @param {object} [opcoes.capacidades]
   * @param {object} [opcoes.adaptadores]
   * @param {number} [opcoes.rascunhoTtlMs]
   * @param {Function} [opcoes.agoraProvider] Relógio confiável injetável (() => number|string|Date)
   */
  constructor(opcoes = {}) {
    this.interpretarMensagem = opcoes.interpretarMensagem;
    this.capacidades = criarCapacidadesPadrao(opcoes.capacidades);
    this.adaptadores = criarAdaptadores(opcoes.adaptadores);
    this.rascunhoTtlMs = Number.isFinite(opcoes.rascunhoTtlMs) ? opcoes.rascunhoTtlMs : 30 * 60 * 1000;
    this.agoraProvider = typeof opcoes.agoraProvider === 'function' ? opcoes.agoraProvider : null;
    this.contextos = new Map();
    this.restricoesPendentes = new Map();
    this.eventosProcessados = new Map();
    this.filasConversa = new Map();
  }

  _obterAgoraMs(entrada = null) {
    if (this.agoraProvider) {
      const val = this.agoraProvider();
      if (val instanceof Date) return val.getTime();
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val === 'string') {
        const parsed = Date.parse(val);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    if (entrada && entrada.instante) {
      const parsed = Date.parse(entrada.instante);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now();
  }

  _chaveContexto(entrada) {
    return [
      String(entrada.empresa || ''),
      String(entrada.canal || ''),
      String(entrada.conversa || ''),
      String(entrada.contato || ''),
    ].join('::');
  }

  _chaveRestricao({ empresa, aplicacao = null, canal, conversa }) {
    return [
      String(empresa || ''),
      String(aplicacao || '*'),
      String(canal || ''),
      String(conversa || ''),
    ].join('::');
  }

  _chaveEvento(entrada) {
    return [
      String(entrada.empresa || ''),
      String(entrada.canal || ''),
      String(entrada.evento || ''),
    ].join('::');
  }

  _assinaturaEvento(entrada) {
    return JSON.stringify({
      empresa: String(entrada.empresa || ''),
      fonte: entrada.fonte || null,
      aplicacao: entrada.aplicacao || null,
      canal: String(entrada.canal || ''),
      conversa: String(entrada.conversa || ''),
      contato: String(entrada.contato || ''),
      tipo: entrada.tipo || 'texto',
      texto: entrada.texto || '',
    });
  }

  _enfileirarPorConversa(chaveConversa, fn) {
    const anterior = this.filasConversa.get(chaveConversa) || Promise.resolve();
    const proximo = anterior.then(fn, fn);
    const limpeza = proximo.finally(() => {
      if (this.filasConversa.get(chaveConversa) === limpeza) {
        this.filasConversa.delete(chaveConversa);
      }
    }).catch(() => {});
    this.filasConversa.set(chaveConversa, limpeza);
    return proximo;
  }

  _consumirRestricaoPendente({ empresa, aplicacao, canal, conversa }) {
    const chaves = [
      this._chaveRestricao({ empresa, aplicacao, canal, conversa }),
      this._chaveRestricao({ empresa, aplicacao: '*', canal, conversa }),
    ];
    let melhor = null;
    for (const chave of chaves) {
      if (this.restricoesPendentes.has(chave)) {
        const r = this.restricoesPendentes.get(chave);
        if (!melhor || r.responsavelVersao > melhor.responsavelVersao) {
          melhor = r;
        }
        this.restricoesPendentes.delete(chave);
      }
    }
    return melhor;
  }

  _obterOuCriarContexto(entrada) {
    const chave = this._chaveContexto(entrada);
    if (this.contextos.has(chave)) {
      const existente = this.contextos.get(chave);
      const mudouAplicacao = Boolean(entrada.aplicacao && existente.aplicacao && entrada.aplicacao !== existente.aplicacao);
      const mudouFonte = Boolean(entrada.fonte && existente.fonte && entrada.fonte !== existente.fonte);
      if (mudouAplicacao || mudouFonte) {
        existente.identidadeVerificada = false;
        existente.dadosConhecidos.solicitante = null;
        if (entrada.aplicacao) existente.aplicacao = entrada.aplicacao;
        if (entrada.fonte) {
          existente.fonte = entrada.fonte;
          existente.dadosConhecidos.fonte = entrada.fonte;
        }
      }
      return existente;
    }

    const versaoEntrada = (
      entrada.responsavel_versao !== null &&
      entrada.responsavel_versao !== undefined &&
      Number.isFinite(Number(entrada.responsavel_versao))
    )
      ? Number(entrada.responsavel_versao)
      : 1;

    let responsavelInicial = normalizarResponsavel(entrada.responsavel);
    let versaoInicial = versaoEntrada;
    let estadoInicial = ESTADOS.INICIAL;

    // A3: aplicar restrição prévia (ex.: atualizarResponsavel recebido antes da primeira mensagem)
    const restricao = this._consumirRestricaoPendente({
      empresa: entrada.empresa,
      aplicacao: entrada.aplicacao,
      canal: entrada.canal,
      conversa: entrada.conversa,
    });
    if (restricao && restricao.responsavelVersao >= versaoInicial) {
      responsavelInicial = restricao.responsavel;
      versaoInicial = restricao.responsavelVersao;
      if (responsavelInicial === RESPONSAVEIS.HUMANO) {
        estadoInicial = ESTADOS.ATENDIMENTO_HUMANO;
      } else if (responsavelInicial === RESPONSAVEIS.AGUARDANDO_HUMANO) {
        estadoInicial = ESTADOS.AGUARDANDO_CONSULTOR;
      }
    }

    const novo = {
      chave,
      empresa: entrada.empresa,
      fonte: entrada.fonte || null,
      aplicacao: entrada.aplicacao || null,
      canal: entrada.canal,
      conversa: entrada.conversa,
      contato: entrada.contato,
      estado: estadoInicial,
      fluxo: FLUXOS.TRIAGEM,
      responsavel: responsavelInicial,
      responsavelVersao: versaoInicial,
      reconciliacaoPendente: false,
      identidadeVerificada: false,
      setorPadraoTransferencia: entrada.setorPadraoTransferencia || 'suporte',
      dadosConhecidos: {
        empresa: entrada.empresa || null,
        fonte: entrada.fonte || null,
        solicitante: null,
        sistema: null,
        ambiente: null,
        relato: null,
        chamadoRelacionado: null,
      },
      notificacaoPendenteId: null,
      rascunho: null,
      historico: [],
      atualizadoEm: new Date(this._obterAgoraMs(entrada)).toISOString(),
    };
    this.contextos.set(chave, novo);
    return novo;
  }

  _transicionar(contexto, novoEstado) {
    if (contexto.estado === novoEstado) return true;
    if (!podeTransicionar(contexto.estado, novoEstado)) {
      throw new Error(`Transição de estado não permitida: ${contexto.estado} -> ${novoEstado}`);
    }
    contexto.estado = novoEstado;
    return true;
  }

  _validarEntrada(entrada) {
    const obrigatorios = ['empresa', 'canal', 'conversa', 'contato', 'evento'];
    for (const campo of obrigatorios) {
      if (!entrada || !entrada[campo]) {
        return { valido: false, motivo: `campo_obrigatorio_ausente:${campo}` };
      }
    }
    if (entrada.donoCanal !== 'talk') {
      return {
        valido: false,
        motivo: entrada.donoCanal
          ? 'canal_sob_responsabilidade_ia_command'
          : 'canal_sem_arbitragem_confirmada',
      };
    }
    return { valido: true };
  }

  async _enriquecerDadosConhecidos(contexto, entrada, entidades) {
    if (entrada.fonte && !contexto.dadosConhecidos.fonte) {
      contexto.dadosConhecidos.fonte = entrada.fonte;
      contexto.fonte = entrada.fonte;
    }
    if (entrada.sistema && !contexto.dadosConhecidos.sistema) contexto.dadosConhecidos.sistema = entrada.sistema;
    if (entidades.sistema) contexto.dadosConhecidos.sistema = entidades.sistema;
    if (entidades.ambiente) contexto.dadosConhecidos.ambiente = entidades.ambiente;
    if (entidades.protocolo) contexto.dadosConhecidos.chamadoRelacionado = entidades.protocolo;

    if (!contexto.identidadeVerificada && this.capacidades.identificarContatoReal) {
      const resId = await this.adaptadores.identificarContato({
        empresa: entrada.empresa,
        fonte: contexto.fonte,
        canal: entrada.canal,
        contato: entrada.contato,
      });
      if (resId && resId.sucesso !== false && resId.status === 'verificado') {
        contexto.identidadeVerificada = true;
        contexto.dadosConhecidos.solicitante = resId.solicitante || null;
        if (resId.fonte) {
          contexto.fonte = resId.fonte;
          contexto.dadosConhecidos.fonte = resId.fonte;
        }
        if (resId.produtoPadrao && !contexto.dadosConhecidos.sistema) {
          contexto.dadosConhecidos.sistema = resId.produtoPadrao;
        }
        // D-4: ambientePadrao do cadastro é ignorado; o ambiente é sempre Produção.
      }
    }
  }

  _calcularDadosFaltantesAbertura(contexto) {
    const faltantes = [];
    if (!contexto.identidadeVerificada) faltantes.push('identificacao_solicitante');
    const relato = (contexto.rascunho && contexto.rascunho.dados.relato) || contexto.dadosConhecidos.relato;
    const sistema = (contexto.rascunho && contexto.rascunho.dados.sistema) || contexto.dadosConhecidos.sistema;
    const ambiente = (contexto.rascunho && contexto.rascunho.dados.ambiente) || contexto.dadosConhecidos.ambiente;
    if (!relato) faltantes.push('descricao_problema');
    if (!sistema) faltantes.push('sistema');
    // D-4 (23/12/2026): ambiente fixo em Produção, nunca perguntado nem deduzido.
    if (ambiente !== 'Producao') {
      contexto.dadosConhecidos.ambiente = 'Producao';
      if (contexto.rascunho) contexto.rascunho.dados.ambiente = 'Producao';
    }
    return faltantes;
  }

  _buscarContextosParaResponsavel({ empresa, aplicacao, canal, conversa, contato }) {
    if (contato) {
      const ctx = this.contextos.get(this._chaveContexto({ empresa, canal, conversa, contato }));
      return ctx ? [ctx] : [];
    }
    const encontrados = [];
    for (const ctx of this.contextos.values()) {
      const mesmaEmpresa = String(ctx.empresa) === String(empresa || '');
      const mesmoCanal = String(ctx.canal) === String(canal || '');
      const mesmaConversa = String(ctx.conversa) === String(conversa || '');
      const mesmaAplicacao = !aplicacao || !ctx.aplicacao || String(ctx.aplicacao) === String(aplicacao);
      if (mesmaEmpresa && mesmoCanal && mesmaConversa && mesmaAplicacao) {
        encontrados.push(ctx);
      }
    }
    return encontrados;
  }

  /**
   * Atualiza o responsável da conversa usando responsavel_versao (A3 e A4).
   * - Nunca fabrica versão artificialmente.
   * - Se o contexto ainda não existir, guarda restrição prévia para a 1ª mensagem (A3).
   */
  atualizarResponsavel({
    empresa,
    aplicacao = null,
    canal,
    conversa,
    contato = null,
    responsavel,
    responsavel_versao,
    com_esta_aplicacao = null,
  }) {
    // A4: nunca gerar versão artificialmente; exigir versão numérica explícita e válida.
    if (
      responsavel_versao === null ||
      responsavel_versao === undefined ||
      !Number.isFinite(Number(responsavel_versao))
    ) {
      return { atualizado: false, motivo: 'versao_responsavel_obrigatoria' };
    }

    const versaoNova = Number(responsavel_versao);
    let novoResp = normalizarResponsavel(responsavel);
    if (com_esta_aplicacao === false && novoResp === RESPONSAVEIS.JAADE) {
      novoResp = RESPONSAVEIS.HUMANO;
    }

    const alvos = this._buscarContextosParaResponsavel({ empresa, aplicacao, canal, conversa, contato });
    if (alvos.length === 0) {
      // A3: guardar restrição prévia antes da criação do contexto (inclusive sem contato)
      const chaveRestricao = this._chaveRestricao({ empresa, aplicacao, canal, conversa });
      const anterior = this.restricoesPendentes.get(chaveRestricao);
      if (anterior && versaoNova < anterior.responsavelVersao) {
        return {
          atualizado: false,
          motivo: 'versao_responsavel_obsoleta',
          responsavel: anterior.responsavel,
          responsavel_versao: anterior.responsavelVersao,
        };
      }
      this.restricoesPendentes.set(chaveRestricao, {
        responsavel: novoResp,
        responsavelVersao: versaoNova,
        comEstaAplicacao: com_esta_aplicacao,
      });
      return {
        atualizado: true,
        pendenteCriacaoContexto: true,
        responsavel: novoResp,
        responsavel_versao: versaoNova,
      };
    }

    const contexto = alvos[0];

    if (versaoNova < contexto.responsavelVersao) {
      return {
        atualizado: false,
        motivo: 'versao_responsavel_obsoleta',
        estado: contexto.estado,
        responsavel: contexto.responsavel,
        responsavel_versao: contexto.responsavelVersao,
      };
    }

    if (versaoNova === contexto.responsavelVersao) {
      if (novoResp === contexto.responsavel) {
        return {
          atualizado: false,
          motivo: 'repeticao_identica',
          estado: contexto.estado,
          responsavel: contexto.responsavel,
          responsavel_versao: contexto.responsavelVersao,
        };
      }
      contexto.responsavel = RESPONSAVEIS.HUMANO;
      this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
      return {
        atualizado: true,
        conflito: true,
        motivo: 'conflito_versao_responsavel',
        estado: contexto.estado,
        responsavel: contexto.responsavel,
        responsavel_versao: contexto.responsavelVersao,
      };
    }

    contexto.responsavelVersao = versaoNova;
    contexto.responsavel = novoResp;

    if (novoResp === RESPONSAVEIS.HUMANO) {
      this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
    } else if (novoResp === RESPONSAVEIS.AGUARDANDO_HUMANO) {
      this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);
    } else if (novoResp === RESPONSAVEIS.JAADE) {
      contexto.reconciliacaoPendente = false;
      if (
        contexto.estado === ESTADOS.ATENDIMENTO_HUMANO ||
        contexto.estado === ESTADOS.AGUARDANDO_CONSULTOR ||
        contexto.estado === ESTADOS.FALHA_PENDENTE
      ) {
        this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
      }
    }

    return {
      atualizado: true,
      estado: contexto.estado,
      responsavel: contexto.responsavel,
      responsavel_versao: contexto.responsavelVersao,
    };
  }

  async _despacharSaidaSeHabilitada(contexto, entrada, resultado) {
    if (!resultado.respostaTexto) return resultado;
    if (!this.capacidades.enviarMensagemReal) return resultado;

    const versaoAntesEnvio = contexto.responsavelVersao;
    // Em transferência aguardando consultor (HTTP 202), o cliente ainda pode receber o aviso de fila
    // apenas se o despachante permitir; se já assumido por HUMANO, descarta.
    if (contexto.responsavel === RESPONSAVEIS.HUMANO) {
      return {
        ...resultado,
        status: 'descartada',
        motivo: 'responsavel_alterado_antes_envio',
        respostaTexto: null,
      };
    }

    const envio = await this.adaptadores.enviarResposta({
      empresa: contexto.empresa,
      canal: contexto.canal,
      conversa: contexto.conversa,
      contato: contexto.contato,
      texto: resultado.respostaTexto,
      correlacao: entrada.correlacao || null,
      idempotencyKey: `${contexto.empresa}:${contexto.canal}:${entrada.evento}:saida`,
      responsavel_versao: versaoAntesEnvio,
    });

    if (
      envio &&
      (envio.status === 409 ||
        envio.motivo === 'responsavel_alterado' ||
        envio.erro === 'responsavel_alterado')
    ) {
      contexto.responsavel = RESPONSAVEIS.HUMANO;
      contexto.reconciliacaoPendente = true;
      this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
      return {
        ...resultado,
        status: 'descartada',
        motivo: 'http_409_responsavel_alterado',
        estado: contexto.estado,
        responsavel: contexto.responsavel,
        reconciliacaoPendente: true,
        respostaTexto: null,
      };
    }

    if (!envio || envio.sucesso !== true) {
      return {
        ...resultado,
        acaoExternaIndisponivel: true,
        motivoEntrega: (envio && envio.motivo) || 'falha_entrega_canal',
      };
    }

    return {
      ...resultado,
      entregaId: envio.id || null,
    };
  }

  /**
   * Extrai menção explícita de versão no texto ou mensagem citada (ex.: "sim v4").
   */
  _extrairReferenciaConfirmacao(entrada) {
    let versaoAlvo = entrada.versaoRascunho ?? null;
    const previaIdAlvo = (entrada.mensagemCitada && entrada.mensagemCitada.previaId) || null;
    if (versaoAlvo === null && entrada.texto) {
      const m = String(entrada.texto).match(/\b(?:v|resumo\s+)(\d+)\b/i);
      if (m) versaoAlvo = Number(m[1]);
    }
    return { versaoAlvo, previaIdAlvo };
  }

  /**
   * Processa uma mensagem recebida (Contrato v1.1 + A1–A5 + F03.3).
   */
  async processarMensagem(entrada) {
    const validacao = this._validarEntrada(entrada);
    if (!validacao.valido) {
      return {
        status: 'ignorada',
        duplicada: false,
        motivo: validacao.motivo,
        respostaTexto: null,
        acaoExternaDesabilitada: false,
      };
    }

    const chaveEvento = this._chaveEvento(entrada);
    const assinaturaAtual = this._assinaturaEvento(entrada);
    if (this.eventosProcessados.has(chaveEvento)) {
      const registro = this.eventosProcessados.get(chaveEvento);
      if (registro.assinatura !== assinaturaAtual) {
        return {
          status: 'conflito',
          duplicada: false,
          motivo: 'evento_conflitante',
          acaoExternaDesabilitada: false,
          respostaTexto: null,
        };
      }
      return {
        status: 'duplicada',
        duplicada: true,
        motivo: 'evento_duplicado',
        acaoExternaDesabilitada: false,
        respostaTexto: null,
      };
    }

    this.eventosProcessados.set(chaveEvento, {
      assinatura: assinaturaAtual,
      estado: 'reservado',
    });

    const chaveConversa = this._chaveContexto(entrada);
    return this._enfileirarPorConversa(chaveConversa, async () => {
      const contexto = this._obterOuCriarContexto(entrada);
      const agoraMs = this._obterAgoraMs(entrada);

      const versaoEntrada = (
        entrada.responsavel_versao !== null &&
        entrada.responsavel_versao !== undefined &&
        Number.isFinite(Number(entrada.responsavel_versao))
      )
        ? Number(entrada.responsavel_versao)
        : null;
      const respEntrada = entrada.responsavel ? normalizarResponsavel(entrada.responsavel) : null;

      if (versaoEntrada !== null) {
        if (versaoEntrada < contexto.responsavelVersao) {
          return {
            status: 'ignorada',
            duplicada: false,
            motivo: 'versao_responsavel_obsoleta',
            empresa: contexto.empresa,
            conversa: contexto.conversa,
            estado: contexto.estado,
            responsavel: contexto.responsavel,
            responsavel_versao: contexto.responsavelVersao,
            respostaTexto: null,
          };
        }
        if (versaoEntrada === contexto.responsavelVersao && respEntrada && respEntrada !== contexto.responsavel) {
          contexto.responsavel = RESPONSAVEIS.HUMANO;
          this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
          return {
            status: 'ignorada',
            duplicada: false,
            motivo: 'conflito_versao_responsavel',
            empresa: contexto.empresa,
            conversa: contexto.conversa,
            estado: contexto.estado,
            responsavel: contexto.responsavel,
            responsavel_versao: contexto.responsavelVersao,
            respostaTexto: null,
          };
        }
        if (versaoEntrada > contexto.responsavelVersao && respEntrada && respEntrada !== RESPONSAVEIS.JAADE) {
          contexto.responsavel = respEntrada;
          contexto.responsavelVersao = versaoEntrada;
          if (respEntrada === RESPONSAVEIS.HUMANO) {
            this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
          } else if (respEntrada === RESPONSAVEIS.AGUARDANDO_HUMANO) {
            this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);
          }
        }
      }

      if (contexto.reconciliacaoPendente) {
        return {
          status: 'ignorada',
          duplicada: false,
          motivo: 'reconciliacao_pendente',
          empresa: contexto.empresa,
          conversa: contexto.conversa,
          estado: contexto.estado,
          responsavel: contexto.responsavel,
          responsavel_versao: contexto.responsavelVersao,
          reconciliacaoPendente: true,
          respostaTexto: null,
        };
      }

      if (contexto.responsavel !== RESPONSAVEIS.JAADE) {
        const motivoSuspensao = contexto.responsavel === RESPONSAVEIS.HUMANO
          ? 'automacao_suspensa_atendimento_humano'
          : 'automacao_suspensa_aguardando_humano';
        return {
          status: 'ignorada',
          duplicada: false,
          motivo: motivoSuspensao,
          empresa: contexto.empresa,
          conversa: contexto.conversa,
          estado: contexto.estado,
          fluxo: contexto.fluxo,
          intencao: null,
          responsavel: contexto.responsavel,
          responsavel_versao: contexto.responsavelVersao,
          proximoPasso: 'manter_silencio_automacao',
          dadosConhecidos: { ...contexto.dadosConhecidos },
          dadosFaltantes: [],
          acaoExternaDesabilitada: false,
          respostaTexto: null,
        };
      }

      if (
        contexto.rascunho &&
        !contexto.rascunho.cancelado &&
        contexto.rascunho.estaExpirado(agoraMs) &&
        contexto.estado !== ESTADOS.EXPIRADO
      ) {
        this._transicionar(contexto, ESTADOS.EXPIRADO);
      }

      const versaoNoInicio = contexto.responsavelVersao;
      const analise = identificarIntencao({
        texto: entrada.texto || '',
        tipo: entrada.tipo || 'texto',
        contexto,
        mensagemCitada: entrada.mensagemCitada || null,
      });

      const frase = normalizarTexto(entrada.texto);
      const ativo = contexto.rascunho && !contexto.rascunho.cancelado &&
        !contexto.rascunho.chamadoRegistradoProtocolo && contexto.estado !== ESTADOS.EXPIRADO;
      if (ativo && contexto.estado === ESTADOS.COLETANDO_INFORMACOES && /^[12]$/.test(frase)) {
        const faltaEscolha = this._calcularDadosFaltantesAbertura(contexto)[0];
        // D-4: o ambiente é sempre Produção; não existe escolha de ambiente.
        if (faltaEscolha === 'sistema') {
          analise.entidades.sistema = frase === '1' ? 'TOTVS Protheus' : 'SoftExpert';
          analise.intencao = INTENCOES.ABERTURA_CHAMADO;
        }
      }
      // Coleta do sistema respondida pelo nome ("Protheus", "é no SoftExpert"): vale como a escolha.
      if (ativo && contexto.estado === ESTADOS.COLETANDO_INFORMACOES && analise.entidades.sistema &&
          analise.intencao === INTENCOES.AMBIGUA && this._calcularDadosFaltantesAbertura(contexto)[0] === 'sistema') {
        analise.intencao = INTENCOES.ABERTURA_CHAMADO;
      }
      const emRevisao = ativo && contexto.estado === ESTADOS.AGUARDANDO_CONFIRMACAO;
      const coletando = ativo && contexto.estado === ESTADOS.COLETANDO_INFORMACOES;
      const relatoAtual = ativo && (contexto.rascunho.dados.relato || contexto.dadosConhecidos.relato);
      if (!emRevisao) { contexto.corrigindoRelato = false; contexto.complementoPendente = null; }
      const lembra = /^(onde paramos|o que eu disse|qual (?:e )?o resumo|me (?:mostra|mostre|lembra) (?:o )?resumo|pode repetir|cade (?:o )?resumo)[?.! ]*$/.test(frase);
      // Resposta à pergunta "Quer que eu acrescente isso ao relato? 1 - Sim / 2 - Não". Vem antes de tudo:
      // aqui "1" é "sim, acrescentar" e "2" é "não" (nunca confirmação nem cancelamento do chamado).
      if (emRevisao && contexto.complementoPendente && entrada.tipo === 'texto' && !lembra && analise.intencao !== INTENCOES.SAUDACAO) {
        const resp = frase.replace(/[.!]+$/, '').trim();
        if (/^(?:1|sim|s|pode|pode sim|acrescenta|acrescentar|acrescente|sim,? acrescenta(?:r)?|isso|ok)$/.test(resp)) {
          analise.intencao = INTENCOES.CORRECAO; analise.motivo = 'complemento_aceito';
        } else if (/^(?:2|nao|n|nao precisa|deixa|deixa assim|nao acrescenta(?:r)?)$/.test(resp)) {
          analise.intencao = INTENCOES.RETOMADA_ATENDIMENTO; analise.motivo = 'complemento_recusado';
          contexto.complementoPendente = null;
        } else if (analise.intencao !== INTENCOES.CANCELAMENTO && analise.intencao !== INTENCOES.SOLICITACAO_HUMANO &&
            analise.intencao !== INTENCOES.SOLICITACAO_CONSULTOR) {
          analise.intencao = INTENCOES.AMBIGUA;
          analise.motivo = temConteudoDeRelato(frase) ? 'complemento_na_confirmacao' : 'complemento_reperguntar';
        }
      }
      if (ativo && (lembra || analise.intencao === INTENCOES.SAUDACAO)) {
        analise.intencao = INTENCOES.RETOMADA_ATENDIMENTO;
      } else if (emRevisao && analise.intencao === INTENCOES.AMBIGUA && analise.motivo !== 'revisar_sem_confirmar' &&
          (analise.entidades.ambiente || analise.entidades.sistema) && !frase.includes('?')) {
        analise.intencao = INTENCOES.CORRECAO;
      } else if (emRevisao && contexto.corrigindoRelato && entrada.tipo === 'texto' &&
          [INTENCOES.AMBIGUA, INTENCOES.NOVA_SOLICITACAO, INTENCOES.ABERTURA_CHAMADO].includes(analise.intencao) &&
          analise.motivo !== 'revisar_sem_confirmar' && (sanearTextoLivre(entrada.texto || '') || '').trim().length >= 8) {
        // O cliente pediu para alterar o relato: esta mensagem substitui o relato (não soma).
        analise.intencao = INTENCOES.CORRECAO;
        analise.motivo = 'relato_substituido';
      }
      // A IA só ajuda a interpretar relatos. Não recebe autoridade sobre o fluxo.
      // Na confirmação, ou na coleta de outro campo com o relato já escrito, a IA não transforma
      // a mensagem em relato (C1/C2, 23/12/2026): só pode pedir para relembrar o resumo.
      const podeSerRelato = !emRevisao && !(coletando && relatoAtual);
      if (analise.intencao === INTENCOES.AMBIGUA && analise.motivo === 'nao_classificada_com_seguranca' &&
          this.interpretarMensagem && entrada.tipo === 'texto' && frase.length >= 8 &&
          !entrada.texto.includes('@') && !/\b(nao|sim|confirmo|registrar|abrir|cancelar|senha|codigo)\b/.test(frase)) {
        const sugestao = await this.interpretarMensagem({
          empresa: entrada.empresa, texto: entrada.texto,
          relato: ativo ? contexto.rascunho.dados.relato : null,
          historico: ativo ? entrada.historicoRecente : [],
        });
        if (sugestao === 'relembrar' && ativo) analise.intencao = INTENCOES.RETOMADA_ATENDIMENTO;
        if (emRevisao && (sugestao === 'relato' || sugestao === 'complemento')) analise.motivo = 'complemento_na_confirmacao';
        if (podeSerRelato && (sugestao === 'relato' || (sugestao === 'complemento' && ativo)))
          analise.intencao = INTENCOES.NOVA_SOLICITACAO;
      }
      // §6: na confirmação nada é somado ao relato fora da etapa de relato. Um complemento solto recebe
      // orientação ("alterar relato") e o resumo vigente continua valendo.
      if (emRevisao && !contexto.corrigindoRelato &&
          (analise.intencao === INTENCOES.NOVA_SOLICITACAO || analise.intencao === INTENCOES.ABERTURA_CHAMADO)) {
        analise.intencao = INTENCOES.AMBIGUA;
        analise.motivo = 'complemento_na_confirmacao';
      }
      // Sem a IA: na confirmação, texto com conteúdo (3+ palavras) que não é pergunta é tratado como complemento (pergunta
      // se acrescenta); resposta vaga ou pergunta reapresenta o resumo.
      if (emRevisao && analise.intencao === INTENCOES.AMBIGUA && analise.motivo === 'nao_classificada_com_seguranca' &&
          !lembra && !frase.includes('?') && frase.split(/\s+/).filter(Boolean).length >= 3 && temConteudoDeRelato(frase)) {
        analise.motivo = 'complemento_na_confirmacao';
      }
      // C1 (23/12/2026): mensagem confusa na confirmação ou na coleta NUNCA tira a conversa da etapa.
      // Reapresenta o resumo (ou a pergunta pendente) em vez de "me conta o que está acontecendo",
      // que fazia a frase seguinte ser somada ao relato.
      if ((emRevisao || coletando) && !['revisar_sem_confirmar', 'complemento_na_confirmacao', 'complemento_reperguntar'].includes(analise.motivo) &&
          (analise.intencao === INTENCOES.AMBIGUA || analise.intencao === INTENCOES.SEM_RELACAO)) {
        analise.intencao = INTENCOES.RETOMADA_ATENDIMENTO;
      }
      await this._enriquecerDadosConhecidos(contexto, entrada,
        analise.motivo === 'revisar_sem_confirmar' ? {} : analise.entidades);

      if (contexto.responsavel !== RESPONSAVEIS.JAADE || contexto.responsavelVersao !== versaoNoInicio) {
        return {
          status: 'descartada',
          duplicada: false,
          motivo: 'responsavel_alterado_durante_processamento',
          empresa: contexto.empresa,
          conversa: contexto.conversa,
          estado: contexto.estado,
          responsavel: contexto.responsavel,
          responsavel_versao: contexto.responsavelVersao,
          respostaTexto: null,
        };
      }

      // A pergunta do complemento só continua aberta se esta mensagem for a resposta a ela (ou um novo
      // complemento). Qualquer outro caminho (resumo, correção, cancelamento) a descarta: assim um "1"
      // depois de um resumo reapresentado sempre significa "confirmar", nunca "acrescentar".
      const mantemComplemento = (analise.intencao === INTENCOES.AMBIGUA &&
          ['complemento_na_confirmacao', 'complemento_reperguntar'].includes(analise.motivo)) ||
        (analise.intencao === INTENCOES.CORRECAO && analise.motivo === 'complemento_aceito');
      if (!mantemComplemento) contexto.complementoPendente = null;

      let proximoPasso = 'esclarecer_intencao';
      let dadosFaltantes = [];
      let respostaTexto = '';
      let acaoExternaDesabilitada = false;
      let acaoExternaIndisponivel = false;
      let dependenciaExterna = null;
      let notificacaoSituacao = null;
      let rascunhoPreservado = false;
      let registroLocal = false;
      let chamadoSoftExpert = false;
      let protocoloLocal = null;

      // 1. Cancelamento
      if ((analise.motivo === 'complemento_na_confirmacao' || analise.motivo === 'complemento_reperguntar') && contexto.rascunho) {
        // Decisão do usuário (23/12/2026): na confirmação, complemento só entra no relato se o cliente aceitar.
        if (analise.motivo === 'complemento_na_confirmacao')
          contexto.complementoPendente = (sanearTextoLivre(entrada.texto || '') || '').trim().slice(0, 2000);
        proximoPasso = 'perguntar_complemento';
        respostaTexto = `Quer que eu acrescente isto ao relato do chamado?\n\n_${contexto.complementoPendente}_\n\n1 - *Sim, acrescentar*\n2 - *Não*`;
      } else if (analise.motivo === 'revisar_sem_confirmar' && contexto.rascunho) {
        proximoPasso = 'reapresentar_previa_por_ambiguidade';
        respostaTexto = GUIA_CORRECAO;
      } else if (analise.intencao === INTENCOES.CANCELAMENTO) {
        contexto.fluxo = FLUXOS.CANCELAMENTO;
        if (contexto.rascunho) {
          contexto.rascunho.cancelar();
        }
        this._transicionar(contexto, ESTADOS.CANCELADO);
        proximoPasso = 'encerrar_fluxo_atual';
        respostaTexto = 'Tudo bem, cancelei o atendimento em andamento. Se precisar de algo depois, é só me chamar.';
      }
      // 2. Pedido de consultor / humano (A1 + A2 + contrato POST /v1/conversas/:id/transferir)
      else if (
        analise.intencao === INTENCOES.SOLICITACAO_CONSULTOR ||
        analise.intencao === INTENCOES.SOLICITACAO_HUMANO
      ) {
        contexto.fluxo = FLUXOS.TRANSFERENCIA;
        const setorAlvo = entrada.setorTransferencia || contexto.setorPadraoTransferencia || 'suporte';
        let consultorAlvo = entrada.consultorId || null;

        if (!consultorAlvo && analise.intencao === INTENCOES.SOLICITACAO_CONSULTOR && this.capacidades.consultarConsultoresReal) {
          const resCons = await this.adaptadores.consultarConsultores({
            empresa: contexto.empresa,
            setor: setorAlvo,
            nome: entrada.texto,
          });
          if (resCons && resCons.sucesso !== false && Array.isArray(resCons.itens) && resCons.itens.length === 1) {
            consultorAlvo = resCons.itens[0].id;
          }
        }

        if (this.capacidades.transferirHumanoReal) {
          // B1 + B5: gerar chave nova por intenção; reutilizar apenas se houver pedido pendente de conciliação (resultado incerto/conflito)
          const idempotencyKey = entrada.idempotencyKey ||
            (contexto.transferenciaPendente && contexto.transferenciaPendente.idempotencyKey) ||
            `trf:${contexto.empresa}:${contexto.canal}:${contexto.conversa}:${entrada.evento}`;

          contexto.transferenciaPendente = {
            idempotencyKey,
            setor: setorAlvo,
            consultor: consultorAlvo,
            motivo: entrada.texto || analise.intencao,
            responsavel_versao: contexto.responsavelVersao,
          };

          const resTransf = await this.adaptadores.transferirHumano({
            empresa: contexto.empresa,
            canal: contexto.canal,
            conversa: contexto.conversa,
            setor: setorAlvo,
            consultor: consultorAlvo,
            motivo: entrada.texto || analise.intencao,
            responsavel_versao: contexto.responsavelVersao,
            idempotencyKey,
          });

          // B3: diferenciar 409 idempotencia_conflito de 409 responsavel_alterado (preserva pedido original para conciliação)
          if (
            resTransf &&
            (resTransf.erro === 'idempotencia_conflito' || resTransf.motivo === 'idempotencia_conflito')
          ) {
            contexto.reconciliacaoPendente = true;
            this._transicionar(contexto, ESTADOS.FALHA_PENDENTE);
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F06.2 (Claude - POST /v1/conversas/:id/transferir)';
            proximoPasso = 'reconciliar_conflito_idempotencia_transferencia';
            respostaTexto = null;
          }
          // HTTP 409 responsavel_alterado -> conclui/encerra intenção atual e suspende automação
          else if (
            resTransf &&
            (resTransf.status === 409 ||
              resTransf.motivo === 'responsavel_alterado' ||
              resTransf.erro === 'responsavel_alterado')
          ) {
            contexto.transferenciaPendente = null;
            contexto.responsavel = RESPONSAVEIS.HUMANO;
            contexto.reconciliacaoPendente = true;
            this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
            proximoPasso = 'reconciliar_apos_409_transferencia';
            respostaTexto = null;
          }
          // B4: HTTP 200 repetido -> conclui intenção e trata resultado original
          else if (resTransf && resTransf.status === 200 && resTransf.resultado) {
            contexto.transferenciaPendente = null;
            notificacaoSituacao = (resTransf.notificacao && resTransf.notificacao.situacao)
              ? resTransf.notificacao.situacao
              : null;
            if (
              resTransf.responsavel_versao !== null &&
              resTransf.responsavel_versao !== undefined &&
              Number.isFinite(Number(resTransf.responsavel_versao))
            ) {
              contexto.responsavelVersao = Number(resTransf.responsavel_versao);
            }

            if (resTransf.resultado === 'aceita') {
              contexto.responsavel = RESPONSAVEIS.HUMANO;
              this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
              proximoPasso = 'transferencia_repetida_ja_aceita';
              respostaTexto = null;
            } else if (resTransf.resultado === 'aguardando') {
              contexto.responsavel = RESPONSAVEIS.AGUARDANDO_HUMANO;
              this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);
              proximoPasso = 'transferencia_repetida_aguardando';
              respostaTexto = null;
            } else if (resTransf.resultado === 'recusada' || resTransf.resultado === 'expirada') {
              contexto.responsavel = RESPONSAVEIS.AGUARDANDO_HUMANO;
              this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);
              proximoPasso = `transferencia_repetida_${resTransf.resultado}`;
              respostaTexto = null;
            } else if (resTransf.resultado === 'cancelada') {
              contexto.responsavel = RESPONSAVEIS.HUMANO;
              contexto.reconciliacaoPendente = true;
              this._transicionar(contexto, ESTADOS.ATENDIMENTO_HUMANO);
              proximoPasso = 'transferencia_repetida_cancelada';
              respostaTexto = null;
            }
          }
          // HTTP 202 aguardando -> conclui intenção de pedido de transferência (vai para fila)
          else if (resTransf && (resTransf.sucesso === true || resTransf.status === 202 || resTransf.resultado === 'aguardando')) {
            contexto.transferenciaPendente = null;
            contexto.responsavel = RESPONSAVEIS.AGUARDANDO_HUMANO;
            if (
              resTransf.responsavel_versao !== null &&
              resTransf.responsavel_versao !== undefined &&
              Number.isFinite(Number(resTransf.responsavel_versao))
            ) {
              contexto.responsavelVersao = Number(resTransf.responsavel_versao);
            }
            this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);

            notificacaoSituacao = (resTransf.notificacao && resTransf.notificacao.situacao)
              ? resTransf.notificacao.situacao
              : null;

            if (notificacaoSituacao === 'nao_enviada') {
              proximoPasso = 'aguardar_fila_notificacao_nao_enviada';
              respostaTexto = 'Encaminhei sua solicitação para a fila do setor responsável. Um consultor assumirá o atendimento em breve.';
            } else {
              proximoPasso = 'aguardar_aceite_consultor';
              respostaTexto = 'Encaminhei sua solicitação para a fila de atendimento humano. Aguarde o aceite de um consultor.';
            }
          }
          // A2 + B5: Resultado incerto -> PRESERVA contexto.transferenciaPendente para conciliação
          else if (resTransf && resTransf.resultadoIncerto === true) {
            contexto.reconciliacaoPendente = true;
            this._transicionar(contexto, ESTADOS.FALHA_PENDENTE);
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F06.1 (Claude - POST /v1/conversas/:id/transferir)';
            proximoPasso = 'reconciliar_transferencia_incerta';
            respostaTexto = 'Estou verificando o status do seu encaminhamento antes de prosseguir. Aguarde um instante.';
          }
          // A2 + B5: Falha definitiva -> ENCERRA intenção (transferenciaPendente = null) para que próxima intenção gere chave nova
          else {
            contexto.transferenciaPendente = null;
            contexto.responsavel = RESPONSAVEIS.JAADE;
            this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F06.1 (Claude - POST /v1/conversas/:id/transferir)';
            proximoPasso = 'transferencia_indisponivel';
            respostaTexto = 'Não foi possível encaminhar para um consultor neste momento. Continuo por aqui se quiser tentar novamente ou seguir com o chamado.';
          }
        } else {
          contexto.responsavel = RESPONSAVEIS.AGUARDANDO_HUMANO;
          this._transicionar(contexto, ESTADOS.AGUARDANDO_CONSULTOR);
          acaoExternaDesabilitada = true;
          dependenciaExterna = 'F06.1 (Claude - POST /v1/conversas/:id/transferir)';
          proximoPasso = 'transferencia_pendente_integracao_f06';
          respostaTexto = 'Entendi que você deseja atendimento humano. No momento esta transferência automática está em modo simulado aguardando integração.';
        }
      }
      // 3. Retomada de atendimento
      else if (analise.intencao === INTENCOES.RETOMADA_ATENDIMENTO) {
        if (contexto.estado === ESTADOS.CANCELADO || contexto.estado === ESTADOS.EXPIRADO) {
          contexto.rascunho = null;
          this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
          contexto.fluxo = FLUXOS.TRIAGEM;
          proximoPasso = 'perguntar_nova_necessidade';
          respostaTexto = 'Atendimento retomado. Como posso ajudar você agora?';
        } else if (ativo && !contexto.rascunho.previaId) {
          const falta = this._calcularDadosFaltantesAbertura(contexto)[0];
          proximoPasso = falta === 'sistema' ? 'perguntar_sistema' : falta === 'ambiente' ? 'perguntar_ambiente' : 'perguntar_detalhe_problema';
          const pergunta = falta === 'sistema'
            ? 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert'
            : falta === 'ambiente'
              ? 'Qual é o *ambiente*?\n1 - Produção\n2 - Homologação (testes)'
              : 'Pode me contar com suas palavras o que está acontecendo? 😊';
          respostaTexto = [contexto.rascunho.gerarResumoTexto(), pergunta].filter(Boolean).join('\n\n');
        } else if (ativo) {
          this._transicionar(contexto, ESTADOS.AGUARDANDO_CONFIRMACAO);
          contexto.rascunho.registrarPreviaEmitida(agoraMs);
          proximoPasso = 'retomar_previa_preservada';
          respostaTexto = `Vamos continuar de onde paramos. Confira o resumo da solicitação local.\n\n${contexto.rascunho.pedirConfirmacao()}`;
        } else {
          this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
          proximoPasso = 'continuar_fluxo_ativo';
          respostaTexto = 'Seguimos com o seu atendimento. Em que posso ajudar?';
        }
      }
      // 4. Confirmação em estado expirado ou cancelado
      else if (
        analise.intencao === INTENCOES.CONFIRMACAO &&
        (contexto.estado === ESTADOS.EXPIRADO || contexto.estado === ESTADOS.CANCELADO)
      ) {
        proximoPasso = 'solicitar_retomada_apos_expiracao_ou_cancelamento';
        respostaTexto = contexto.estado === ESTADOS.EXPIRADO
          ? 'Esse atendimento expirou por inatividade. Se quiser continuar, diga "retomar" que começamos novamente.'
          : 'Esse atendimento foi cancelado. Se quiser iniciar novamente, é só me chamar ou dizer "retomar".';
      }
      // 5. Correção de rascunho
      else if (analise.intencao === INTENCOES.CORRECAO) {
        if (!contexto.rascunho) {
          contexto.rascunho = new RascunhoAtendimento(contexto.dadosConhecidos, {
            ttlMs: this.rascunhoTtlMs,
            agoraMs,
          });
        }
        const alteracoes = {};
        const substituirRelato = analise.motivo === 'relato_substituido';
        const somarComplemento = analise.motivo === 'complemento_aceito';
        const palavras = frase.split(/\s+/).filter(Boolean).length;
        const alvoCorrecao = /\b(relato|descricao|texto|problema)\b/.test(frase) ? 'relato'
          : /\bsistema\b/.test(frase) ? 'sistema' : /\b(anexo|arquivo|print)\b/.test(frase) ? 'anexo'
          : /\b(ambiente|homologacao|homolog|hml|producao|teste|testes)\b/.test(frase) ? 'ambiente' : null;
        // C3 (23/12/2026): "quero mudar o sistema", "alterar relato", "trocar anexo" são pedidos de
        // correção, não o novo conteúdo. Nada é alterado: a Jaade orienta e mantém o resumo vigente.
        const soComando = !substituirRelato && !somarComplemento && !analise.entidades.sistema &&
          /\b(corrigir|alterar|mudar|trocar|errei|na verdade)\b/.test(frase) &&
          ((alvoCorrecao && palavras <= 7) || palavras <= 3 || alvoCorrecao === 'ambiente');
        if (soComando && contexto.estado === ESTADOS.AGUARDANDO_CONFIRMACAO) {
          contexto.corrigindoRelato = alvoCorrecao === 'relato';
          proximoPasso = 'reapresentar_previa_por_ambiguidade';
          respostaTexto = alvoCorrecao === 'relato'
            ? 'Tudo bem, ainda não registrei nada. Escreva o relato completo como deve ficar: ele vai *substituir* o relato atual.'
            : alvoCorrecao === 'sistema'
              ? 'Tudo bem, ainda não registrei nada. Para trocar o sistema, responda *Protheus* ou *SoftExpert*.'
              : alvoCorrecao === 'anexo'
                ? 'Tudo bem, ainda não registrei nada. Para trocar o anexo, é só enviar o novo arquivo aqui: ele substitui o anterior.'
                : alvoCorrecao === 'ambiente'
                  ? 'Pelo WhatsApp os chamados são sempre abertos para o ambiente de *Produção*. Se o problema acontece em outro ambiente, responda *alterar relato* e conte isso no relato.'
                : GUIA_CORRECAO;
        } else {
          if (somarComplemento) {
            const atual = contexto.rascunho.dados.relato || contexto.dadosConhecidos.relato || '';
            const relatoSomado = [atual, contexto.complementoPendente].filter(Boolean).join('\n');
            alteracoes.relato = relatoSomado;
            contexto.dadosConhecidos.relato = relatoSomado;
            contexto.complementoPendente = null;
          } else if (substituirRelato) {
            contexto.corrigindoRelato = false;
          } else if (analise.entidades.sistema) {
            alteracoes.sistema = analise.entidades.sistema;
            contexto.dadosConhecidos.sistema = analise.entidades.sistema;
          }
          if (analise.entidades.ambiente) {
            alteracoes.ambiente = analise.entidades.ambiente;
            contexto.dadosConhecidos.ambiente = analise.entidades.ambiente;
          }
          if (!somarComplemento && (substituirRelato || (!alteracoes.sistema && !alteracoes.ambiente && entrada.texto))) {
            const relatoSaneado = sanearTextoLivre(entrada.texto);
            alteracoes.relato = relatoSaneado;
            contexto.dadosConhecidos.relato = relatoSaneado;
          }
          contexto.rascunho.atualizar(alteracoes, agoraMs);
          contexto.rascunho.registrarPreviaEmitida(agoraMs);
          this._transicionar(contexto, ESTADOS.AGUARDANDO_CONFIRMACAO);
          proximoPasso = 'reapresentar_previa_corrigida';
          respostaTexto = `Obrigada por avisar. Confira como ficou sua solicitação local.\n\n${contexto.rascunho.pedirConfirmacao()}`;
        }
      }
      // 6. Resposta a notificação / aviso ou informação de resolução
      else if (
        analise.intencao === INTENCOES.RESPOSTA_NOTIFICACAO ||
        analise.intencao === INTENCOES.INFORMACAO_RESOLUCAO
      ) {
        contexto.fluxo = FLUXOS.RESPOSTA_AVISO;
        this._transicionar(contexto, ESTADOS.RESPONDENDO_AVISO);
        if (analise.intencao === INTENCOES.INFORMACAO_RESOLUCAO) {
          proximoPasso = 'registrar_retorno_resolucao_sem_encerrar_automatico';
          respostaTexto = 'Que ótimo saber que resolveu! Vou registrar seu retorno no atendimento correspondente sem encerrar automaticamente até a validação final.';
        } else if (!this.capacidades.complementarChamadoReal) {
          acaoExternaDesabilitada = true;
          dependenciaExterna = 'F05/F09 (vincular resposta ao chamado)';
          proximoPasso = 'vincular_resposta_aviso_simulado';
          respostaTexto = 'Recebi sua mensagem. Ainda não consigo incluir essa resposta no chamado por aqui.';
        } else {
          const resAviso = await this.adaptadores.complementarChamado({
            empresa: contexto.empresa,
            fonte: contexto.fonte,
            notificacaoId: contexto.notificacaoPendenteId,
            chamado: contexto.dadosConhecidos.chamadoRelacionado,
            texto: entrada.texto,
          });
          if (resAviso && resAviso.sucesso === true) {
            proximoPasso = 'registrar_resposta_notificacao';
            respostaTexto = 'Recebi seu retorno e vinculei ao chamado relacionado.';
          } else {
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F05/F09 (vincular resposta ao chamado)';
            proximoPasso = 'falha_vincular_resposta_notificacao';
            respostaTexto = 'Não consegui registrar sua resposta no chamado neste momento. Tente novamente em instantes.';
          }
        }
      }
      // 7. Consulta de chamado (preserva rascunho de abertura se houve troca de assunto - F03.3)
      else if (analise.intencao === INTENCOES.CONSULTA_CHAMADO) {
        if (contexto.rascunho && !contexto.rascunho.cancelado) {
          rascunhoPreservado = true;
        }
        contexto.fluxo = FLUXOS.CONSULTA;
        this._transicionar(contexto, ESTADOS.CONSULTANDO_CHAMADO);
        if (!contexto.identidadeVerificada) {
          this._transicionar(contexto, ESTADOS.AGUARDANDO_IDENTIFICACAO);
          dadosFaltantes = ['identificacao_solicitante'];
          proximoPasso = 'solicitar_identificacao_para_consulta';
          respostaTexto = 'Para consultar seus chamados com segurança, preciso confirmar sua identificação primeiro. Qual é o seu e-mail corporativo?';
        } else if (!this.capacidades.consultarChamadoReal) {
          acaoExternaDesabilitada = true;
          dependenciaExterna = 'F05 (Codex - consultarChamado)';
          proximoPasso = 'consulta_desabilitada_aguardando_f05';
          respostaTexto = rascunhoPreservado
            ? 'Ainda não consigo consultar chamados por aqui. Guardei o que você me contou. Para continuar, diga “onde paramos?”.'
            : 'Ainda não consigo consultar o andamento pelo WhatsApp. Você pode acompanhar seu chamado no SoftExpert.';
        } else {
          const resConsulta = await this.adaptadores.consultarChamado({
            empresa: contexto.empresa,
            fonte: contexto.fonte,
            solicitante: contexto.dadosConhecidos.solicitante,
            protocolo: contexto.dadosConhecidos.chamadoRelacionado,
          });
          if (resConsulta && resConsulta.sucesso === true) {
            proximoPasso = 'exibir_resultado_consulta';
            respostaTexto = resConsulta.resumoTexto;
          } else {
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F05 (Codex - consultarChamado)';
            proximoPasso = 'consulta_indisponivel';
            respostaTexto = 'Não foi possível consultar seus chamados no momento porque o serviço está indisponível.';
          }
        }
      }
      // 8. Complementação de chamado / envio de evidências
      else if (
        analise.intencao === INTENCOES.COMPLEMENTACAO_CHAMADO ||
        analise.intencao === INTENCOES.ENVIO_EVIDENCIAS
      ) {
        if (contexto.rascunho && !contexto.rascunho.cancelado) {
          rascunhoPreservado = true;
        }
        contexto.fluxo = FLUXOS.COMPLEMENTO;
        this._transicionar(contexto, ESTADOS.COMPLEMENTANDO_CHAMADO);
        if (!contexto.identidadeVerificada) {
          this._transicionar(contexto, ESTADOS.AGUARDANDO_IDENTIFICACAO);
          dadosFaltantes = ['identificacao_solicitante'];
          proximoPasso = 'solicitar_identificacao_para_complemento';
          respostaTexto = 'Antes de anexar ou complementar um chamado, preciso confirmar sua identificação. Qual é o seu e-mail corporativo?';
        } else if (!contexto.dadosConhecidos.chamadoRelacionado) {
          dadosFaltantes = ['chamado_relacionado'];
          proximoPasso = 'solicitar_protocolo_ou_selecao_chamado';
          respostaTexto = 'Qual é o número do chamado que você deseja complementar?';
        } else if (!this.capacidades.complementarChamadoReal) {
          acaoExternaDesabilitada = true;
          dependenciaExterna = 'F05 (Codex - complementarChamado)';
          proximoPasso = 'complemento_desabilitado_aguardando_f05';
          respostaTexto = `Ainda não consigo atualizar o chamado ${contexto.dadosConhecidos.chamadoRelacionado} pelo WhatsApp. Você pode incluir a informação pelo SoftExpert.`;
        } else {
          const resComp = await this.adaptadores.complementarChamado({
            empresa: contexto.empresa,
            fonte: contexto.fonte,
            chamado: contexto.dadosConhecidos.chamadoRelacionado,
            texto: entrada.texto,
          });
          if (resComp && resComp.sucesso === true) {
            proximoPasso = 'registrar_complemento_chamado';
            respostaTexto = `Complemento registrado no chamado ${contexto.dadosConhecidos.chamadoRelacionado}.`;
          } else {
            acaoExternaIndisponivel = true;
            dependenciaExterna = 'F05 (Codex - complementarChamado)';
            proximoPasso = 'complemento_indisponivel';
            respostaTexto = 'Não foi possível registrar o complemento no chamado neste momento.';
          }
        }
      }
      // 9. Abertura / nova solicitação de suporte (permite nova intenção após conclusão/cancelamento/expiração)
      else if (
        analise.intencao === INTENCOES.NOVA_SOLICITACAO ||
        analise.intencao === INTENCOES.ABERTURA_CHAMADO
      ) {
        contexto.fluxo = FLUXOS.ABERTURA;
        const rascunhoEncerrado = Boolean(
          contexto.rascunho &&
          (contexto.rascunho.cancelado ||
            contexto.rascunho.chamadoRegistradoProtocolo ||
            contexto.estado === ESTADOS.EXPIRADO)
        );

        if (rascunhoEncerrado) {
          contexto.rascunho = null;
          Object.assign(contexto.dadosConhecidos, {
            relato: null, sistema: analise.entidades.sistema, ambiente: analise.entidades.ambiente,
            urgencia: null, chamadoRelacionado: analise.entidades.protocolo,
          });
        }
        {
          const trecho = sanearTextoLivre(entrada.texto)?.trim();
          const soPedido = /^(?:oi[,!]? )?(?:quero |preciso |gostaria de )?(?:abrir|criar|registrar) (?:um )?chamado[.! ]*$/.test(frase);
          const soCampo = /^(?:(?:e|foi|no|na|em|ambiente|de|o|a) )*(?:protheus|proteus|protheu|proteu|totvs|totus|totos|(?:totvs|totus|totos) (?:protheus|proteus)|(?:protheus|proteus) (?:totvs|totus|totos)|softexpert|soft expert|soft-expert|sesuite|se suite|soft|se|producao|prod|homologacao|homolog|hml|teste|testes)[.! ]*$/.test(frase);
          if (trecho && !soPedido && !soCampo) {
            const anterior = contexto.dadosConhecidos.relato;
            if (!anterior) contexto.dadosConhecidos.relato = trecho;
            else if (!anterior.split('\n').includes(trecho)) contexto.dadosConhecidos.relato = anterior + '\n' + trecho;
          }
          if (!contexto.rascunho) {
            contexto.rascunho = new RascunhoAtendimento(contexto.dadosConhecidos, {
              ttlMs: this.rascunhoTtlMs,
              agoraMs,
            });
          } else {
            contexto.rascunho.atualizar({
              sistema: contexto.dadosConhecidos.sistema,
              ambiente: contexto.dadosConhecidos.ambiente,
              relato: contexto.dadosConhecidos.relato,
            }, agoraMs);
          }
        }

        dadosFaltantes = this._calcularDadosFaltantesAbertura(contexto);

        if (!contexto.identidadeVerificada) {
          this._transicionar(contexto, ESTADOS.AGUARDANDO_IDENTIFICACAO);
          proximoPasso = 'solicitar_identificacao_para_abertura';
          respostaTexto = 'Entendi sua solicitação. Para continuar com segurança, qual é o seu e-mail corporativo?';
        } else if (dadosFaltantes.length > 0) {
          this._transicionar(contexto, ESTADOS.COLETANDO_INFORMACOES);
          const primeiroFaltante = dadosFaltantes[0];
          if (primeiroFaltante === 'sistema') {
            proximoPasso = 'perguntar_sistema';
            respostaTexto = 'Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert';
          } else if (primeiroFaltante === 'ambiente') {
            proximoPasso = 'perguntar_ambiente';
            respostaTexto = 'Qual é o *ambiente*?\n1 - Produção\n2 - Homologação (testes)';
          } else {
            proximoPasso = 'perguntar_detalhe_problema';
            respostaTexto = 'Pode me contar com suas palavras o que está acontecendo para eu registrar certinho para você? 😊';
          }
        } else {
          this._transicionar(contexto, ESTADOS.AGUARDANDO_CONFIRMACAO);
          contexto.rascunho.registrarPreviaEmitida(agoraMs);
          if (!this.capacidades.abrirChamadoReal) {
            acaoExternaDesabilitada = true;
            dependenciaExterna = 'F04 (Codex - abrirChamado)';
          }
          proximoPasso = 'apresentar_previa_para_confirmacao';
          respostaTexto = `Confira se entendi bem.\n\n${contexto.rascunho.pedirConfirmacao()}`;
        }
      }
      // 10. Confirmação (A5: vínculo inequívoco, atraso e concorrência)
      else if (analise.intencao === INTENCOES.CONFIRMACAO) {
        if (!contexto.rascunho) {
          proximoPasso = 'confirmacao_sem_rascunho';
          respostaTexto = 'Não há nenhuma solicitação pendente de confirmação no momento. Como posso ajudar?';
        } else {
          let { versaoAlvo, previaIdAlvo } = this._extrairReferenciaConfirmacao(entrada);
          // "1 - Confirmar abertura" só aparece no resumo mais recente. Com a mensagem posterior à emissão
          // desse resumo, o "1" vale como confirmação da versão vigente (a regra de atraso continua valendo;
          // um "sim" solto depois de correção segue exigindo a versão — A5).
          if ((versaoAlvo === null || versaoAlvo === undefined) && !previaIdAlvo && frase === '1' && entrada.mensagemEm &&
              contexto.rascunho.previaEmitidaEmMs !== null &&
              (typeof entrada.mensagemEm === 'number' ? entrada.mensagemEm : Date.parse(entrada.mensagemEm)) >= contexto.rascunho.previaEmitidaEmMs) {
            versaoAlvo = contexto.rascunho.versao;
          }
          const conf = contexto.rascunho.confirmar({
            versaoAlvo,
            previaIdAlvo,
            mensagemEm: entrada.mensagemEm || null,
            agoraRef: agoraMs,
          });
          if (!conf.aceita) {
            if (conf.motivo === 'rascunho_expirado') {
              this._transicionar(contexto, ESTADOS.EXPIRADO);
              proximoPasso = 'rascunho_expirado';
              respostaTexto = 'Esse resumo expirou. Diga "retomar" se quiser continuar.';
            } else if (conf.motivo === 'rascunho_ja_registrado') {
              proximoPasso = 'chamado_ja_registrado_sem_duplicidade';
              respostaTexto = `Este chamado já foi registrado sob o protocolo ${conf.protocolo}.`;
            } else {
              contexto.rascunho.registrarPreviaEmitida(agoraMs);
              proximoPasso = conf.motivo === 'confirmacao_ambigua_apos_correcao'
                ? 'reapresentar_previa_por_ambiguidade'
                : 'confirmacao_versao_antiga_recusada';
              respostaTexto = `Ainda não registrei sua solicitação. Vamos conferir o resumo mais recente?\n\n${contexto.rascunho.pedirConfirmacao()}`;
            }
          } else if (!this.capacidades.abrirChamadoReal) {
            acaoExternaDesabilitada = true;
            dependenciaExterna = 'F04 (Codex - confirmarAbertura)';
            proximoPasso = 'abertura_desabilitada_aguardando_f04';
            respostaTexto = `Confirmação recebida na versão ${conf.versao}. O registro real no SoftExpert está desabilitado nesta etapa de simulação.`;
          } else {
            this._transicionar(contexto, ESTADOS.REGISTRANDO_CHAMADO);
            const resAbertura = await this.adaptadores.abrirChamado({
              empresa: contexto.empresa,
              fonte: contexto.fonte,
              conversa: contexto.conversa,
              rascunhoVersao: contexto.rascunho.versao,
              dados: { ...contexto.rascunho.dados },
              chaveEstavel: `${contexto.empresa}:${contexto.fonte}:${contexto.conversa}:${contexto.rascunho.versao}`,
            });
            const protocoloObtido = resAbertura && (resAbertura.protocoloLocal || resAbertura.protocolo);
            const ehRegistroLocal = Boolean(
              resAbertura &&
              resAbertura.sucesso === true &&
              protocoloObtido &&
              (resAbertura.modoRegistro === 'local' ||
                resAbertura.tipoProtocolo === 'local' ||
                Boolean(resAbertura.protocoloLocal))
            );

            if (ehRegistroLocal) {
              contexto.rascunho.marcarChamadoRegistrado(protocoloObtido, 'local');
              this._transicionar(contexto, ESTADOS.CHAMADO_REGISTRADO);
              registroLocal = true;
              chamadoSoftExpert = false;
              protocoloLocal = protocoloObtido;
              proximoPasso = 'solicitacao_registrada_localmente';
              respostaTexto = `Solicitação registrada localmente sob o protocolo ${protocoloObtido} para acompanhamento da equipe. Este registro ainda não cria chamado no SoftExpert.`;
            } else if (resAbertura && resAbertura.sucesso === true && resAbertura.protocolo) {
              contexto.rascunho.marcarChamadoRegistrado(resAbertura.protocolo, 'softexpert');
              this._transicionar(contexto, ESTADOS.CHAMADO_REGISTRADO);
              chamadoSoftExpert = true;
              proximoPasso = 'chamado_registrado';
              respostaTexto = `Chamado registrado com sucesso. Protocolo: ${resAbertura.protocolo}.`;
            } else {
              this._transicionar(contexto, ESTADOS.FALHA_PENDENTE);
              acaoExternaIndisponivel = true;
              dependenciaExterna = 'F04 (Codex - confirmarAbertura)';
              proximoPasso = 'falha_registro_chamado';
              respostaTexto = 'Não foi possível confirmar o registro do chamado no momento. Sua solicitação ficou pendente para verificação.';
            }
          }
        }
      }
      // 11. Saudação
      else if (analise.intencao === INTENCOES.SAUDACAO) {
        if (contexto.estado !== ESTADOS.COLETANDO_INFORMACOES) this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
        proximoPasso = 'saudar_e_identificar_necessidade';
        respostaTexto = 'Olá! Sou a Jaade, assistente de atendimento da J2A. Como posso ajudar você hoje?';
      }
      // 12. Sem relação ou ambígua
      else {
        if (contexto.estado !== ESTADOS.COLETANDO_INFORMACOES) this._transicionar(contexto, ESTADOS.EM_ATENDIMENTO);
        proximoPasso = 'solicitar_esclarecimento';
        respostaTexto = 'Com certeza! 😊 Me conta com suas palavras o que está acontecendo para que eu possa te ajudar da melhor forma.';
      }

      contexto.atualizadoEm = new Date(agoraMs).toISOString();
      contexto.historico.push({
        evento: entrada.evento,
        intencao: analise.intencao,
        estado: contexto.estado,
        instante: contexto.atualizadoEm,
      });

      const resultadoBase = {
        status: 'aceita',
        duplicada: false,
        empresa: contexto.empresa,
        fonte: contexto.fonte,
        aplicacao: contexto.aplicacao,
        canal: contexto.canal,
        conversa: contexto.conversa,
        contato: contexto.contato,
        intencao: analise.intencao,
        confiancaIntencao: analise.confianca,
        entidades: analise.entidades,
        estado: contexto.estado,
        fluxo: contexto.fluxo,
        responsavel: contexto.responsavel,
        responsavel_versao: contexto.responsavelVersao,
        rascunhoVersao: contexto.rascunho ? contexto.rascunho.versao : null,
        rascunhoPreservado,
        registroLocal,
        chamadoSoftExpert,
        protocoloLocal,
        notificacaoSituacao,
        reconciliacaoPendente: contexto.reconciliacaoPendente,
        dadosConhecidos: { ...contexto.dadosConhecidos },
        dadosFaltantes,
        proximoPasso,
        acaoExternaDesabilitada,
        acaoExternaIndisponivel,
        dependenciaExterna,
        respostaTexto,
      };

      return this._despacharSaidaSeHabilitada(contexto, entrada, resultadoBase);
    });
  }

  /**
   * Exporta snapshot sanitizado do estado da conversa e rascunho versionado (Prioridade 17/12).
   * Não inclui telefone, segredos, códigos de verificação nem acesso ao banco.
   */
  exportarEstadoConversa({ empresa, canal, conversa, contato }) {
    const chave = this._chaveContexto({ empresa, canal, conversa, contato });
    const ctx = this.contextos.get(chave);
    if (!ctx) {
      return { encontrado: false, motivo: 'conversa_nao_encontrada' };
    }

    const solicitanteSanitizado = ctx.dadosConhecidos.solicitante
      ? {
          id: ctx.dadosConhecidos.solicitante.id || null,
          nome: ctx.dadosConhecidos.solicitante.nome || null,
        }
      : null;

    return {
      encontrado: true,
      versaoSchema: 1,
      empresa: ctx.empresa,
      fonte: ctx.fonte,
      aplicacao: ctx.aplicacao,
      canal: ctx.canal,
      conversa: ctx.conversa,
      contato: ctx.contato,
      estado: ctx.estado,
      fluxo: ctx.fluxo,
      responsavel: ctx.responsavel,
      responsavelVersao: ctx.responsavelVersao,
      reconciliacaoPendente: ctx.reconciliacaoPendente,
      identidadeVerificada: ctx.identidadeVerificada,
      setorPadraoTransferencia: ctx.setorPadraoTransferencia,
      // Pergunta pendente na confirmação (vale após reinício): complemento aguardando "1 - Sim / 2 - Não"
      // e pedido de reescrever o relato.
      complementoPendente: ctx.complementoPendente || null,
      corrigindoRelato: Boolean(ctx.corrigindoRelato),
      dadosConhecidos: {
        empresa: ctx.dadosConhecidos.empresa,
        fonte: ctx.dadosConhecidos.fonte,
        solicitante: solicitanteSanitizado,
        sistema: ctx.dadosConhecidos.sistema,
        ambiente: ctx.dadosConhecidos.ambiente,
        relato: ctx.dadosConhecidos.relato,
        chamadoRelacionado: ctx.dadosConhecidos.chamadoRelacionado,
      },
      rascunho: ctx.rascunho ? ctx.rascunho.exportar() : null,
      exportadoEmMs: this._obterAgoraMs(),
    };
  }

  /**
   * Restaura estado da conversa e rascunho versionado a partir de snapshot exportado (Prioridade 17/12 + P1).
   * Exige versaoSchema === 1, presença e igualdade estrita de escopo (empresa, fonte, aplicacao, canal, conversa, contato)
   * e igualdade de responsavel_versao quando informada.
   */
  restaurarEstadoConversa(snapshot, esperado = {}) {
    if (!snapshot || typeof snapshot !== 'object') {
      return { restaurado: false, motivo: 'snapshot_invalido' };
    }
    // P1: exigir versão de schema suportada
    if (snapshot.versaoSchema !== 1) {
      return { restaurado: false, motivo: 'versao_schema_nao_suportada' };
    }
    // P1: exigir presença obrigatória de todos os campos de escopo
    if (
      !snapshot.empresa ||
      !snapshot.fonte ||
      !snapshot.aplicacao ||
      !snapshot.canal ||
      !snapshot.conversa ||
      !snapshot.contato ||
      !Number.isFinite(Number(snapshot.responsavelVersao))
    ) {
      return { restaurado: false, motivo: 'escopo_incompleto_no_snapshot' };
    }

    // P1: exigir igualdade estrita dos campos de escopo
    if (esperado.empresa && String(esperado.empresa) !== String(snapshot.empresa)) {
      return { restaurado: false, motivo: 'empresa_divergente_negada' };
    }
    if (esperado.canal && String(esperado.canal) !== String(snapshot.canal)) {
      return { restaurado: false, motivo: 'canal_divergente_negada' };
    }
    if (esperado.conversa && String(esperado.conversa) !== String(snapshot.conversa)) {
      return { restaurado: false, motivo: 'conversa_divergente_negada' };
    }
    if (esperado.contato && String(esperado.contato) !== String(snapshot.contato)) {
      return { restaurado: false, motivo: 'contato_divergente_negado' };
    }
    if (esperado.fonte && String(esperado.fonte) !== String(snapshot.fonte)) {
      return { restaurado: false, motivo: 'fonte_divergente_negada' };
    }
    if (esperado.aplicacao && String(esperado.aplicacao) !== String(snapshot.aplicacao)) {
      return { restaurado: false, motivo: 'aplicacao_divergente_negada' };
    }
    // P1: exigir igualdade da versão do responsável quando informada
    if (
      esperado.responsavel_versao !== null &&
      esperado.responsavel_versao !== undefined &&
      Number.isFinite(Number(esperado.responsavel_versao)) &&
      Number(esperado.responsavel_versao) !== Number(snapshot.responsavelVersao)
    ) {
      return { restaurado: false, motivo: 'versao_responsavel_divergente' };
    }

    const rascunhoRestaurado = snapshot.rascunho ? RascunhoAtendimento.restaurar(snapshot.rascunho) : null;
    const agoraMs = this._obterAgoraMs();
    let estadoRestaurado = snapshot.estado || ESTADOS.INICIAL;

    if (
      rascunhoRestaurado &&
      !rascunhoRestaurado.cancelado &&
      !rascunhoRestaurado.chamadoRegistradoProtocolo &&
      rascunhoRestaurado.estaExpirado(agoraMs)
    ) {
      estadoRestaurado = ESTADOS.EXPIRADO;
    }

    const chave = this._chaveContexto(snapshot);
    const ctx = {
      chave,
      empresa: snapshot.empresa,
      fonte: snapshot.fonte,
      aplicacao: snapshot.aplicacao,
      canal: snapshot.canal,
      conversa: snapshot.conversa,
      contato: snapshot.contato,
      estado: estadoRestaurado,
      fluxo: snapshot.fluxo || FLUXOS.TRIAGEM,
      responsavel: normalizarResponsavel(snapshot.responsavel),
      responsavelVersao: Number(snapshot.responsavelVersao),
      reconciliacaoPendente: Boolean(snapshot.reconciliacaoPendente),
      identidadeVerificada: Boolean(snapshot.identidadeVerificada),
      setorPadraoTransferencia: snapshot.setorPadraoTransferencia || 'suporte',
      complementoPendente: sanearTextoLivre(snapshot.complementoPendente || null) || null,
      corrigindoRelato: Boolean(snapshot.corrigindoRelato),
      dadosConhecidos: {
        empresa: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.empresa) || snapshot.empresa,
        fonte: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.fonte) || snapshot.fonte,
        solicitante: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.solicitante) || null,
        sistema: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.sistema) || null,
        ambiente: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.ambiente) || null,
        relato: sanearTextoLivre((snapshot.dadosConhecidos && snapshot.dadosConhecidos.relato) || null),
        chamadoRelacionado: (snapshot.dadosConhecidos && snapshot.dadosConhecidos.chamadoRelacionado) || null,
      },
      notificacaoPendenteId: null,
      rascunho: rascunhoRestaurado,
      historico: [],
      atualizadoEm: new Date(agoraMs).toISOString(),
    };

    this.contextos.set(chave, ctx);
    return {
      restaurado: true,
      estado: ctx.estado,
      rascunhoVersao: rascunhoRestaurado ? rascunhoRestaurado.versao : null,
      expirado: ctx.estado === ESTADOS.EXPIRADO,
    };
  }
}

module.exports = {
  OrquestradorJaade,
};
