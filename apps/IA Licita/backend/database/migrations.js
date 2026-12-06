'use strict';

// J2A Consultoria — Migrations SQLite do IA Licita (espelhando o schema de docs/contratos.md).

module.exports = [
  {
    versao: 1,
    descricao: 'Schema inicial completo do IA Licita (11 tabelas + fonte PNCP desligada)',
    sql: `
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        codigo TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL,
        tipo TEXT NOT NULL CHECK (tipo IN ('api', 'scraper')),
        ativo INTEGER NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL DEFAULT '{}',
        checkpoint_json TEXT NOT NULL DEFAULT '{}',
        ultimo_status TEXT NOT NULL DEFAULT 'pausado',
        ultima_execucao_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS source_execution_logs (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        inicio_em TEXT NOT NULL DEFAULT (datetime('now')),
        fim_em TEXT,
        status TEXT NOT NULL,
        lidos INTEGER NOT NULL DEFAULT 0,
        novos INTEGER NOT NULL DEFAULT 0,
        retificados INTEGER NOT NULL DEFAULT 0,
        erro_resumo TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_source_logs_source ON source_execution_logs (source_id, inicio_em DESC);

      CREATE TABLE IF NOT EXISTS tenders (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES sources(id),
        canonical_hash TEXT NOT NULL UNIQUE,
        cnpj_orgao TEXT,
        razao_social_orgao TEXT NOT NULL,
        esfera TEXT,
        poder TEXT,
        uf TEXT,
        municipio_ibge TEXT,
        municipio_nome TEXT,
        numero_processo TEXT NOT NULL,
        ano INTEGER,
        modalidade TEXT,
        objeto TEXT NOT NULL,
        objeto_normalizado TEXT NOT NULL,
        valor_estimado REAL,
        valor_sigiloso INTEGER NOT NULL DEFAULT 0,
        data_publicacao TEXT,
        data_abertura TEXT,
        url_oficial TEXT,
        is_retificado INTEGER NOT NULL DEFAULT 0,
        versao_edital INTEGER NOT NULL DEFAULT 1,
        raw_payload_json TEXT NOT NULL DEFAULT '{}',
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_tenders_uf_pub ON tenders (uf, data_publicacao DESC);
      CREATE INDEX IF NOT EXISTS idx_tenders_abertura ON tenders (data_abertura);

      CREATE TABLE IF NOT EXISTS tender_attachments (
        id TEXT PRIMARY KEY,
        tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        nome_arquivo TEXT NOT NULL,
        tipo_documento TEXT NOT NULL DEFAULT 'outro',
        url_origem TEXT NOT NULL,
        storage_path TEXT,
        sha256 TEXT,
        tamanho_bytes INTEGER,
        texto_extraido TEXT,
        total_paginas INTEGER,
        ocr_aplicado INTEGER NOT NULL DEFAULT 0,
        status_download TEXT NOT NULL DEFAULT 'pendente' CHECK (status_download IN ('pendente', 'baixado', 'erro')),
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_tender ON tender_attachments (tender_id);

      CREATE TABLE IF NOT EXISTS capture_profiles (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        nome TEXT NOT NULL,
        descricao TEXT,
        ativo INTEGER NOT NULL DEFAULT 1,
        prioridade INTEGER NOT NULL DEFAULT 1,
        abrangencia_nacional INTEGER NOT NULL DEFAULT 1,
        ufs_json TEXT NOT NULL DEFAULT '[]',
        municipios_ibge_json TEXT NOT NULL DEFAULT '[]',
        modalidades_json TEXT NOT NULL DEFAULT '[]',
        valor_minimo REAL,
        valor_maximo REAL,
        aceitar_valor_sigiloso INTEGER NOT NULL DEFAULT 1,
        prazo_minimo_horas INTEGER NOT NULL DEFAULT 0,
        regras_lexicas_json TEXT NOT NULL DEFAULT '{"obrigatorios":[],"desejaveis":[],"exclusoes":[],"score_minimo_ia":10}',
        criterio_ia_json TEXT NOT NULL DEFAULT '{"escopo_tecnico":"","atestados":"","eliminatorias":"","nota_corte_ia":60}',
        notificacoes_json TEXT NOT NULL DEFAULT '{"canais":[],"frequencia":"tempo_real","horario_resumo":"08:00"}',
        versao INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_profiles_empresa ON capture_profiles (empresa_id, ativo);

      CREATE TABLE IF NOT EXISTS profile_matches (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL REFERENCES capture_profiles(id) ON DELETE CASCADE,
        lexical_score INTEGER NOT NULL DEFAULT 0,
        matched_terms_json TEXT NOT NULL DEFAULT '[]',
        ai_score INTEGER,
        ai_analysis_json TEXT,
        status TEXT NOT NULL DEFAULT 'pendente_ia',
        motivo_descarte TEXT,
        usuario_decisao_id TEXT,
        decisao_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (tender_id, profile_id)
      );
      CREATE INDEX IF NOT EXISTS idx_matches_empresa_status ON profile_matches (empresa_id, status, criado_em DESC);

      CREATE TABLE IF NOT EXISTS tender_qa_history (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        usuario_id TEXT NOT NULL,
        pergunta TEXT NOT NULL,
        resposta TEXT NOT NULL,
        citacoes_json TEXT NOT NULL DEFAULT '[]',
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_qa_empresa_tender ON tender_qa_history (empresa_id, tender_id, criado_em DESC);

      CREATE TABLE IF NOT EXISTS crm_opportunities (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        match_id TEXT NOT NULL REFERENCES profile_matches(id) ON DELETE CASCADE,
        tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        estagio TEXT NOT NULL DEFAULT 'nova',
        responsavel_id TEXT,
        valor_proposto REAL,
        valor_vencedor REAL,
        concorrente_vencedor TEXT,
        motivo_perda TEXT,
        checklist_json TEXT NOT NULL DEFAULT '[]',
        notas_json TEXT NOT NULL DEFAULT '[]',
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, tender_id)
      );
      CREATE INDEX IF NOT EXISTS idx_crm_empresa_estagio ON crm_opportunities (empresa_id, estagio);

      CREATE TABLE IF NOT EXISTS notification_logs (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        profile_id TEXT,
        match_id TEXT,
        canal TEXT NOT NULL,
        destino TEXT NOT NULL,
        status TEXT NOT NULL,
        detalhe_erro TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        usuario_id TEXT NOT NULL,
        acao TEXT NOT NULL,
        entidade TEXT NOT NULL,
        entidade_id TEXT,
        dados_json TEXT NOT NULL DEFAULT '{}',
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_audit_empresa ON audit_logs (empresa_id, criado_em DESC);

      CREATE TABLE IF NOT EXISTS job_queue (
        id TEXT PRIMARY KEY,
        tipo TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pendente',
        tentativas INTEGER NOT NULL DEFAULT 0,
        executar_apos TEXT NOT NULL DEFAULT (datetime('now')),
        erro_ultimo TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_job_queue_pendente ON job_queue (status, executar_apos);

      INSERT OR IGNORE INTO sources (id, codigo, nome, tipo, ativo, config_json, checkpoint_json, ultimo_status)
      VALUES (
        'fnt_pncp_nacional',
        'pncp',
        'PNCP — Portal Nacional de Contratações Públicas',
        'api',
        0,
        '{"base_url":"https://pncp.gov.br/api/consulta/v1","tamanho_pagina":50,"max_paginas_por_ciclo":10}',
        '{}',
        'pausado'
      );
    `,
  },
  {
    versao: 2,
    descricao: 'Seed de fontes nacionais: Compras.gov.br, Sistema S (Indústria e PCP) e Querido Diário',
    sql: `
      INSERT OR IGNORE INTO sources (id, codigo, nome, tipo, ativo, config_json, checkpoint_json, ultimo_status)
      VALUES
        (
          'fnt_compras_gov',
          'compras_gov',
          'Compras.gov.br — Dados Abertos (API Oficial)',
          'api',
          0,
          '{"base_url":"https://dadosabertos.compras.gov.br"}',
          '{}',
          'pausado'
        ),
        (
          'fnt_sistema_s_industria',
          'sistema_s_industria',
          'Sistema S — Portal da Indústria (SESI / SENAI / IEL)',
          'scraper',
          0,
          '{"base_url":"https://www.portaldaindustria.com.br/licitacoes/"}',
          '{}',
          'pausado'
        ),
        (
          'fnt_sistema_s_pcp',
          'sistema_s_pcp',
          'Sistema S — Portal de Compras Públicas (SEBRAE / SESC / SENAC / SENAI)',
          'api',
          0,
          '{"base_url":"https://www.portaldecompraspublicas.com.br/sistema-s"}',
          '{}',
          'pausado'
        ),
        (
          'fnt_querido_diario',
          'querido_diario',
          'Querido Diário — Diários Oficiais Municipais (OKBR)',
          'api',
          0,
          '{"base_url":"https://queridodiario.ok.org.br/api"}',
          '{}',
          'pausado'
        );
    `,
  },
  {
    versao: 3,
    descricao: 'Atualiza URLs reais das APIs Portal da Indústria (Sistema S) e Querido Diário',
    sql: `
      UPDATE sources
      SET tipo = 'api',
          config_json = '{"base_url":"https://www.portaldaindustria.com.br/api/licitacoes/"}'
      WHERE codigo = 'sistema_s_industria';

      UPDATE sources
      SET config_json = '{"base_url":"https://api.queridodiario.ok.org.br/api"}'
      WHERE codigo = 'querido_diario';
    `,
  },
  {
    versao: 4,
    descricao: 'Campos didáticos (entidade, regiao, uf, descricao_didatica) + Região Norte (Indústria, Comércio e Serviços)',
    sql: `
      ALTER TABLE sources ADD COLUMN entidade TEXT NOT NULL DEFAULT 'Geral';
      ALTER TABLE sources ADD COLUMN regiao TEXT NOT NULL DEFAULT 'Nacional';
      ALTER TABLE sources ADD COLUMN uf TEXT NOT NULL DEFAULT 'BR';
      ALTER TABLE sources ADD COLUMN descricao_didatica TEXT;

      UPDATE sources SET entidade = 'Governo / Público', regiao = 'Nacional', uf = 'BR',
        descricao_didatica = 'Base oficial unificada do Governo Federal (Lei 14.133/2021) para órgãos federais, estaduais e municipais.'
      WHERE codigo = 'pncp';

      UPDATE sources SET entidade = 'Governo / Público', regiao = 'Nacional', uf = 'BR',
        descricao_didatica = 'Portal de Dados Abertos de compras federais (Compras.gov.br / antigo ComprasNet).'
      WHERE codigo = 'compras_gov';

      UPDATE sources SET entidade = 'Sistema S — Indústria', regiao = 'Nacional', uf = 'BR',
        descricao_didatica = 'API oficial do Portal da Indústria (CNI / SESI-DN / SENAI-DN / IEL) com licitações nacionais e compartilhadas.'
      WHERE codigo = 'sistema_s_industria';

      UPDATE sources SET entidade = 'Sistema S — Multi-entidades', regiao = 'Nacional', uf = 'BR',
        descricao_didatica = 'Portal de Compras Públicas — módulo Sistema S (SEBRAE, SESC, SENAC, SENAI, SESI).'
      WHERE codigo = 'sistema_s_pcp';

      UPDATE sources SET entidade = 'Governo / Diários', regiao = 'Nacional', uf = 'BR',
        descricao_didatica = 'API aberta da Open Knowledge Brasil para busca em Diários Oficiais Municipais.'
      WHERE codigo = 'querido_diario';

      INSERT OR IGNORE INTO sources (id, codigo, nome, tipo, ativo, entidade, regiao, uf, descricao_didatica, config_json, checkpoint_json, ultimo_status)
      VALUES
        ('fnt_servicos_sest_senat', 'sest_senat_nacional', 'SEST / SENAT — Portal de Compras Nacional', 'scraper', 0,
         'Sistema S — Serviços', 'Nacional', 'BR',
         'Portal único nacional de compras e chamamentos públicos do SEST e SENAT (setor de transporte).',
         '{"base_url":"https://compras.sestsenat.org.br"}', '{}', 'pausado'),

        ('fnt_servicos_sebrae_scf', 'sebrae_scf', 'SEBRAE — Sistema Canal do Fornecedor (SCF)', 'scraper', 0,
         'Sistema S — Serviços', 'Nacional', 'BR',
         'Sistema unificado do Sebrae (SCF) usado por diversas unidades regionais para publicar editais e credenciamentos.',
         '{"base_url":"https://scf3.sebrae.com.br/portalcf"}', '{}', 'pausado'),

        ('fnt_norte_fieac', 'sistema_s_fieac_ac', 'FIEAC — SESI / SENAI / IEL Acre', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'AC',
         'Editais, chamamentos públicos e compras regionais do Sistema Indústria no Acre.',
         '{"base_url":"https://fieac.org.br"}', '{}', 'pausado'),

        ('fnt_norte_fieam', 'sistema_s_fieam_am', 'FIEAM — SESI / SENAI / IEL Amazonas', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'AM',
         'Portal de transparência e processos de seleção do Sistema FIEAM no Amazonas.',
         '{"base_url":"https://fieam.org.br"}', '{}', 'pausado'),

        ('fnt_norte_fieap', 'sistema_s_fieap_ap', 'FIEAP — SESI / SENAI Amapá', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'AP',
         'Editais e avisos de contratação da Federação das Indústrias do Amapá.',
         '{"base_url":"https://fieap.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fiepa', 'sistema_s_fiepa_pa', 'FIEPA Redes — SESI / SENAI Pará', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'PA',
         'Plataforma FIEPA Redes com oportunidades e licitações do SESI/SENAI no Pará.',
         '{"base_url":"https://redesfiepa.org.br"}', '{}', 'pausado'),

        ('fnt_norte_fiero', 'sistema_s_fiero_ro', 'FIERO — SESI / SENAI Rondônia', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'RO',
         'Editais de dispensa, chamamentos e disputas abertas do Sistema FIERO em Rondônia.',
         '{"base_url":"https://fiero.org.br"}', '{}', 'pausado'),

        ('fnt_norte_fier', 'sistema_s_fier_rr', 'FIER — SESI / SENAI Roraima', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'RR',
         'Publicações de transparência e editais da Federação das Indústrias de Roraima.',
         '{"base_url":"https://fier.org.br"}', '{}', 'pausado'),

        ('fnt_norte_fieto', 'sistema_s_fieto_to', 'FIETO / SESI-TO — Tocantins', 'scraper', 0,
         'Sistema S — Indústria', 'Norte', 'TO',
         'Portal dedicado de contratações e processos de seleção do SESI/SENAI no Tocantins.',
         '{"base_url":"http://licitacao.sesi-to.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fecomercio_ac', 'fecomercio_ac', 'Fecomércio / SESC / SENAC Acre', 'scraper', 0,
         'Sistema S — Comércio', 'Norte', 'AC',
         'Licitações e compras regionais do SESC, SENAC e Fecomércio no Acre.',
         '{"base_url":"https://www.sescacre.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fecomercio_am', 'fecomercio_am', 'Fecomércio / SESC / SENAC Amazonas', 'scraper', 0,
         'Sistema S — Comércio', 'Norte', 'AM',
         'Licitações e pregões eletrônicos do SESC e SENAC no Amazonas.',
         '{"base_url":"https://www.sesc-am.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fecomercio_pa', 'fecomercio_pa', 'Fecomércio / SESC / SENAC Pará', 'scraper', 0,
         'Sistema S — Comércio', 'Norte', 'PA',
         'Editais e processos de seleção do SESC, SENAC e Fecomércio no Pará.',
         '{"base_url":"https://www.sesc-pa.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fecomercio_ro', 'fecomercio_ro', 'Fecomércio / SESC / SENAC Rondônia', 'scraper', 0,
         'Sistema S — Comércio', 'Norte', 'RO',
         'Avisos de licitação e transparência do SESC e SENAC em Rondônia.',
         '{"base_url":"https://www.sescro.com.br"}', '{}', 'pausado'),

        ('fnt_norte_fecomercio_to', 'fecomercio_to', 'Fecomércio / SESC / SENAC Tocantins', 'scraper', 0,
         'Sistema S — Comércio', 'Norte', 'TO',
         'Licitações e editais do SESC, SENAC e Fecomércio no Tocantins.',
         '{"base_url":"https://www.sescto.com.br"}', '{}', 'pausado'),

        ('fnt_norte_sebrae_ac', 'sebrae_ac', 'SEBRAE / AC — Licitações e Editais', 'scraper', 0,
         'Sistema S — Serviços', 'Norte', 'AC',
         'Portal de transparência e editais do Sebrae no Acre.',
         '{"base_url":"https://sebrae.com.br/sites/PortalSebrae/ufs/ac"}', '{}', 'pausado'),

        ('fnt_norte_sebrae_am', 'sebrae_am', 'SEBRAE / AM — Licitações e Editais', 'scraper', 0,
         'Sistema S — Serviços', 'Norte', 'AM',
         'Portal de transparência e editais do Sebrae no Amazonas.',
         '{"base_url":"https://sebrae.com.br/sites/PortalSebrae/ufs/am"}', '{}', 'pausado'),

        ('fnt_norte_sebrae_pa', 'sebrae_pa', 'SEBRAE / PA — Licitações e Editais', 'scraper', 0,
         'Sistema S — Serviços', 'Norte', 'PA',
         'Portal de transparência e editais do Sebrae no Pará.',
         '{"base_url":"https://sebrae.com.br/sites/PortalSebrae/ufs/pa"}', '{}', 'pausado'),

        ('fnt_norte_sebrae_ro', 'sebrae_ro', 'SEBRAE / RO — Licitações e Editais', 'scraper', 0,
         'Sistema S — Serviços', 'Norte', 'RO',
         'Portal de transparência e editais do Sebrae em Rondônia.',
         '{"base_url":"https://sebrae.com.br/sites/PortalSebrae/ufs/ro"}', '{}', 'pausado'),

        ('fnt_norte_sebrae_to', 'sebrae_to', 'SEBRAE / TO — Licitações e Editais', 'scraper', 0,
         'Sistema S — Serviços', 'Norte', 'TO',
         'Portal de transparência e editais do Sebrae no Tocantins.',
         '{"base_url":"https://sebrae.com.br/sites/PortalSebrae/ufs/to"}', '{}', 'pausado');
    `,
  },
  {
    versao: 5,
    descricao: 'Controle de inicialização única de perfis padrão por empresa (multiempresa)',
    sql: `
      CREATE TABLE IF NOT EXISTS licita_empresas_inicializadas (
        empresa_id TEXT PRIMARY KEY,
        inicializado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    versao: 6,
    descricao: 'Cadastro de Segmentos (segments) + campo segmento em sources',
    sql: `
      CREATE TABLE IF NOT EXISTS segments (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        nome TEXT NOT NULL,
        descricao TEXT,
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, nome)
      );
      CREATE INDEX IF NOT EXISTS idx_segments_empresa ON segments (empresa_id, ativo);

      ALTER TABLE sources ADD COLUMN segmento TEXT NOT NULL DEFAULT 'Geral';

      UPDATE sources SET segmento = 'Sistema S' WHERE entidade LIKE 'Sistema S%';
      UPDATE sources SET segmento = 'Governo / Público' WHERE entidade LIKE 'Governo%';
    `,
  },
  {
    versao: 7,
    descricao: 'Corrige URL da API do Querido Diário (evita erro SSL handshake em api.queridodiario)',
    sql: `
      UPDATE sources
      SET config_json = '{"base_url":"https://queridodiario.ok.org.br/api"}'
      WHERE codigo = 'querido_diario';
    `,
  },
  {
    versao: 8,
    descricao: 'Promove SEBRAE SCF e SEST/SENAT para tipo api (conectores JSON diretos)',
    sql: `
      UPDATE sources SET tipo = 'api' WHERE codigo IN ('sebrae_scf', 'sest_senat_nacional');
    `,
  },
  {
    versao: 9,
    descricao: 'Agendamentos de coleta (capture_schedules) e histórico de disparos (schedule_runs)',
    sql: `
      CREATE TABLE IF NOT EXISTS capture_schedules (
        id TEXT PRIMARY KEY,
        empresa_id TEXT NOT NULL,
        nome TEXT NOT NULL,
        ativo INTEGER NOT NULL DEFAULT 1,
        modo_frequencia TEXT NOT NULL DEFAULT 'horarios' CHECK (modo_frequencia IN ('horarios', 'intervalo')),
        horarios_json TEXT NOT NULL DEFAULT '["08:00","12:00","18:00"]',
        intervalo_horas INTEGER NOT NULL DEFAULT 4,
        dias_semana_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
        escopo_fontes TEXT NOT NULL DEFAULT 'todas_ativas' CHECK (escopo_fontes IN ('todas_ativas', 'selecionadas')),
        fontes_ids_json TEXT NOT NULL DEFAULT '[]',
        ultima_execucao_em TEXT,
        proxima_execucao_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_schedules_empresa ON capture_schedules (empresa_id, ativo);

      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES capture_schedules(id) ON DELETE CASCADE,
        empresa_id TEXT NOT NULL,
        inicio_em TEXT NOT NULL DEFAULT (datetime('now')),
        fim_em TEXT,
        status TEXT NOT NULL DEFAULT 'executando' CHECK (status IN ('executando', 'ok', 'parcial', 'erro')),
        total_fontes INTEGER NOT NULL DEFAULT 0,
        fontes_ok INTEGER NOT NULL DEFAULT 0,
        fontes_erro INTEGER NOT NULL DEFAULT 0,
        total_lidos INTEGER NOT NULL DEFAULT 0,
        total_novos INTEGER NOT NULL DEFAULT 0,
        detalhes_json TEXT NOT NULL DEFAULT '[]',
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs (schedule_id, inicio_em DESC);
    `,
  },
  {
    versao: 10,
    descricao: 'Promove FIEAM (Amazonas) para API JSON direta (licitacoes.fieam.com.br)',
    sql: `
      UPDATE sources
      SET tipo = 'api',
          config_json = '{"base_url":"https://licitacoes.fieam.com.br/api/licitacoes/"}'
      WHERE codigo = 'sistema_s_fieam_am';
    `,
  },
  {
    versao: 11,
    descricao: 'Cadastra FIBRA (Distrito Federal) com API JSON direta (licitacoes.sistemafibra.org.br)',
    sql: `
      INSERT OR IGNORE INTO sources
        (id, codigo, nome, tipo, ativo, entidade, regiao, uf, segmento, descricao_didatica, config_json, checkpoint_json, ultimo_status)
      VALUES
        ('fnt_co_fibra', 'sistema_s_fibra_df', 'FIBRA — SESI / SENAI / IEL Distrito Federal', 'api', 0,
         'Sistema S — Indústria', 'Centro-Oeste', 'DF', 'Sistema S',
         'API JSON direta das licitações da FIBRA / SESI / SENAI / IEL no Distrito Federal.',
         '{"base_url":"https://licitacoes.sistemafibra.org.br/api/licitacoes/"}', '{}', 'pausado');
    `,
  },
  {
    versao: 12,
    descricao: 'Enquadra editais já vencidos fora de Na Fila (status = vencido)',
    sql: `
      UPDATE profile_matches
      SET status = 'vencido',
          motivo_descarte = COALESCE(motivo_descarte, 'edital_encerrado_na_captura'),
          atualizado_em = datetime('now')
      WHERE status IN ('pendente_ia', 'qualificado')
        AND tender_id IN (
          SELECT id FROM tenders
          WHERE data_abertura IS NOT NULL
            AND datetime(data_abertura) < datetime('now')
        );
    `,
  },
  {
    versao: 13,
    descricao: 'Promove FIERO (Rondônia) para API JSON direta (licitacao.fiero.org.br)',
    sql: `
      UPDATE sources
      SET tipo = 'api',
          config_json = '{"base_url":"https://licitacao.fiero.org.br/api/licitacoes/"}'
      WHERE codigo = 'sistema_s_fiero_ro';
    `,
  },
  {
    versao: 14,
    descricao: 'Cadastra FIEPB (Paraíba) e FIEPI (Piauí) com API JSON direta',
    sql: `
      INSERT OR IGNORE INTO sources
        (id, codigo, nome, tipo, ativo, entidade, regiao, uf, segmento, descricao_didatica, config_json, checkpoint_json, ultimo_status)
      VALUES
        ('fnt_ne_fiepb', 'sistema_s_fiepb_pb', 'FIEPB — SESI / SENAI / IEL Paraíba', 'api', 0,
         'Sistema S — Indústria', 'Nordeste', 'PB', 'Sistema S',
         'API JSON direta das licitações da FIEPB / SESI / SENAI / IEL na Paraíba.',
         '{"base_url":"https://licitacoes.fiepb.org.br/api/licitacoes/"}', '{}', 'pausado'),
        ('fnt_ne_fiepi', 'sistema_s_fiepi_pi', 'FIEPI — SESI / SENAI / IEL Piauí', 'api', 0,
         'Sistema S — Indústria', 'Nordeste', 'PI', 'Sistema S',
         'API JSON direta das licitações da FIEPI / SESI / SENAI / IEL no Piauí.',
         '{"base_url":"https://licitacao.fiepi.com.br/api/licitacoes/"}', '{}', 'pausado');
    `,
  },
  {
    versao: 15,
    descricao: 'Cadastra DOU Seção 3 (INLabs) e TCE-RS LicitaCon (Streaming ZIP/CSV)',
    sql: `
      INSERT OR IGNORE INTO sources
        (id, codigo, nome, tipo, ativo, entidade, regiao, uf, segmento, descricao_didatica, config_json, checkpoint_json, ultimo_status)
      VALUES
        ('fnt_dou_inlabs', 'dou_inlabs', 'DOU — Diário Oficial da União (Seção 3 via INLabs)', 'api', 0,
         'Imprensa Nacional / Governo Federal', 'Nacional', 'DF', 'Diários Oficiais',
         'Coleta editais e avisos da Seção 3 do DOU via pacote XML oficial do INLabs (exige e-mail e senha gratuitos do portal INLabs).',
         '{"base_url":"https://inlabs.in.gov.br"}', '{}', 'pausado'),
        ('fnt_tce_rs', 'tce_rs', 'TCE-RS — LicitaCon Dados Abertos (Streaming)', 'api', 0,
         'Tribunal de Contas (RS)', 'Sul', 'RS', 'Tribunais de Contas',
         'Lê o consolidado oficial do LicitaCon/TCE-RS em streaming ZIP/CSV e remove o arquivo temporário automaticamente ao finalizar.',
         '{"base_url":"https://dados.tce.rs.gov.br/dados/licitacon/licitacao/ano/2026.csv.zip"}', '{}', 'pausado');
    `,
  },
];
