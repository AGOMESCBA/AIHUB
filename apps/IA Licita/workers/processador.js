'use strict';

// J2A Consultoria — Worker assíncrono do IA Licita (fila SQLite em WAL).

const path = require('path');
const config = require('../backend/config');
const { criarId } = require('../backend/contratos');
const { parseJsonSeguro } = require('../backend/repositorios/base');
const { avaliarPerfil } = require('../backend/lib/motor-lexico');
const { ConectorPncp, detectarRetificacao } = require('../backend/lib/pncp');
const { ConectorComprasGov } = require('../backend/lib/compras-gov');
const { ConectorSistemaS } = require('../backend/lib/sistema-s');
const { ConectorQueridoDiario } = require('../backend/lib/querido-diario');
const { ConectorTceRs } = require('../backend/lib/tce-rs');
const { ConectorDouInlabs } = require('../backend/lib/dou-inlabs');
const { baixarAnexoSeguro } = require('../backend/lib/seguranca-download');
const { extrairTextoPdf } = require('../backend/lib/leitor-pdf');
const { gerarPromptParecer, validarParecerJson, chamarLLMJson } = require('../backend/lib/ia-julgador');
const { diagnosticarErroColeta, limparMensagemErro, ehErroTransitorio } = require('../backend/lib/diagnostico-erro');
const { calcularProximaExecucao } = require('../backend/lib/agendador');

class ProcessadorLicita {
  constructor({ db, emitirEvento = () => {}, emitirGlobal = () => {}, esperaNovaTentativaMs = 15000 }) {
    this.db = db;
    // Coleta agendada: espera antes da 2ª tentativa numa falha passageira de rede.
    this.esperaNovaTentativaMs = esperaNovaTentativaMs;
    this.emitirEvento = emitirEvento;
    this.emitirGlobal = emitirGlobal;
    this.conectorPncp = new ConectorPncp();
    this.conectorComprasGov = new ConectorComprasGov();
    this.conectorSistemaS = new ConectorSistemaS();
    this.conectorQueridoDiario = new ConectorQueridoDiario();
    this.conectorTceRs = new ConectorTceRs();
    this.conectorDouInlabs = new ConectorDouInlabs();
    this._timer = null;
    this._ativos = 0;
    this._maxConcorrencia = 4;
  }

  iniciar(intervaloMs = 15000) {
    if (this._timer || !this.db) return;
    try {
      this.db
        .prepare("UPDATE job_queue SET status = 'erro', erro_ultimo = 'Interrompido por reinício do serviço' WHERE status = 'processando'")
        .run();
    } catch (_) {}
    this._timer = setInterval(() => {
      this.verificarAgendamentosVencidos();
      this.drenarFila();
    }, intervaloMs);
  }

  parar() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  drenarFila() {
    if (!this.db) return;
    while (this._ativos < this._maxConcorrencia) {
      const temPendente = this.db
        .prepare("SELECT 1 FROM job_queue WHERE status = 'pendente' AND datetime(executar_apos) <= datetime('now') LIMIT 1")
        .get();
      if (!temPendente) break;
      this.processarProximoJob()
        .then((executou) => {
          if (executou) setImmediate(() => this.drenarFila());
        })
        .catch((err) => {
          console.error('[IA Licita][Worker] Falha no ciclo:', err.message);
        });
      // Garante saída caso processarProximoJob retorne síncrono antes de incrementar _ativos
      if (this._ativos >= this._maxConcorrencia) break;
    }
  }

  async processarProximoJob() {
    if (!this.db || this._ativos >= this._maxConcorrencia) return false;
    this._ativos += 1;

    try {
      const job = this.db.transaction(() => {
        const row = this.db
          .prepare(
            `SELECT * FROM job_queue
             WHERE status = 'pendente' AND datetime(executar_apos) <= datetime('now')
             ORDER BY criado_em ASC
             LIMIT 1`
          )
          .get();
        if (!row) return null;
        this.db
          .prepare("UPDATE job_queue SET status = 'processando', tentativas = tentativas + 1, atualizado_em = datetime('now') WHERE id = ?")
          .run(row.id);
        return row;
      })();

      if (!job) return false;
      const payload = parseJsonSeguro(job.payload_json, {});

      try {
        if (job.tipo === 'coleta') await this._executarColeta(payload);
        else if (job.tipo === 'executar_agendamento') await this._executarAgendamento(payload);
        else if (job.tipo === 'download_anexo') await this._executarDownloadAnexo(payload);
        else if (job.tipo === 'analise_ia') await this._executarAnaliseIa(payload);

        this.db
          .prepare("UPDATE job_queue SET status = 'concluido', atualizado_em = datetime('now') WHERE id = ?")
          .run(job.id);
      } catch (err) {
        const novoStatus = job.tentativas + 1 >= 3 ? 'erro' : 'pendente';
        this.db
          .prepare(
            `UPDATE job_queue
             SET status = ?, erro_ultimo = ?, executar_apos = datetime('now', '+2 minutes'), atualizado_em = datetime('now')
             WHERE id = ?`
          )
          .run(novoStatus, err.message, job.id);
      }
      return true;
    } finally {
      this._ativos = Math.max(0, this._ativos - 1);
    }
  }

  async _executarColeta(payload) {
    const fonte = this.db.prepare('SELECT * FROM sources WHERE id = ?').get(payload.source_id);
    if (!fonte || (!fonte.ativo && !payload.ignorarInativo)) return { lidos: 0, novos: 0, retificados: 0 };

    const fonteConfig = parseJsonSeguro(fonte.config_json, {});
    const checkpoint = parseJsonSeguro(fonte.checkpoint_json, {});

    const logId = criarId('log');
    const inicioExecMs = Date.now();
    this.db
      .prepare("INSERT INTO source_execution_logs (id, source_id, status) VALUES (?, ?, 'executando')")
      .run(logId, fonte.id);

    this.emitirGlobal('conector:status', {
      source_id: fonte.id,
      nome: fonte.nome,
      fase: 'iniciando',
      inicio_em_ms: inicioExecMs,
      mensagem: `Conectando em ${fonte.nome}...`,
    });

    const hoje = new Date();
    const ontem = new Date(hoje.getTime() - 24 * 60 * 60 * 1000);
    let itens = [];
    try {
      if (fonte.codigo === 'pncp') {
        const res = await this.conectorPncp.coletarIncremental({
          dataInicial: checkpoint.ultima_data ? new Date(checkpoint.ultima_data) : ontem,
          dataFinal: hoje,
          tamanhoPagina: fonteConfig.tamanho_pagina || 50,
          maxPaginas: fonteConfig.max_paginas_por_ciclo || 5,
        });
        itens = res.itens;
      } else if (fonte.codigo === 'compras_gov') {
        const res = await this.conectorComprasGov.coletarIncremental({
          dataInicial: checkpoint.ultima_data ? new Date(checkpoint.ultima_data) : ontem,
          dataFinal: hoje,
          tamanhoPagina: fonteConfig.tamanho_pagina || 50,
          maxPaginas: fonteConfig.max_paginas_por_ciclo || 2,
        });
        itens = res.itens;
      } else if (fonte.codigo === 'querido_diario') {
        const res = await this.conectorQueridoDiario.coletar({
          baseUrl: fonteConfig.base_url || 'https://queridodiario.ok.org.br/api',
        });
        itens = res.itens;
      } else if (fonte.codigo === 'tce_rs') {
        const res = await this.conectorTceRs.coletar({
          baseUrl: fonteConfig.base_url || '',
        });
        itens = res.itens;
      } else if (fonte.codigo === 'dou_inlabs') {
        const res = await this.conectorDouInlabs.coletar({
          baseUrl: fonteConfig.base_url || 'https://inlabs.in.gov.br',
          usuario: fonteConfig.usuario || process.env.INLABS_EMAIL || '',
          senha: fonteConfig.senha || process.env.INLABS_SENHA || '',
        });
        itens = res.itens;
      } else if (
        fonte.tipo === 'scraper'
        || String(fonte.codigo).startsWith('sistema_s')
        || fonte.codigo === 'sebrae_scf'
        || fonte.codigo === 'sest_senat_nacional'
      ) {
        const res = await this.conectorSistemaS.coletarPortal({
          url: fonteConfig.base_url || fonteConfig.url,
          entidade: fonte.nome,
        });
        itens = res.itens;
      } else {
        const erroSemConector = new Error(`Conector não implementado para a fonte "${fonte.codigo}".`);
        erroSemConector.code = 'CONECTOR_NAO_IMPLEMENTADO';
        throw erroSemConector;
      }
    } catch (err) {
      const diag = diagnosticarErroColeta(err, {
        fonte,
        url: fonteConfig.base_url || fonteConfig.url || null,
      });
      this.db
        .prepare("UPDATE sources SET ultimo_status = 'erro', ultima_execucao_em = datetime('now') WHERE id = ?")
        .run(fonte.id);
      this.db
        .prepare("UPDATE source_execution_logs SET fim_em = datetime('now'), status = 'erro', erro_resumo = ? WHERE id = ?")
        .run(`${diag.resumoUsuario} [Técnico: ${diag.detalheTecnico}]`, logId);
      this.emitirGlobal('conector:status', {
        source_id: fonte.id,
        nome: fonte.nome,
        fase: 'erro',
        categoria: diag.categoria,
        duracao_ms: Date.now() - inicioExecMs,
        mensagem: `Erro em ${fonte.nome}: ${diag.resumoUsuario}`,
        sugestao: diag.sugestao,
        detalhe_tecnico: diag.detalheTecnico,
      });
      throw err;
    }

    this.emitirGlobal('conector:status', {
      source_id: fonte.id,
      nome: fonte.nome,
      fase: 'processando',
      lidos: itens.length,
      mensagem: `${itens.length} edital(is) lido(s) de ${fonte.nome}. Aplicando perfis...`,
    });

    const perfis = this.db.prepare('SELECT * FROM capture_profiles WHERE ativo = 1').all().map((p) => ({
      ...p,
      ativo: Boolean(p.ativo),
      abrangencia_nacional: Boolean(p.abrangencia_nacional),
      aceitar_valor_sigiloso: Boolean(p.aceitar_valor_sigiloso),
      ufs: parseJsonSeguro(p.ufs_json, []),
      municipios_ibge: parseJsonSeguro(p.municipios_ibge_json, []),
      modalidades: parseJsonSeguro(p.modalidades_json, []),
      regras_lexicas: parseJsonSeguro(p.regras_lexicas_json, {}),
      criterio_ia: parseJsonSeguro(p.criterio_ia_json, {}),
    }));

    let novos = 0;
    let retificados = 0;

    for (const item of itens) {
      const existente = this.db
        .prepare('SELECT id, data_abertura, valor_estimado, objeto_normalizado FROM tenders WHERE canonical_hash = ?')
        .get(item.canonical_hash);

      let tenderId;
      let ehNovo = false;
      let ehRetificado = false;

      if (!existente) {
        tenderId = criarId('edt');
        ehNovo = true;
        novos += 1;
        this.db
          .prepare(
            `INSERT INTO tenders (
              id, source_id, canonical_hash, cnpj_orgao, razao_social_orgao, esfera, poder,
              uf, municipio_ibge, municipio_nome, numero_processo, ano, modalidade,
              objeto, objeto_normalizado, valor_estimado, valor_sigiloso,
              data_publicacao, data_abertura, url_oficial, raw_payload_json
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            tenderId, fonte.id, item.canonical_hash, item.cnpj_orgao, item.razao_social_orgao,
            item.esfera, item.poder, item.uf, item.municipio_ibge, item.municipio_nome,
            item.numero_processo, item.ano, item.modalidade, item.objeto, item.objeto_normalizado,
            item.valor_estimado, item.valor_sigiloso ? 1 : 0, item.data_publicacao, item.data_abertura,
            item.url_oficial, JSON.stringify(item.raw_payload)
          );
        if (Array.isArray(item.anexos)) {
          for (const anx of item.anexos) {
            this.db
              .prepare("INSERT INTO tender_attachments (id, tender_id, nome_arquivo, tipo_documento, url_origem) VALUES (?, ?, ?, ?, ?)")
              .run(criarId('anx'), tenderId, anx.nome_arquivo, anx.tipo_documento || 'outro', anx.url_origem);
          }
        }
      } else {
        tenderId = existente.id;
        const ret = detectarRetificacao(existente, item);
        if (ret.retificado) {
          ehRetificado = true;
          retificados += 1;
          this.db
            .prepare(
              `UPDATE tenders
               SET data_abertura = ?, valor_estimado = ?, objeto = ?, objeto_normalizado = ?,
                   is_retificado = 1, versao_edital = versao_edital + 1, atualizado_em = datetime('now')
               WHERE id = ?`
            )
            .run(item.data_abertura, item.valor_estimado, item.objeto, item.objeto_normalizado, tenderId);
        }
      }

      if (ehNovo || ehRetificado) {
        const aberturaMs = item.data_abertura ? new Date(item.data_abertura).getTime() : NaN;
        const jaVencido = Number.isFinite(aberturaMs) && aberturaMs < Date.now();
        for (const perfil of perfis) {
          const av = avaliarPerfil(item, perfil);
          const status = !av.aprovado ? 'descartado_regras' : (jaVencido ? 'vencido' : 'pendente_ia');
          const motivoDescarte = !av.aprovado
            ? av.motivo_descarte
            : (jaVencido ? 'edital_encerrado_na_captura' : null);
          const matchId = criarId('mtc');
          const resInsert = this.db
            .prepare(
              `INSERT OR IGNORE INTO profile_matches
               (id, empresa_id, tender_id, profile_id, lexical_score, matched_terms_json, status, motivo_descarte)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(matchId, perfil.empresa_id, tenderId, perfil.id, av.lexical_score, JSON.stringify(av.matched_terms), status, motivoDescarte);

          if (resInsert.changes > 0 && av.aprovado && !jaVencido) {
            this.emitirEvento(perfil.empresa_id, ehRetificado ? 'edital:retificado' : 'edital:novo', {
              match_id: matchId,
              tender_id: tenderId,
              objeto: item.objeto,
              uf: item.uf,
            });
            this.db
              .prepare("INSERT INTO job_queue (id, tipo, payload_json) VALUES (?, 'analise_ia', ?)")
              .run(criarId('job'), JSON.stringify({ match_id: matchId, tender_id: tenderId, profile_id: perfil.id, empresa_id: perfil.empresa_id }));
          }
        }
      }
    }

    this.db
      .prepare("UPDATE sources SET ultimo_status = 'ok', ultima_execucao_em = datetime('now'), checkpoint_json = ? WHERE id = ?")
      .run(JSON.stringify({ ultima_data: hoje.toISOString() }), fonte.id);

    this.db
      .prepare("UPDATE source_execution_logs SET fim_em = datetime('now'), status = 'ok', lidos = ?, novos = ?, retificados = ? WHERE id = ?")
      .run(itens.length, novos, retificados, logId);

    this.emitirGlobal('conector:status', {
      source_id: fonte.id,
      nome: fonte.nome,
      fase: 'concluido',
      lidos: itens.length,
      novos,
      retificados,
      duracao_ms: Date.now() - inicioExecMs,
      mensagem: `Coleta concluída em ${fonte.nome}: ${itens.length} lido(s), ${novos} novo(s), ${retificados} retificado(s).`,
    });
    return { lidos: itens.length, novos, retificados };
  }

  verificarAgendamentosVencidos() {
    if (!this.db) return 0;
    const vencidos = this.db
      .prepare(
        `SELECT * FROM capture_schedules
         WHERE ativo = 1 AND proxima_execucao_em IS NOT NULL AND proxima_execucao_em <= datetime('now')`
      )
      .all();
    let enfileirados = 0;
    for (const sch of vencidos) {
      const proxima = calcularProximaExecucao({
        modo_frequencia: sch.modo_frequencia,
        horarios: parseJsonSeguro(sch.horarios_json, ['08:00']),
        intervalo_horas: sch.intervalo_horas,
        dias_semana: parseJsonSeguro(sch.dias_semana_json, [1, 2, 3, 4, 5]),
      });
      this.db
        .prepare("UPDATE capture_schedules SET proxima_execucao_em = ?, atualizado_em = datetime('now') WHERE id = ?")
        .run(proxima, sch.id);
      this.db
        .prepare("INSERT INTO job_queue (id, tipo, payload_json) VALUES (?, 'executar_agendamento', ?)")
        .run(criarId('job'), JSON.stringify({ schedule_id: sch.id, empresa_id: sch.empresa_id }));
      enfileirados += 1;
    }
    return enfileirados;
  }

  async _executarAgendamento(payload) {
    const sch = this.db.prepare('SELECT * FROM capture_schedules WHERE id = ?').get(payload.schedule_id);
    if (!sch) return;

    const fontesIds = parseJsonSeguro(sch.fontes_ids_json, []);
    let fontes = [];
    if (sch.escopo_fontes === 'selecionadas' && fontesIds.length > 0) {
      const placeholders = fontesIds.map(() => '?').join(',');
      fontes = this.db.prepare(`SELECT * FROM sources WHERE id IN (${placeholders})`).all(...fontesIds);
    } else {
      fontes = this.db.prepare('SELECT * FROM sources WHERE ativo = 1').all();
    }

    const runId = criarId('run');
    this.db
      .prepare(
        `INSERT INTO schedule_runs (id, schedule_id, empresa_id, status, total_fontes)
         VALUES (?, ?, ?, 'executando', ?)`
      )
      .run(runId, sch.id, sch.empresa_id, fontes.length);

    let fontesOk = 0;
    let fontesErro = 0;
    let totalLidos = 0;
    let totalNovos = 0;
    const detalhes = [];

    for (const f of fontes) {
      let tentativas = 0;
      // Falha passageira (tempo esgotado, conexão recusada/interrompida, HTTP 5xx): 1 nova tentativa
      // depois de alguns segundos. Erros permanentes (domínio inexistente, 4xx, CAPTCHA) não repetem.
      // A coleta manual já repete pela fila (até 3 tentativas), por isso só o agendamento faz isso aqui.
      for (;;) {
        tentativas += 1;
        try {
          const res = await this._executarColeta({ source_id: f.id, ignorarInativo: true });
          fontesOk += 1;
          totalLidos += Number(res?.lidos || 0);
          totalNovos += Number(res?.novos || 0);
          detalhes.push({
            source_id: f.id,
            nome: f.nome,
            status: 'ok',
            lidos: Number(res?.lidos || 0),
            novos: Number(res?.novos || 0),
            tentativas,
          });
          break;
        } catch (err) {
          if (tentativas < 2 && ehErroTransitorio(err)) {
            await new Promise((r) => setTimeout(r, this.esperaNovaTentativaMs));
            continue;
          }
          fontesErro += 1;
          const diag = diagnosticarErroColeta(err, { fonte: f });
          detalhes.push({
            source_id: f.id,
            nome: f.nome,
            status: 'erro',
            erro: `${diag.resumoUsuario} (${limparMensagemErro(err.message)})`,
            tentativas,
          });
          break;
        }
      }
    }

    const statusFinal = fontes.length === 0
      ? 'ok'
      : (fontesErro === 0 ? 'ok' : (fontesOk > 0 ? 'parcial' : 'erro'));

    this.db
      .prepare(
        `UPDATE schedule_runs
         SET fim_em = datetime('now'), status = ?, fontes_ok = ?, fontes_erro = ?,
             total_lidos = ?, total_novos = ?, detalhes_json = ?
         WHERE id = ?`
      )
      .run(statusFinal, fontesOk, fontesErro, totalLidos, totalNovos, JSON.stringify(detalhes), runId);

    this.db
      .prepare("UPDATE capture_schedules SET ultima_execucao_em = datetime('now'), atualizado_em = datetime('now') WHERE id = ?")
      .run(sch.id);

    // Agendamento pertence a uma empresa: o aviso vai só para ela (antes ia para todas).
    this.emitirEvento(sch.empresa_id, 'agendamento:status', {
      schedule_id: sch.id,
      run_id: runId,
      status: statusFinal,
      total_lidos: totalLidos,
      total_novos: totalNovos,
    });
  }

  async _executarDownloadAnexo(payload) {
    const { attachment_id, url_origem, nome_arquivo, tender_id } = payload;
    const destinoDir = path.join(config.DIR_ANEXOS, tender_id);
    const res = await baixarAnexoSeguro({ url: url_origem, destinoDir, nomeArquivo: nome_arquivo });

    let textoExtraido = '';
    let totalPaginas = 0;
    let precisaOcr = false;

    if (res.content_type === 'application/pdf' || String(nome_arquivo).toLowerCase().endsWith('.pdf')) {
      const pdf = await extrairTextoPdf(res.buffer);
      textoExtraido = pdf.texto;
      totalPaginas = pdf.total_paginas;
      precisaOcr = pdf.precisa_ocr;
    }

    this.db
      .prepare(
        `UPDATE tender_attachments
         SET storage_path = ?, sha256 = ?, tamanho_bytes = ?, texto_extraido = ?,
             total_paginas = ?, ocr_aplicado = ?, status_download = 'baixado', atualizado_em = datetime('now')
         WHERE id = ?`
      )
      .run(res.storage_path, res.sha256, res.tamanho_bytes, textoExtraido, totalPaginas, precisaOcr ? 1 : 0, attachment_id);
  }

  async _executarAnaliseIa(payload) {
    const { match_id, tender_id, profile_id, empresa_id } = payload;
    const perfilRow = this.db.prepare('SELECT * FROM capture_profiles WHERE id = ? AND empresa_id = ?').get(profile_id, empresa_id);
    const edital = this.db.prepare('SELECT * FROM tenders WHERE id = ?').get(tender_id);
    if (!perfilRow || !edital) return;

    const perfil = {
      ...perfilRow,
      criterio_ia: parseJsonSeguro(perfilRow.criterio_ia_json, {}),
    };

    const anexos = this.db
      .prepare('SELECT nome_arquivo, texto_extraido FROM tender_attachments WHERE tender_id = ? AND texto_extraido IS NOT NULL')
      .all(tender_id);

    const textoBase = anexos.length > 0
      ? anexos.map((a) => `### ARQUIVO: ${a.nome_arquivo}\n${a.texto_extraido}`).join('\n\n')
      : `Objeto: ${edital.objeto}\nÓrgão: ${edital.razao_social_orgao}\nUF: ${edital.uf || '-'}`;

    const prompt = gerarPromptParecer(perfil, textoBase);
    const bruto = await chamarLLMJson(prompt);
    const parecer = validarParecerJson(bruto);
    const notaCorte = Number(perfil.criterio_ia?.nota_corte_ia ?? 60);
    const status = parecer.score_aderencia >= notaCorte ? 'qualificado' : 'descartado_regras';

    this.db
      .prepare("UPDATE profile_matches SET ai_score = ?, ai_analysis_json = ?, status = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
      .run(parecer.score_aderencia, JSON.stringify(parecer), status, match_id, empresa_id);

    this.emitirEvento(empresa_id, 'ia:concluida', {
      match_id,
      ai_score: parecer.score_aderencia,
      status,
    });
  }
}

module.exports = { ProcessadorLicita };
