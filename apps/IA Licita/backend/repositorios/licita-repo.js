'use strict';

// J2A Consultoria — Repositório principal SQLite (better-sqlite3) do IA Licita.

const { criarId } = require('../contratos');
const { erro } = require('../erros');
const { escopo, exigirDb, parseJsonSeguro } = require('./base');

function hidratarFonte(row) {
  if (!row) return null;
  return {
    ...row,
    ativo: Boolean(row.ativo),
    config: parseJsonSeguro(row.config_json, {}),
    checkpoint: parseJsonSeguro(row.checkpoint_json, {}),
  };
}

function hidratarPerfil(row) {
  if (!row) return null;
  return {
    ...row,
    ativo: Boolean(row.ativo),
    abrangencia_nacional: Boolean(row.abrangencia_nacional),
    aceitar_valor_sigiloso: Boolean(row.aceitar_valor_sigiloso),
    ufs: parseJsonSeguro(row.ufs_json, []),
    municipios_ibge: parseJsonSeguro(row.municipios_ibge_json, []),
    modalidades: parseJsonSeguro(row.modalidades_json, []),
    regras_lexicas: parseJsonSeguro(row.regras_lexicas_json, {}),
    criterio_ia: parseJsonSeguro(row.criterio_ia_json, {}),
    notificacoes: parseJsonSeguro(row.notificacoes_json, {}),
  };
}

function hidratarMatch(row) {
  if (!row) return null;
  return {
    ...row,
    valor_sigiloso: Boolean(row.valor_sigiloso),
    is_retificado: Boolean(row.is_retificado),
    matched_terms: parseJsonSeguro(row.matched_terms_json, []),
    ai_analysis: parseJsonSeguro(row.ai_analysis_json, null),
  };
}

class LicitaRepositorio {
  constructor(db) {
    this.db = db;
  }

  conn() {
    return exigirDb(this.db);
  }

  // --- Fontes ---
  listarFontes() {
    const rows = this.conn()
      // falhas_seguidas: tentativas com erro desde o último sucesso (só leitura; a tela marca "Instável").
      .prepare(`SELECT s.id, s.codigo, s.nome, s.tipo, s.ativo, s.segmento, s.entidade, s.regiao, s.uf, s.descricao_didatica,
                       s.config_json, s.checkpoint_json, s.ultimo_status, s.ultima_execucao_em,
                       (SELECT COUNT(*) FROM source_execution_logs l
                         WHERE l.source_id = s.id AND l.status = 'erro'
                           AND l.inicio_em > COALESCE((SELECT MAX(o.inicio_em) FROM source_execution_logs o
                                                        WHERE o.source_id = s.id AND o.status = 'ok'), '')) AS falhas_seguidas
                  FROM sources s
                 ORDER BY s.segmento ASC, s.regiao ASC, s.entidade ASC, s.uf ASC, s.nome ASC`)
      .all();
    return rows.map((r) => {
      const f = hidratarFonte(r);
      if (f.config && f.config.api_key) {
        f.config = { ...f.config, api_key: '***', api_key_configurada: true };
      }
      if (f.config && f.config.senha) {
        f.config = { ...f.config, senha: '***', senha_configurada: true };
      }
      return f;
    });
  }

  criarFonte({ codigo, nome, tipo = 'api', segmento = 'Geral', entidade = 'Geral', regiao = 'Nacional', uf = 'BR', descricao_didatica = null, config = {} }) {
    const id = criarId('fnt');
    try {
      this.conn()
        .prepare(
          `INSERT INTO sources (id, codigo, nome, tipo, ativo, segmento, entidade, regiao, uf, descricao_didatica, config_json, checkpoint_json, ultimo_status)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, '{}', 'pausado')`
        )
        .run(id, codigo, nome, tipo, segmento, entidade, regiao, String(uf || 'BR').toUpperCase(), descricao_didatica || null, JSON.stringify(config || {}));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw erro('conflito', 'Já existe uma fonte cadastrada com este código.');
      }
      throw err;
    }
    return this.obterFontePorId(id);
  }

  obterFontePorId(id) {
    const row = this.conn().prepare('SELECT * FROM sources WHERE id = ?').get(id);
    if (!row) throw erro('nao_encontrado', 'Fonte não encontrada.');
    return hidratarFonte(row);
  }

  atualizarFonte(id, { ativo, config }) {
    const atual = this.obterFontePorId(id);
    const novoAtivo = typeof ativo === 'boolean' ? (ativo ? 1 : 0) : (atual.ativo ? 1 : 0);
    const novoConfig = config ? JSON.stringify(config) : atual.config_json;
    const novoStatus = typeof ativo === 'boolean' && !ativo ? 'pausado' : atual.ultimo_status;

    this.conn()
      .prepare("UPDATE sources SET ativo = ?, config_json = ?, ultimo_status = ?, atualizado_em = datetime('now') WHERE id = ?")
      .run(novoAtivo, novoConfig, novoStatus, id);

    return this.obterFontePorId(id);
  }

  atualizarFonteCompleta(id, { nome, tipo, segmento, entidade, regiao, uf, descricao_didatica, config }) {
    const atual = this.obterFontePorId(id);
    const novoConfig = config ? { ...atual.config, ...config } : atual.config;
    if (config && !config.api_key && atual.config?.api_key) {
      novoConfig.api_key = atual.config.api_key;
    }
    if (config && (!config.senha || config.senha === '***') && atual.config?.senha) {
      novoConfig.senha = atual.config.senha;
      novoConfig.senha_configurada = true;
    }
    this.conn()
      .prepare("UPDATE sources SET nome = ?, tipo = ?, segmento = ?, entidade = ?, regiao = ?, uf = ?, descricao_didatica = ?, config_json = ?, atualizado_em = datetime('now') WHERE id = ?")
      .run(
        nome ?? atual.nome,
        tipo ?? atual.tipo,
        segmento ?? atual.segmento,
        entidade ?? atual.entidade,
        regiao ?? atual.regiao,
        uf ? String(uf).toUpperCase() : atual.uf,
        descricao_didatica !== undefined ? descricao_didatica : atual.descricao_didatica,
        JSON.stringify(novoConfig),
        id
      );
    return this.obterFontePorId(id);
  }

  excluirFonte(id) {
    this.obterFontePorId(id);
    this.conn().prepare('DELETE FROM sources WHERE id = ?').run(id);
    return { ok: true };
  }

  listarLogsExecucao(ctx, { sourceId = null, status = null, de = null, ate = null, limit = 200 } = {}) {
    const emp = escopo(ctx);
    const db = this.conn();
    const conds = [];
    const params = [];
    // Período em UTC no mesmo formato gravado pelo SQLite (AAAA-MM-DD HH:MM:SS); formato inválido é ignorado.
    const dataValida = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(v) ? v : null);
    const deUtc = dataValida(de);
    const ateUtc = dataValida(ate);
    if (sourceId) {
      conds.push('l.source_id = ?');
      params.push(sourceId);
    }
    if (status) {
      conds.push('l.status = ?');
      params.push(status);
    }
    if (deUtc) {
      conds.push('l.inicio_em >= ?');
      params.push(deUtc);
    }
    if (ateUtc) {
      conds.push('l.inicio_em < ?');
      params.push(ateUtc);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const limite = Math.max(1, Math.min(500, Number(limit) || 200));

    const itens = db
      .prepare(
        `SELECT l.id, l.source_id, s.codigo AS fonte_codigo, s.nome AS fonte_nome,
                s.tipo AS fonte_tipo, s.segmento AS fonte_segmento,
                l.inicio_em, l.fim_em, l.status, l.lidos, l.novos, l.retificados, l.erro_resumo,
                (
                  SELECT COUNT(DISTINCT t.id)
                  FROM tenders t
                  WHERE t.source_id = l.source_id
                    AND t.criado_em >= l.inicio_em
                    AND t.criado_em <= COALESCE(l.fim_em, datetime('now'))
                ) AS editais_gravados,
                (
                  SELECT COUNT(DISTINCT m.tender_id)
                  FROM tenders t
                  JOIN profile_matches m ON m.tender_id = t.id AND m.empresa_id = ?
                  WHERE t.source_id = l.source_id
                    AND t.criado_em >= l.inicio_em
                    AND t.criado_em <= COALESCE(l.fim_em, datetime('now'))
                    AND m.status != 'descartado_regras'
                ) AS classif_aprovados,
                (
                  SELECT COUNT(DISTINCT m.tender_id)
                  FROM tenders t
                  JOIN profile_matches m ON m.tender_id = t.id AND m.empresa_id = ?
                  WHERE t.source_id = l.source_id
                    AND t.criado_em >= l.inicio_em
                    AND t.criado_em <= COALESCE(l.fim_em, datetime('now'))
                    AND m.status = 'descartado_regras'
                ) AS classif_descartados
         FROM source_execution_logs l
         JOIN sources s ON s.id = l.source_id
         ${where}
         ORDER BY l.inicio_em DESC, l.rowid DESC
         LIMIT ?`
      )
      .all(emp, emp, ...params, limite);

    const resumoRow = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN l.status = 'ok' THEN 1 ELSE 0 END) AS ok,
           SUM(CASE WHEN l.status = 'erro' THEN 1 ELSE 0 END) AS erro,
           SUM(CASE WHEN l.status = 'executando' THEN 1 ELSE 0 END) AS executando,
           COALESCE(SUM(l.lidos), 0) AS total_lidos,
           COALESCE(SUM(l.novos), 0) AS total_novos
         FROM source_execution_logs l
         ${where}`
      )
      .get(...params);

    const total = Number(resumoRow?.total || 0);
    const ok = Number(resumoRow?.ok || 0);
    const erro = Number(resumoRow?.erro || 0);
    const finalizadas = ok + erro;
    const taxa_sucesso = finalizadas > 0 ? Math.round((ok / finalizadas) * 100) : 0;

    return {
      itens,
      resumo: {
        total,
        ok,
        erro,
        executando: Number(resumoRow?.executando || 0),
        taxa_sucesso,
        total_lidos: Number(resumoRow?.total_lidos || 0),
        total_novos: Number(resumoRow?.total_novos || 0),
      },
    };
  }

  listarEditaisDoLog(ctx, logId, { limit = 500 } = {}) {
    const emp = escopo(ctx);
    const db = this.conn();
    const log = db
      .prepare(
        `SELECT l.*, s.nome AS fonte_nome, s.codigo AS fonte_codigo
         FROM source_execution_logs l
         JOIN sources s ON s.id = l.source_id
         WHERE l.id = ?`
      )
      .get(logId);
    if (!log) throw erro('nao_encontrado', 'Registro de execução não encontrado.');

    const limite = Math.max(1, Math.min(1000, Number(limit) || 500));
    const linhas = db
      .prepare(
        `SELECT t.id AS tender_id, t.uf, t.municipio_nome, t.razao_social_orgao,
                t.numero_processo, t.ano, t.modalidade, t.objeto, t.valor_estimado,
                t.valor_sigiloso, t.data_publicacao, t.data_abertura, t.url_oficial,
                t.criado_em,
                m.id AS match_id, m.status AS match_status, m.lexical_score AS score_lexico,
                m.motivo_descarte, p.nome AS perfil_nome
         FROM tenders t
         LEFT JOIN profile_matches m ON m.tender_id = t.id AND m.empresa_id = ?
         LEFT JOIN capture_profiles p ON p.id = m.profile_id
         WHERE t.source_id = ?
           AND t.criado_em >= ?
           AND t.criado_em <= COALESCE(?, datetime('now'))
         ORDER BY
           CASE WHEN m.status IS NOT NULL AND m.status != 'descartado_regras' THEN 0 ELSE 1 END,
           COALESCE(m.lexical_score, 0) DESC,
           t.criado_em DESC
         LIMIT ?`
      )
      .all(emp, log.source_id, log.inicio_em, log.fim_em, limite);

    return { log, itens: linhas };
  }

  limparImportacoes(ctx, opcoes = {}) {
    const emp = escopo(ctx);
    const db = this.conn();
    const modo = opcoes.modo === 'tudo' ? 'tudo' : 'periodo';
    const deUtc = opcoes.de_utc ? String(opcoes.de_utc).replace('T', ' ').slice(0, 19) : '';
    const ateUtc = opcoes.ate_utc ? String(opcoes.ate_utc).replace('T', ' ').slice(0, 19) : '';
    const incluirDescartados = opcoes.incluir_descartados !== false;
    const incluirVencidos = Boolean(opcoes.incluir_vencidos);
    const preservarImportantes = opcoes.preservar_importantes !== false;
    const incluirLogs = Boolean(opcoes.incluir_logs);
    const simular = Boolean(opcoes.simular);

    if (modo === 'periodo' && !ateUtc) {
      throw erro('requisicao_invalida', 'Informe a data final (Até) para limpeza por período.');
    }
    if (modo === 'periodo' && deUtc && deUtc >= ateUtc) {
      throw erro('requisicao_invalida', 'A data inicial não pode ser maior que a data final.');
    }

    const condsMatch = ['m.empresa_id = ?'];
    const paramsMatch = [emp];

    if (modo === 'periodo') {
      if (deUtc) {
        condsMatch.push('m.criado_em >= ?');
        paramsMatch.push(deUtc);
      }
      condsMatch.push('m.criado_em < ?');
      paramsMatch.push(ateUtc);
    }

    if (preservarImportantes) {
      condsMatch.push("m.status NOT IN ('favorito', 'aprovado_kanban', 'qualificado')");
    }

    const filtrosTipo = [];
    if (incluirDescartados) {
      filtrosTipo.push("m.status IN ('descartado_regras', 'descartado_usuario')");
    }
    if (incluirVencidos) {
      filtrosTipo.push("(t.data_abertura IS NOT NULL AND t.data_abertura < datetime('now'))");
    }
    if (filtrosTipo.length > 0) {
      condsMatch.push(`(${filtrosTipo.join(' OR ')})`);
    } else if (modo === 'periodo' || !preservarImportantes) {
      // Usuário desmarcou filtros específicos mas pediu limpeza geral do período/tudo
    } else {
      throw erro('requisicao_invalida', 'Selecione ao menos um tipo de registro para limpar.');
    }

    const matchRows = db
      .prepare(
        `SELECT m.id, m.tender_id
         FROM profile_matches m
         JOIN tenders t ON t.id = m.tender_id
         WHERE ${condsMatch.join(' AND ')}`
      )
      .all(...paramsMatch);

    const condsLog = [];
    const paramsLog = [];
    if (incluirLogs) {
      if (modo === 'periodo') {
        if (deUtc) {
          condsLog.push('inicio_em >= ?');
          paramsLog.push(deUtc);
        }
        condsLog.push('inicio_em < ?');
        paramsLog.push(ateUtc);
      }
    }
    const whereLog = condsLog.length ? `WHERE ${condsLog.join(' AND ')}` : '';
    const logsCount = incluirLogs
      ? Number(db.prepare(`SELECT COUNT(*) AS n FROM source_execution_logs ${whereLog}`).get(...paramsLog)?.n || 0)
      : 0;

    if (simular) {
      return {
        simular: true,
        matches_removidos: matchRows.length,
        logs_removidos: logsCount,
      };
    }

    const fs = require('fs');
    let arquivosRemovidos = 0;
    let editaisRemovidos = 0;

    const executarTx = db.transaction(() => {
      if (matchRows.length > 0) {
        const delMatch = db.prepare('DELETE FROM profile_matches WHERE id = ? AND empresa_id = ?');
        const tenderIds = new Set();
        for (const r of matchRows) {
          delMatch.run(r.id, emp);
          tenderIds.add(r.tender_id);
        }

        const chkOrfao = db.prepare('SELECT 1 FROM profile_matches WHERE tender_id = ? LIMIT 1');
        const getAnexos = db.prepare('SELECT storage_path FROM tender_attachments WHERE tender_id = ? AND storage_path IS NOT NULL');
        const delTender = db.prepare('DELETE FROM tenders WHERE id = ?');

        for (const tid of tenderIds) {
          if (chkOrfao.get(tid)) continue;
          const anexos = getAnexos.all(tid);
          for (const a of anexos) {
            try {
              if (a.storage_path && fs.existsSync(a.storage_path)) {
                fs.unlinkSync(a.storage_path);
                arquivosRemovidos += 1;
              }
            } catch (_) {}
          }
          delTender.run(tid);
          editaisRemovidos += 1;
        }
      }

      if (incluirLogs) {
        db.prepare(`DELETE FROM source_execution_logs ${whereLog}`).run(...paramsLog);
      }
      if (matchRows.length > 0) {
        db.prepare("DELETE FROM job_queue WHERE tipo IN ('download_anexo', 'analise_ia') AND status IN ('pendente', 'erro')").run();
      }
      if (modo === 'tudo' && incluirLogs) {
        db.prepare('DELETE FROM notification_logs WHERE empresa_id = ?').run(emp);
        db.prepare('DELETE FROM schedule_runs WHERE empresa_id = ?').run(emp);
        db.prepare("UPDATE sources SET checkpoint_json = '{}', atualizado_em = datetime('now')").run();
      }
    });

    executarTx();

    return {
      ok: true,
      matches_removidos: matchRows.length,
      editais_removidos: editaisRemovidos,
      logs_removidos: logsCount,
      arquivos_removidos: arquivosRemovidos,
    };
  }

  // --- Perfis de Captação ---
  garantirPerfisPadrao(ctx) {
    const emp = escopo(ctx);
    const db = this.conn();
    const jaInit = db.prepare('SELECT 1 FROM licita_empresas_inicializadas WHERE empresa_id = ?').get(emp);
    if (jaInit) return false;

    const modelos = [
      {
        nome: 'TOTVS Protheus',
        descricao: 'Modelo inicial pré-cadastrado para consultoria, implantação e sustentação TOTVS Protheus / Fluig.',
        prioridade: 1,
        regras_lexicas: {
          obrigatorios: ['protheus|totvs|advpl|tlpp|fluig'],
          desejaveis: [
            { termo: 'sustentacao', peso: 8 },
            { termo: 'horas tecnicas', peso: 8 },
            { termo: 'fabrica de software', peso: 7 },
            { termo: 'consultoria', peso: 6 },
            { termo: 'manutencao', peso: 5 },
          ],
          exclusoes: ['aquisicao de computadores', 'impressora', 'erp hospitalar', 'erp escolar'],
          score_minimo_ia: 10,
        },
        criterio_ia: {
          escopo_tecnico: 'Consultoria, implantação, sustentação, suporte funcional/técnico, horas técnicas ADVPL/TLPP e integrações para ERP TOTVS Protheus e Fluig.',
          atestados: '',
          eliminatorias: 'Aquisição exclusiva de hardware ou ERP hospitalar/escolar genérico.',
          nota_corte_ia: 60,
        },
      },
      {
        nome: 'SoftExpert (SE Suite / BPMS / ECM)',
        descricao: 'Modelo inicial pré-cadastrado para SoftExpert Excellence Suite, BPMS, ECM/GED e ITSM.',
        prioridade: 2,
        regras_lexicas: {
          obrigatorios: ['softexpert|se suite|bpms|ecm|ged|itsm|gestao de processos'],
          desejaveis: [
            { termo: 'implantacao', peso: 8 },
            { termo: 'sustentacao', peso: 8 },
            { termo: 'workflow', peso: 7 },
            { termo: 'documentos', peso: 6 },
            { termo: 'qualidade', peso: 6 },
            { termo: 'horas tecnicas', peso: 7 },
          ],
          exclusoes: ['aquisicao de computadores', 'impressora', 'scanner'],
          score_minimo_ia: 10,
        },
        criterio_ia: {
          escopo_tecnico: 'Consultoria, implantação, parametrização, sustentação e horas técnicas para SoftExpert Excellence Suite (SE Suite), BPMS, ECM/GED, Gestão da Qualidade, Riscos e ITSM.',
          atestados: '',
          eliminatorias: 'Compra exclusiva de equipamentos, scanners ou impressoras.',
          nota_corte_ia: 60,
        },
      },
    ];

    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO licita_empresas_inicializadas (empresa_id) VALUES (?)').run(emp);
      const qtd = db.prepare('SELECT COUNT(*) AS n FROM capture_profiles WHERE empresa_id = ?').get(emp).n;
      if (qtd === 0) {
        for (const m of modelos) {
          this.criarPerfil(ctx, { ...m, ativo: true, abrangencia_nacional: true });
        }
      }
      const qtdSeg = db.prepare('SELECT COUNT(*) AS n FROM segments WHERE empresa_id = ?').get(emp).n;
      if (qtdSeg === 0) {
        const segsPadrao = [
          { nome: 'Sistema S', descricao: 'Entidades paraestatais (SESI, SENAI, SEBRAE, SESC, SENAC, SEST/SENAT, SENAR).' },
          { nome: 'Agro', descricao: 'Cooperativas, associações e entidades ligadas ao agronegócio e setor rural.' },
          { nome: 'Governo / Público', descricao: 'Órgãos públicos federais, estaduais, municipais e estatais (PNCP / Compras.gov).' },
        ];
        for (const s of segsPadrao) {
          this.criarSegmento(ctx, { ...s, ativo: true });
        }
      }
    })();

    return true;
  }

  // --- Segmentos ---
  listarSegmentos(ctx) {
    const emp = escopo(ctx);
    return this.conn()
      .prepare('SELECT * FROM segments WHERE empresa_id = ? ORDER BY nome ASC')
      .all(emp)
      .map((s) => ({ ...s, ativo: Boolean(s.ativo) }));
  }

  obterSegmento(ctx, id) {
    const emp = escopo(ctx);
    const row = this.conn().prepare('SELECT * FROM segments WHERE id = ? AND empresa_id = ?').get(id, emp);
    if (!row) throw erro('nao_encontrado', 'Segmento não encontrado.');
    return { ...row, ativo: Boolean(row.ativo) };
  }

  criarSegmento(ctx, { nome, descricao = null, ativo = true }) {
    const emp = escopo(ctx);
    const id = criarId('seg');
    try {
      this.conn()
        .prepare('INSERT INTO segments (id, empresa_id, nome, descricao, ativo) VALUES (?, ?, ?, ?, ?)')
        .run(id, emp, String(nome).trim(), descricao || null, ativo ? 1 : 0);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw erro('conflito', 'Já existe um segmento com este nome nesta empresa.');
      }
      throw err;
    }
    return this.obterSegmento(ctx, id);
  }

  atualizarSegmento(ctx, id, { nome, descricao, ativo }) {
    const emp = escopo(ctx);
    const atual = this.obterSegmento(ctx, id);
    try {
      this.conn()
        .prepare("UPDATE segments SET nome = ?, descricao = ?, ativo = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
        .run(
          nome !== undefined ? String(nome).trim() : atual.nome,
          descricao !== undefined ? descricao : atual.descricao,
          typeof ativo === 'boolean' ? (ativo ? 1 : 0) : (atual.ativo ? 1 : 0),
          id,
          emp
        );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw erro('conflito', 'Já existe outro segmento com este nome nesta empresa.');
      }
      throw err;
    }
    return this.obterSegmento(ctx, id);
  }

  excluirSegmento(ctx, id) {
    const emp = escopo(ctx);
    const res = this.conn().prepare('DELETE FROM segments WHERE id = ? AND empresa_id = ?').run(id, emp);
    if (res.changes === 0) throw erro('nao_encontrado', 'Segmento não encontrado.');
    return { ok: true };
  }

  listarPerfis(ctx) {
    const emp = escopo(ctx);
    const rows = this.conn()
      .prepare('SELECT * FROM capture_profiles WHERE empresa_id = ? ORDER BY prioridade ASC, criado_em DESC')
      .all(emp);
    return rows.map(hidratarPerfil);
  }

  obterPerfil(ctx, id) {
    const emp = escopo(ctx);
    const row = this.conn()
      .prepare('SELECT * FROM capture_profiles WHERE id = ? AND empresa_id = ?')
      .get(id, emp);
    if (!row) throw erro('nao_encontrado', 'Perfil de captação não encontrado.');
    return hidratarPerfil(row);
  }

  criarPerfil(ctx, dados) {
    const emp = escopo(ctx);
    const id = criarId('prf');
    this.conn()
      .prepare(
        `INSERT INTO capture_profiles (
          id, empresa_id, nome, descricao, ativo, prioridade, abrangencia_nacional,
          ufs_json, municipios_ibge_json, modalidades_json, valor_minimo, valor_maximo,
          aceitar_valor_sigiloso, prazo_minimo_horas, regras_lexicas_json, criterio_ia_json, notificacoes_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        emp,
        dados.nome,
        dados.descricao || null,
        dados.ativo !== false ? 1 : 0,
        Number(dados.prioridade || 1),
        dados.abrangencia_nacional !== false ? 1 : 0,
        JSON.stringify(dados.ufs || []),
        JSON.stringify(dados.municipios_ibge || []),
        JSON.stringify(dados.modalidades || []),
        dados.valor_minimo ?? null,
        dados.valor_maximo ?? null,
        dados.aceitar_valor_sigiloso !== false ? 1 : 0,
        Number(dados.prazo_minimo_horas || 0),
        JSON.stringify(dados.regras_lexicas || { obrigatorios: [], desejaveis: [], exclusoes: [], score_minimo_ia: 10 }),
        JSON.stringify(dados.criterio_ia || { escopo_tecnico: '', atestados: '', eliminatorias: '', nota_corte_ia: 60 }),
        JSON.stringify(dados.notificacoes || { canais: [], frequencia: 'tempo_real', horario_resumo: '08:00' })
      );
    return this.obterPerfil(ctx, id);
  }

  excluirPerfil(ctx, id) {
    const emp = escopo(ctx);
    const res = this.conn()
      .prepare('DELETE FROM capture_profiles WHERE id = ? AND empresa_id = ?')
      .run(id, emp);
    if (res.changes === 0) throw erro('nao_encontrado', 'Perfil de captação não encontrado.');
    return { ok: true };
  }

  atualizarPerfil(ctx, id, dados) {
    const emp = escopo(ctx);
    const atual = this.obterPerfil(ctx, id);
    if (dados.versao !== undefined && Number(dados.versao) !== Number(atual.versao)) {
      throw erro('conflito', 'Este perfil foi alterado por outro usuário. Recarregue antes de salvar.');
    }

    this.conn()
      .prepare(
        `UPDATE capture_profiles
         SET nome = ?, descricao = ?, ativo = ?, prioridade = ?, abrangencia_nacional = ?,
             ufs_json = ?, municipios_ibge_json = ?, modalidades_json = ?,
             valor_minimo = ?, valor_maximo = ?, aceitar_valor_sigiloso = ?,
             prazo_minimo_horas = ?, regras_lexicas_json = ?, criterio_ia_json = ?,
             notificacoes_json = ?, versao = versao + 1, atualizado_em = datetime('now')
         WHERE id = ? AND empresa_id = ?`
      )
      .run(
        dados.nome ?? atual.nome,
        dados.descricao !== undefined ? dados.descricao : atual.descricao,
        typeof dados.ativo === 'boolean' ? (dados.ativo ? 1 : 0) : (atual.ativo ? 1 : 0),
        dados.prioridade ?? atual.prioridade,
        typeof dados.abrangencia_nacional === 'boolean' ? (dados.abrangencia_nacional ? 1 : 0) : (atual.abrangencia_nacional ? 1 : 0),
        dados.ufs ? JSON.stringify(dados.ufs) : atual.ufs_json,
        dados.municipios_ibge ? JSON.stringify(dados.municipios_ibge) : atual.municipios_ibge_json,
        dados.modalidades ? JSON.stringify(dados.modalidades) : atual.modalidades_json,
        dados.valor_minimo !== undefined ? dados.valor_minimo : atual.valor_minimo,
        dados.valor_maximo !== undefined ? dados.valor_maximo : atual.valor_maximo,
        typeof dados.aceitar_valor_sigiloso === 'boolean' ? (dados.aceitar_valor_sigiloso ? 1 : 0) : (atual.aceitar_valor_sigiloso ? 1 : 0),
        dados.prazo_minimo_horas ?? atual.prazo_minimo_horas,
        dados.regras_lexicas ? JSON.stringify(dados.regras_lexicas) : atual.regras_lexicas_json,
        dados.criterio_ia ? JSON.stringify(dados.criterio_ia) : atual.criterio_ia_json,
        dados.notificacoes ? JSON.stringify(dados.notificacoes) : atual.notificacoes_json,
        id,
        emp
      );

    return this.obterPerfil(ctx, id);
  }

  excluirPerfil(ctx, id) {
    const emp = escopo(ctx);
    const res = this.conn()
      .prepare('DELETE FROM capture_profiles WHERE id = ? AND empresa_id = ?')
      .run(id, emp);
    if (res.changes === 0) throw erro('nao_encontrado', 'Perfil de captação não encontrado.');
    return { ok: true };
  }

  // --- Matches / Triagem ---
  listarMatches(ctx, filtros = {}) {
    const emp = escopo(ctx);
    const conds = ['m.empresa_id = ?'];
    const params = [emp];

    if (filtros.perfil_id) {
      conds.push('m.profile_id = ?');
      params.push(filtros.perfil_id);
    }
    if (filtros.status) {
      const lista = String(filtros.status).split('|').filter(Boolean);
      if (lista.length > 0) {
        conds.push(`m.status IN (${lista.map(() => '?').join(',')})`);
        params.push(...lista);
      }
    } else {
      conds.push("m.status NOT IN ('descartado_regras', 'vencido')");
    }
    if (filtros.uf) {
      conds.push('t.uf = ?');
      params.push(String(filtros.uf).toUpperCase());
    }
    if (filtros.municipio) {
      conds.push('t.municipio_nome LIKE ?');
      params.push(`%${String(filtros.municipio).trim()}%`);
    }
    if (filtros.segmento) {
      conds.push('s.segmento = ?');
      params.push(String(filtros.segmento).trim());
    }
    if (filtros.entidade) {
      conds.push('s.entidade = ?');
      params.push(String(filtros.entidade).trim());
    }
    // Fonte de origem do edital (atalho "Ver na Triagem" do Histórico de Coletas).
    if (filtros.source_id) {
      conds.push('t.source_id = ?');
      params.push(String(filtros.source_id).trim());
    }
    if (filtros.somente_retificados === 'true' || filtros.somente_retificados === true) {
      conds.push('t.is_retificado = 1');
    }
    if (filtros.busca) {
      conds.push('(t.objeto LIKE ? OR t.razao_social_orgao LIKE ? OR t.municipio_nome LIKE ? OR t.numero_processo LIKE ?)');
      const termo = `%${filtros.busca}%`;
      params.push(termo, termo, termo, termo);
    }

    const limite = Math.min(200, Math.max(1, Number(filtros.limite || 50)));
    params.push(limite);

    const rows = this.conn()
      .prepare(
        `SELECT m.*, p.nome AS perfil_nome,
                t.cnpj_orgao, t.razao_social_orgao, t.uf, t.municipio_nome,
                t.numero_processo, t.ano, t.modalidade, t.objeto, t.valor_estimado,
                t.valor_sigiloso, t.data_publicacao, t.data_abertura, t.url_oficial,
                t.is_retificado, t.versao_edital,
                s.segmento AS fonte_segmento, s.entidade AS fonte_entidade, s.nome AS fonte_nome,
                t.source_id AS fonte_id
         FROM profile_matches m
         JOIN capture_profiles p ON p.id = m.profile_id
         JOIN tenders t ON t.id = m.tender_id
         LEFT JOIN sources s ON s.id = t.source_id
         WHERE ${conds.join(' AND ')}
         ORDER BY COALESCE(m.ai_score, m.lexical_score) DESC, t.data_publicacao DESC
         LIMIT ?`
      )
      .all(...params);

    return rows.map(hidratarMatch);
  }

  obterMatchDetalhe(ctx, matchId) {
    const emp = escopo(ctx);
    const row = this.conn()
      .prepare(
        `SELECT m.*, p.nome AS perfil_nome, p.criterio_ia_json,
                t.cnpj_orgao, t.razao_social_orgao, t.uf, t.municipio_nome,
                t.numero_processo, t.ano, t.modalidade, t.objeto, t.valor_estimado,
                t.valor_sigiloso, t.data_publicacao, t.data_abertura, t.url_oficial,
                t.is_retificado, t.versao_edital
         FROM profile_matches m
         JOIN capture_profiles p ON p.id = m.profile_id
         JOIN tenders t ON t.id = m.tender_id
         WHERE m.id = ? AND m.empresa_id = ?`
      )
      .get(matchId, emp);

    if (!row) throw erro('nao_encontrado', 'Oportunidade não encontrada.');

    const anexos = this.conn()
      .prepare('SELECT id, nome_arquivo, tipo_documento, url_origem, total_paginas, ocr_aplicado, status_download FROM tender_attachments WHERE tender_id = ? ORDER BY criado_em ASC')
      .all(row.tender_id);

    const qa = this.conn()
      .prepare('SELECT id, pergunta, resposta, citacoes_json, criado_em FROM tender_qa_history WHERE empresa_id = ? AND tender_id = ? ORDER BY criado_em DESC LIMIT 20')
      .all(emp, row.tender_id)
      .map((q) => ({ ...q, citacoes: parseJsonSeguro(q.citacoes_json, []) }));

    return {
      ...hidratarMatch(row),
      criterio_ia: parseJsonSeguro(row.criterio_ia_json, {}),
      anexos,
      perguntas: qa,
    };
  }

  registrarDecisaoMatch(ctx, matchId, { decisao, motivo_descarte }) {
    const emp = escopo(ctx);
    const mapa = {
      aprovar_kanban: 'aprovado_kanban',
      descartar: 'descartado_usuario',
      favoritar: 'favorito',
    };
    const novoStatus = mapa[decisao];
    if (!novoStatus) {
      throw erro('requisicao_invalida', 'Decisão inválida. Use aprovar_kanban, descartar ou favoritar.');
    }

    const res = this.conn()
      .prepare(
        `UPDATE profile_matches
         SET status = ?, motivo_descarte = ?, usuario_decisao_id = ?, decisao_em = datetime('now'), atualizado_em = datetime('now')
         WHERE id = ? AND empresa_id = ?`
      )
      .run(novoStatus, motivo_descarte || null, ctx.usuario_id, matchId, emp);

    if (res.changes === 0) throw erro('nao_encontrado', 'Oportunidade não encontrada.');
    return this.obterMatchDetalhe(ctx, matchId);
  }

  // --- Anexos & Q&A ---
  registrarAnexosEdital(tenderId, lista = []) {
    if (!tenderId || !Array.isArray(lista) || lista.length === 0) return [];
    const db = this.conn();
    const existentes = new Set(
      db.prepare('SELECT url_origem FROM tender_attachments WHERE tender_id = ?').all(tenderId).map((r) => r.url_origem)
    );
    const ins = db.prepare(
      `INSERT INTO tender_attachments (id, tender_id, nome_arquivo, tipo_documento, url_origem, status_download)
       VALUES (?, ?, ?, ?, ?, 'pendente')`
    );
    for (const a of lista) {
      if (!a?.url_origem || existentes.has(a.url_origem)) continue;
      existentes.add(a.url_origem);
      ins.run(criarId('att'), tenderId, a.nome_arquivo || 'documento.pdf', a.tipo_documento || 'outro', a.url_origem);
    }
    return db
      .prepare('SELECT id, nome_arquivo, tipo_documento, url_origem, total_paginas, ocr_aplicado, status_download FROM tender_attachments WHERE tender_id = ? ORDER BY criado_em ASC')
      .all(tenderId);
  }

  obterAnexoParaEmpresa(ctx, anexoId) {
    const emp = escopo(ctx);
    const row = this.conn()
      .prepare(
        `SELECT a.*
         FROM tender_attachments a
         JOIN profile_matches m ON m.tender_id = a.tender_id
         WHERE a.id = ? AND m.empresa_id = ?
         LIMIT 1`
      )
      .get(anexoId, emp);
    if (!row) throw erro('nao_encontrado', 'Anexo não encontrado.');
    return row;
  }

  listarTextosAnexosEdital(ctx, tenderId) {
    const emp = escopo(ctx);
    const rows = this.conn()
      .prepare(
        `SELECT a.id, a.nome_arquivo, a.texto_extraido
         FROM tender_attachments a
         WHERE a.tender_id = ?
           AND EXISTS (SELECT 1 FROM profile_matches m WHERE m.tender_id = a.tender_id AND m.empresa_id = ?)`
      )
      .all(tenderId, emp);

    if (rows.length === 0) {
      const check = this.conn()
        .prepare('SELECT 1 FROM profile_matches WHERE tender_id = ? AND empresa_id = ? LIMIT 1')
        .get(tenderId, emp);
      if (!check) throw erro('nao_encontrado', 'Edital não encontrado.');
    }
    return rows;
  }

  salvarPerguntaEdital(ctx, tenderId, { pergunta, resposta, citacoes }) {
    const emp = escopo(ctx);
    const id = criarId('qa');
    this.conn()
      .prepare(
        `INSERT INTO tender_qa_history (id, empresa_id, tender_id, usuario_id, pergunta, resposta, citacoes_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, emp, tenderId, ctx.usuario_id, pergunta, resposta, JSON.stringify(citacoes || []));

    const row = this.conn().prepare('SELECT * FROM tender_qa_history WHERE id = ?').get(id);
    return { ...row, citacoes: parseJsonSeguro(row.citacoes_json, []) };
  }

  // --- Fila ---
  enfileirarJob(tipo, payload = {}) {
    const id = criarId('job');
    this.conn()
      .prepare('INSERT INTO job_queue (id, tipo, payload_json) VALUES (?, ?, ?)')
      .run(id, tipo, JSON.stringify(payload));
    return this.conn().prepare('SELECT * FROM job_queue WHERE id = ?').get(id);
  }

  ultimosEditaisParaTeste(limite = 100) {
    return this.conn()
      .prepare('SELECT * FROM tenders ORDER BY data_publicacao DESC LIMIT ?')
      .all(limite);
  }

  // --- Agendamentos de Coleta ---
  _hidratarAgendamento(row) {
    if (!row) return null;
    return {
      ...row,
      ativo: Boolean(row.ativo),
      horarios: parseJsonSeguro(row.horarios_json, ['08:00', '12:00', '18:00']),
      dias_semana: parseJsonSeguro(row.dias_semana_json, [1, 2, 3, 4, 5]),
      fontes_ids: parseJsonSeguro(row.fontes_ids_json, []),
    };
  }

  listarAgendamentos(ctx) {
    const emp = escopo(ctx);
    const rows = this.conn()
      .prepare(
        `SELECT s.*,
                (SELECT status FROM schedule_runs r WHERE r.schedule_id = s.id ORDER BY r.inicio_em DESC, r.rowid DESC LIMIT 1) AS ultimo_resultado
         FROM capture_schedules s
         WHERE s.empresa_id = ?
         ORDER BY s.criado_em DESC`
      )
      .all(emp);
    return rows.map((r) => this._hidratarAgendamento(r));
  }

  obterAgendamento(ctx, id) {
    const emp = escopo(ctx);
    const row = this.conn()
      .prepare('SELECT * FROM capture_schedules WHERE id = ? AND empresa_id = ?')
      .get(id, emp);
    if (!row) throw erro('nao_encontrado', 'Agendamento não encontrado.');
    return this._hidratarAgendamento(row);
  }

  criarAgendamento(ctx, dados = {}) {
    const emp = escopo(ctx);
    const { calcularProximaExecucao, normalizarHorarios } = require('../lib/agendador');
    const nome = String(dados.nome || '').trim();
    if (!nome) throw erro('requisicao_invalida', 'Informe o nome do agendamento.', { campos: { nome: 'Obrigatório.' } });

    const modo = dados.modo_frequencia === 'intervalo' ? 'intervalo' : 'horarios';
    const horarios = normalizarHorarios(dados.horarios);
    const intervaloHoras = Math.max(1, Math.min(24, Number(dados.intervalo_horas) || 4));
    const diasSemana = Array.isArray(dados.dias_semana) && dados.dias_semana.length > 0
      ? dados.dias_semana.map(Number)
      : [1, 2, 3, 4, 5];
    const escopoFontes = dados.escopo_fontes === 'selecionadas' ? 'selecionadas' : 'todas_ativas';
    const fontesIds = Array.isArray(dados.fontes_ids) ? dados.fontes_ids.map(String) : [];
    const ativo = dados.ativo !== false;

    const proxima = ativo
      ? calcularProximaExecucao({ modo_frequencia: modo, horarios, intervalo_horas: intervaloHoras, dias_semana: diasSemana })
      : null;

    const id = criarId('sch');
    this.conn()
      .prepare(
        `INSERT INTO capture_schedules
         (id, empresa_id, nome, ativo, modo_frequencia, horarios_json, intervalo_horas, dias_semana_json, escopo_fontes, fontes_ids_json, proxima_execucao_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        emp,
        nome,
        ativo ? 1 : 0,
        modo,
        JSON.stringify(horarios.length ? horarios : ['08:00']),
        intervaloHoras,
        JSON.stringify(diasSemana),
        escopoFontes,
        JSON.stringify(fontesIds),
        proxima
      );
    return this.obterAgendamento(ctx, id);
  }

  atualizarAgendamento(ctx, id, dados = {}) {
    const atual = this.obterAgendamento(ctx, id);
    const { calcularProximaExecucao, normalizarHorarios } = require('../lib/agendador');
    const nome = dados.nome !== undefined ? String(dados.nome).trim() : atual.nome;
    if (!nome) throw erro('requisicao_invalida', 'Informe o nome do agendamento.');

    const modo = dados.modo_frequencia ? (dados.modo_frequencia === 'intervalo' ? 'intervalo' : 'horarios') : atual.modo_frequencia;
    const horarios = dados.horarios !== undefined ? normalizarHorarios(dados.horarios) : atual.horarios;
    const intervaloHoras = dados.intervalo_horas !== undefined ? Math.max(1, Math.min(24, Number(dados.intervalo_horas) || 4)) : atual.intervalo_horas;
    const diasSemana = dados.dias_semana !== undefined ? dados.dias_semana.map(Number) : atual.dias_semana;
    const escopoFontes = dados.escopo_fontes ? (dados.escopo_fontes === 'selecionadas' ? 'selecionadas' : 'todas_ativas') : atual.escopo_fontes;
    const fontesIds = dados.fontes_ids !== undefined ? dados.fontes_ids.map(String) : atual.fontes_ids;
    const ativo = dados.ativo !== undefined ? Boolean(dados.ativo) : atual.ativo;

    const proxima = ativo
      ? calcularProximaExecucao({ modo_frequencia: modo, horarios, intervalo_horas: intervaloHoras, dias_semana: diasSemana })
      : null;

    this.conn()
      .prepare(
        `UPDATE capture_schedules
         SET nome = ?, ativo = ?, modo_frequencia = ?, horarios_json = ?, intervalo_horas = ?,
             dias_semana_json = ?, escopo_fontes = ?, fontes_ids_json = ?, proxima_execucao_em = ?,
             atualizado_em = datetime('now')
         WHERE id = ? AND empresa_id = ?`
      )
      .run(
        nome,
        ativo ? 1 : 0,
        modo,
        JSON.stringify(horarios.length ? horarios : ['08:00']),
        intervaloHoras,
        JSON.stringify(diasSemana),
        escopoFontes,
        JSON.stringify(fontesIds),
        proxima,
        id,
        escopo(ctx)
      );
    return this.obterAgendamento(ctx, id);
  }

  excluirAgendamento(ctx, id) {
    this.obterAgendamento(ctx, id);
    this.conn().prepare('DELETE FROM capture_schedules WHERE id = ? AND empresa_id = ?').run(id, escopo(ctx));
    return { ok: true };
  }

  listarHistoricoAgendamentos(ctx, { scheduleId = null, limit = 200 } = {}) {
    const emp = escopo(ctx);
    const conds = ['r.empresa_id = ?'];
    const params = [emp];
    if (scheduleId) {
      conds.push('r.schedule_id = ?');
      params.push(scheduleId);
    }
    const limite = Math.max(1, Math.min(500, Number(limit) || 200));
    const rows = this.conn()
      .prepare(
        `SELECT r.*, s.nome AS agendamento_nome
         FROM schedule_runs r
         JOIN capture_schedules s ON s.id = r.schedule_id
         WHERE ${conds.join(' AND ')}
         ORDER BY r.inicio_em DESC, r.rowid DESC
         LIMIT ?`
      )
      .all(...params, limite);
    return rows.map((r) => ({ ...r, detalhes: parseJsonSeguro(r.detalhes_json, []) }));
  }
}

module.exports = { LicitaRepositorio };
