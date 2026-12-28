// Definição de todas as tabelas do IA Service — executadas em ordem na inicialização.
// Banco proprio e exclusivo do IA Service (ia-service.db). Nunca referenciar
// tabelas do IA Command (ia-command.db) — bancos fisicamente separados.

// Coluna nova só quando ainda não existe (ALTER TABLE ADD COLUMN do SQLite não tem IF NOT EXISTS).
function adicionarColuna(db, tabela, coluna, definicao) {
  const existe = db.prepare(`PRAGMA table_info(${tabela})`).all().some(c => c.name === coluna);
  if (!existe) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${definicao};`);
}

const MIGRATIONS = [
  {
    version: 1,
    descricao: 'Tabela de consultores/tecnicos do IA Service (perfil complementar ao usuario IA HUB)',
    sql: `
      CREATE TABLE IF NOT EXISTS consultores (
        id                 TEXT PRIMARY KEY,
        usuario_id_iahub   INTEGER NOT NULL,
        empresa_id         INTEGER NOT NULL,
        id_softexpert      TEXT DEFAULT NULL,
        ativo              INTEGER NOT NULL DEFAULT 1,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );

      -- Um usuario IA HUB tem no maximo um perfil de consultor POR empresa (decisao
      -- documentada em IA_SERVICE_ETAPA1_IMPLEMENTACAO.md: usuario_id_iahub sozinho
      -- nao e' unico porque um mesmo usuario pode atender mais de uma empresa cliente,
      -- e id_softexpert e' especifico da instancia SoftExpert de cada empresa).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_consultores_usuario_empresa
        ON consultores (usuario_id_iahub, empresa_id);

      CREATE INDEX IF NOT EXISTS idx_svc_consultores_empresa_ativo
        ON consultores (empresa_id, ativo);

      -- id_softexpert so precisa ser unico dentro da mesma empresa (instancias
      -- SoftExpert diferentes por empresa podem reutilizar numeracao de tecnico).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_consultores_softexpert
        ON consultores (empresa_id, id_softexpert)
        WHERE id_softexpert IS NOT NULL;
    `,
  },
  {
    version: 2,
    descricao: 'Tabela de atendimentos (entidade central do IA Service)',
    sql: `
      CREATE TABLE IF NOT EXISTS atendimentos (
        id                     TEXT PRIMARY KEY,
        codigo                 TEXT NOT NULL,
        empresa_id             INTEGER NOT NULL,
        origem                 TEXT NOT NULL DEFAULT 'manual',
        referencia_externa     TEXT DEFAULT NULL,
        conteudo_bruto         TEXT NOT NULL,
        contexto_estruturado_json TEXT DEFAULT NULL,
        contexto_origem        TEXT NOT NULL DEFAULT 'ia',
        precisa_revisao        INTEGER NOT NULL DEFAULT 0,
        status                 TEXT NOT NULL DEFAULT 'NOVO',
        criado_por_usuario_id  INTEGER DEFAULT NULL,
        criado_por_integracao  TEXT DEFAULT NULL,
        consultor_id           TEXT DEFAULT NULL REFERENCES consultores(id) ON DELETE SET NULL,
        criado_em              TEXT NOT NULL,
        atualizado_em          TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_atendimentos_codigo
        ON atendimentos (codigo);

      CREATE INDEX IF NOT EXISTS idx_svc_atendimentos_empresa
        ON atendimentos (empresa_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_atendimentos_empresa_status
        ON atendimentos (empresa_id, status);

      -- Idempotencia futura de integracoes: (empresa_id, origem, referencia_externa) deve
      -- ser unico quando referencia_externa nao for nula, pois empresas diferentes podem
      -- reutilizar o mesmo numero de chamado em seus sistemas de origem. NAO aplicar essa
      -- restricao a origem='manual' (referencia_externa normalmente nula ali).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_atendimentos_idempotencia
        ON atendimentos (empresa_id, origem, referencia_externa)
        WHERE referencia_externa IS NOT NULL;
    `,
  },
  {
    version: 3,
    descricao: 'Tabela de mensagens vinculadas ao atendimento',
    sql: `
      CREATE TABLE IF NOT EXISTS mensagens (
        id             TEXT PRIMARY KEY,
        empresa_id     INTEGER NOT NULL,
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        papel          TEXT NOT NULL,
        conteudo       TEXT NOT NULL,
        usuario_id     INTEGER DEFAULT NULL,
        criado_em      TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_mensagens_atendimento
        ON mensagens (empresa_id, atendimento_id, criado_em);
    `,
  },
  {
    version: 4,
    descricao: 'Tabela de metadados de anexos (binario fica fora do SQLite)',
    sql: `
      CREATE TABLE IF NOT EXISTS anexos (
        id               TEXT PRIMARY KEY,
        empresa_id       INTEGER NOT NULL,
        atendimento_id   TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        mensagem_id      TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL,
        nome_original    TEXT NOT NULL,
        nome_interno     TEXT NOT NULL,
        mime_type        TEXT NOT NULL,
        tamanho          INTEGER NOT NULL,
        caminho_relativo TEXT NOT NULL,
        usuario_id       INTEGER DEFAULT NULL,
        criado_em        TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_anexos_atendimento
        ON anexos (empresa_id, atendimento_id, criado_em);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_anexos_nome_interno
        ON anexos (nome_interno);
    `,
  },
  {
    version: 5,
    descricao: 'Remove UNIQUE de idempotencia (empresa_id, origem, referencia_externa) — entrada manual pode gerar mais de um atendimento para a mesma referencia externa; idempotencia definitiva fica para a integracao (nivel de evento externo + source instance)',
    sql: `
      DROP INDEX IF EXISTS idx_svc_atendimentos_idempotencia;

      -- Mantem busca eficiente por referencia externa (sem exigir unicidade) —
      -- necessaria tanto para o analista pesquisar quanto para a futura
      -- integracao consultar atendimentos ja existentes daquela referencia.
      CREATE INDEX IF NOT EXISTS idx_svc_atendimentos_referencia_externa
        ON atendimentos (empresa_id, origem, referencia_externa)
        WHERE referencia_externa IS NOT NULL;
    `,
  },
  {
    version: 6,
    descricao: 'Adiciona canal_entrada (separado de origem): origem = fonte de negocio do atendimento (manual/softexpert/outro); canal_entrada = meio tecnico pelo qual o dado chegou (web/api/importacao). Registros existentes recebem canal_entrada=web (unico canal em uso ate esta migration).',
    sql: `
      ALTER TABLE atendimentos ADD COLUMN canal_entrada TEXT NOT NULL DEFAULT 'web';

      CREATE INDEX IF NOT EXISTS idx_svc_atendimentos_canal_entrada
        ON atendimentos (empresa_id, canal_entrada);
    `,
  },
  {
    version: 7,
    descricao: 'ai_config: chaves de provider de IA por empresa, proprio do IA Service (nao compartilha com ai_config do IA Command)',
    sql: `
      CREATE TABLE IF NOT EXISTS ai_config (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id         INTEGER NOT NULL UNIQUE,
        provedor_primario  TEXT NOT NULL DEFAULT 'groq',
        fallback_ordem     TEXT NOT NULL DEFAULT 'groq,openai,claude,gemini',
        groq_api_key       TEXT DEFAULT NULL,
        openai_api_key     TEXT DEFAULT NULL,
        claude_api_key     TEXT DEFAULT NULL,
        gemini_api_key     TEXT DEFAULT NULL,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );
    `,
  },
  {
    version: 8,
    descricao: 'Diagnostico estruturado nas mensagens (diagnostico/causa/evidencias/correcao/validacao/nivel_confianca) e vinculo de anexos que fundamentaram a analise',
    sql: `
      ALTER TABLE mensagens ADD COLUMN diagnostico_json TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN nivel_confianca TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN provider TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN model TEXT DEFAULT NULL;
    `,
  },
  {
    version: 9,
    descricao: 'Extracao de conteudo dos anexos (texto extraido, linguagem detectada, encoding) e versionamento de fonte corrigido',
    sql: `
      ALTER TABLE anexos ADD COLUMN conteudo_extraido TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN linguagem_detectada TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN encoding_detectado TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN e_codigo INTEGER NOT NULL DEFAULT 0;

      -- Versionamento: original (anexo enviado pelo usuario, nunca sobrescrito) ->
      -- corrigido (novo artefato gerado pela IA). anexo_original_id sempre aponta
      -- para um anexo com e_codigo=1; cada correcao gera uma NOVA linha em anexos
      -- (nunca sobrescreve), entao o historico de versoes e' a lista ordenada por
      -- criado_em de todos os anexos com o mesmo anexo_original_id.
      ALTER TABLE anexos ADD COLUMN anexo_original_id TEXT DEFAULT NULL REFERENCES anexos(id) ON DELETE SET NULL;
      ALTER TABLE anexos ADD COLUMN mensagem_origem_id TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL;
      ALTER TABLE anexos ADD COLUMN explicacao_alteracao TEXT DEFAULT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_anexos_versao_original
        ON anexos (anexo_original_id, criado_em);
    `,
  },
  {
    version: 10,
    descricao: 'Configuracao do Agente Local proprio do IA Service (URL/token/chave de criptografia) para acesso a fontes historicas via SQL SELECT-only. Nao le a config do agente do IA Command — mesmo servidor fisico do cliente, config logicamente separada (Etapa 0/1: bancos desacoplados).',
    sql: `
      CREATE TABLE IF NOT EXISTS agente_local_config (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id         INTEGER NOT NULL UNIQUE,
        url                TEXT DEFAULT NULL,
        token_enc          TEXT DEFAULT NULL,
        crypto_key_enc     TEXT DEFAULT NULL,
        crypto_ativo       INTEGER NOT NULL DEFAULT 0,
        ultimo_teste_em    TEXT DEFAULT NULL,
        ultimo_teste_ok    INTEGER DEFAULT NULL,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );
    `,
  },
  {
    version: 11,
    descricao: 'Fontes historicas configuradas (conexoes de dados externas, ex. SQL Server SoftExpert) — uma empresa pode ter mais de uma fonte no futuro (ProtheusAdapter, ServiceNowAdapter etc), por isso tabela propria em vez de campo unico em agente_local_config.',
    sql: `
      CREATE TABLE IF NOT EXISTS fontes_historicas (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        connection_key     TEXT NOT NULL,
        nome               TEXT NOT NULL,
        sistema_origem     TEXT NOT NULL,
        adapter            TEXT NOT NULL,
        db_host            TEXT DEFAULT NULL,
        db_port            TEXT DEFAULT NULL,
        db_name            TEXT DEFAULT NULL,
        db_user            TEXT DEFAULT NULL,
        db_pass_enc        TEXT DEFAULT NULL,
        db_driver          TEXT DEFAULT NULL,
        ativo              INTEGER NOT NULL DEFAULT 1,
        sincronizada_agente_em TEXT DEFAULT NULL,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_fontes_historicas_empresa_key
        ON fontes_historicas (empresa_id, connection_key);
    `,
  },
  {
    version: 12,
    descricao: 'Controle de importacoes historicas (full/incremental) — progresso, checkpoint para retomada, contadores.',
    sql: `
      CREATE TABLE IF NOT EXISTS importacoes (
        id                     TEXT PRIMARY KEY,
        empresa_id             INTEGER NOT NULL,
        fonte_id               TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        tipo                   TEXT NOT NULL DEFAULT 'full',
        status                 TEXT NOT NULL DEFAULT 'pendente',
        periodo_inicio         TEXT DEFAULT NULL,
        periodo_fim            TEXT DEFAULT NULL,
        checkpoint_json        TEXT DEFAULT NULL,
        registros_lidos        INTEGER NOT NULL DEFAULT 0,
        registros_inseridos    INTEGER NOT NULL DEFAULT 0,
        registros_atualizados  INTEGER NOT NULL DEFAULT 0,
        registros_ignorados    INTEGER NOT NULL DEFAULT 0,
        registros_erro         INTEGER NOT NULL DEFAULT 0,
        posicionamentos_lidos  INTEGER NOT NULL DEFAULT 0,
        posicionamentos_inseridos INTEGER NOT NULL DEFAULT 0,
        posicionamentos_atualizados INTEGER NOT NULL DEFAULT 0,
        mensagem_erro          TEXT DEFAULT NULL,
        inicio_em              TEXT DEFAULT NULL,
        termino_em             TEXT DEFAULT NULL,
        criado_em              TEXT NOT NULL,
        atualizado_em          TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_importacoes_empresa
        ON importacoes (empresa_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_importacoes_fonte_status
        ON importacoes (fonte_id, status);
    `,
  },
  {
    version: 13,
    descricao: 'RAW da importacao: preserva o registro COMPLETO recebido da origem (SQL Server), antes de qualquer normalizacao/selecao de campos. Nunca descartado.',
    sql: `
      CREATE TABLE IF NOT EXISTS raw_import (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        fonte_id           TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        sistema_origem     TEXT NOT NULL,
        tabela_origem      TEXT NOT NULL,
        oid_origem         TEXT NOT NULL,
        dados_json         TEXT NOT NULL,
        hash_conteudo      TEXT NOT NULL,
        importacao_id      TEXT DEFAULT NULL REFERENCES importacoes(id) ON DELETE SET NULL,
        importado_em       TEXT NOT NULL
      );

      -- Idempotencia do RAW: mesmo registro de origem (empresa+fonte+tabela+oid)
      -- nunca duplica — reimportar so grava se o hash mudou (ver services).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_raw_import_origem
        ON raw_import (empresa_id, fonte_id, tabela_origem, oid_origem);

      CREATE INDEX IF NOT EXISTS idx_svc_raw_import_hash
        ON raw_import (empresa_id, tabela_origem, hash_conteudo);
    `,
  },
  {
    version: 14,
    descricao: 'Clientes, usuarios de clientes e tecnicos — entidades normalizadas da base historica. CNPJ normalizado (so digitos) e UNIQUE por empresa (tenant do IA Service), nao globalmente — dois tenants diferentes nunca compartilham o mesmo registro de cliente mesmo com CNPJ identico.',
    sql: `
      CREATE TABLE IF NOT EXISTS clientes (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        cnpj               TEXT NOT NULL,
        nome               TEXT DEFAULT NULL,
        nome_fantasia      TEXT DEFAULT NULL,
        ativo              INTEGER NOT NULL DEFAULT 1,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_clientes_empresa_cnpj
        ON clientes (empresa_id, cnpj);

      CREATE TABLE IF NOT EXISTS usuarios_cliente (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        cliente_id         TEXT NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
        sistema_origem     TEXT NOT NULL,
        id_origem          TEXT DEFAULT NULL,
        identificador      TEXT DEFAULT NULL,
        nome               TEXT DEFAULT NULL,
        email              TEXT DEFAULT NULL,
        telefone           TEXT DEFAULT NULL,
        ativo              INTEGER NOT NULL DEFAULT 1,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );

      -- Chave natural do usuario de cliente: (empresa, sistema_origem, id_origem) —
      -- evita colisao entre usuarios de clientes diferentes ou origens diferentes
      -- que reutilizem numeracao interna (CDUSER do SoftExpert nao e globalmente unico).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_usuarios_cliente_origem
        ON usuarios_cliente (empresa_id, sistema_origem, id_origem)
        WHERE id_origem IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_usuarios_cliente_cliente
        ON usuarios_cliente (cliente_id);

      CREATE TABLE IF NOT EXISTS tecnicos (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        sistema_origem     TEXT NOT NULL,
        id_origem          TEXT NOT NULL,
        nome               TEXT DEFAULT NULL,
        email              TEXT DEFAULT NULL,
        ativo              INTEGER NOT NULL DEFAULT 1,
        criado_em          TEXT NOT NULL,
        atualizado_em      TEXT NOT NULL
      );

      -- Tecnico e identificado por (empresa, sistema_origem, id_origem) — CDUSERANA
      -- do SoftExpert, escopado por empresa/origem para evitar colisao entre fontes.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_tecnicos_origem
        ON tecnicos (empresa_id, sistema_origem, id_origem);
    `,
  },
  {
    version: 15,
    descricao: 'Chamados e posicionamentos — entidades centrais da base historica, normalizadas a partir do RAW (DYNITSM/DYNITSMGRIDREGISTR). Responsavel ATUAL do chamado (tecnico_responsavel_id) e tecnico que fez um posicionamento especifico (posicionamentos.tecnico_id) sao conceitos distintos e nunca fundidos.',
    sql: `
      CREATE TABLE IF NOT EXISTS chamados (
        id                     TEXT PRIMARY KEY,
        empresa_id             INTEGER NOT NULL,
        fonte_id               TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        sistema_origem         TEXT NOT NULL,
        oid_origem             TEXT NOT NULL,
        numero                 TEXT NOT NULL,
        cliente_id             TEXT DEFAULT NULL REFERENCES clientes(id) ON DELETE SET NULL,
        solicitante_id         TEXT DEFAULT NULL REFERENCES usuarios_cliente(id) ON DELETE SET NULL,
        tecnico_responsavel_id TEXT DEFAULT NULL REFERENCES tecnicos(id) ON DELETE SET NULL,
        data_abertura          TEXT DEFAULT NULL,

        produto                TEXT DEFAULT NULL,
        familia                TEXT DEFAULT NULL,
        modulo                 TEXT DEFAULT NULL,
        servico                TEXT DEFAULT NULL,
        tipo_chamado           TEXT DEFAULT NULL,
        tipo_chamado_se        TEXT DEFAULT NULL,
        tipo_chamado_final     TEXT DEFAULT NULL,
        natureza               TEXT DEFAULT NULL,
        nivel                  TEXT DEFAULT NULL,

        titulo                 TEXT DEFAULT NULL,
        assunto                TEXT DEFAULT NULL,
        breve_descricao        TEXT DEFAULT NULL,
        descricao              TEXT DEFAULT NULL,
        informacoes_adicionais TEXT DEFAULT NULL,
        observacoes            TEXT DEFAULT NULL,

        sla                    TEXT DEFAULT NULL,
        sla_horas              REAL DEFAULT NULL,
        sla_status             TEXT DEFAULT NULL,
        sla_status_final       TEXT DEFAULT NULL,
        sla_inicial            TEXT DEFAULT NULL,
        sla_anterior           TEXT DEFAULT NULL,

        solucao_aplicada       TEXT DEFAULT NULL,
        avaliacao              TEXT DEFAULT NULL,
        total_horas            REAL DEFAULT NULL,

        chamado_referencia     TEXT DEFAULT NULL,

        hash_conteudo          TEXT DEFAULT NULL,
        precisa_indexacao      INTEGER NOT NULL DEFAULT 1,
        indexado_em            TEXT DEFAULT NULL,

        atualizado_origem_em   TEXT DEFAULT NULL,
        criado_em              TEXT NOT NULL,
        atualizado_em          TEXT NOT NULL
      );

      -- Idempotencia do chamado: (empresa, fonte, oid_origem) — OID e o identificador
      -- tecnico estavel da origem (nunca IDPROCESS sozinho, que e so o numero funcional).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_chamados_origem
        ON chamados (empresa_id, fonte_id, oid_origem);

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_numero
        ON chamados (empresa_id, numero);

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_cliente
        ON chamados (cliente_id, data_abertura);

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_classificacao
        ON chamados (empresa_id, produto, familia, modulo);

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_precisa_indexacao
        ON chamados (empresa_id, precisa_indexacao);

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_data_abertura
        ON chamados (empresa_id, data_abertura);

      CREATE TABLE IF NOT EXISTS posicionamentos (
        id                     TEXT PRIMARY KEY,
        empresa_id             INTEGER NOT NULL,
        fonte_id               TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        oid_origem             TEXT NOT NULL,
        chamado_id             TEXT NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
        data_posicionamento    TEXT DEFAULT NULL,

        tecnico_id             TEXT DEFAULT NULL REFERENCES tecnicos(id) ON DELETE SET NULL,
        tecnico_nome_origem    TEXT DEFAULT NULL,
        usuario_cliente_id     TEXT DEFAULT NULL REFERENCES usuarios_cliente(id) ON DELETE SET NULL,

        situacao               TEXT DEFAULT NULL,
        tipo                   TEXT DEFAULT NULL,
        motivo                 TEXT DEFAULT NULL,

        assunto                TEXT DEFAULT NULL,
        descricao              TEXT DEFAULT NULL,
        resultado              TEXT DEFAULT NULL,

        hora_inicio            TEXT DEFAULT NULL,
        hora_fim               TEXT DEFAULT NULL,
        hora_intervalo         TEXT DEFAULT NULL,
        total_horas            REAL DEFAULT NULL,

        aguardando_retorno     INTEGER DEFAULT NULL,

        oid_arquivo1           TEXT DEFAULT NULL,
        oid_arquivo2           TEXT DEFAULT NULL,

        hash_conteudo          TEXT DEFAULT NULL,

        criado_em              TEXT NOT NULL,
        atualizado_em          TEXT NOT NULL
      );

      -- Idempotencia do posicionamento: (empresa, fonte, oid_origem) — OID de
      -- DYNITSMGRIDREGISTR e estavel e unico por origem.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_posicionamentos_origem
        ON posicionamentos (empresa_id, fonte_id, oid_origem);

      CREATE INDEX IF NOT EXISTS idx_svc_posicionamentos_chamado
        ON posicionamentos (chamado_id, data_posicionamento);

      CREATE INDEX IF NOT EXISTS idx_svc_posicionamentos_tecnico
        ON posicionamentos (tecnico_id, data_posicionamento);
    `,
  },
  {
    version: 16,
    descricao: 'Inconsistencias de importacao (dados suspeitos identificados sem alterar o RAW original) — ex. CNPJ invalido/ausente, chamado sem solicitante, posicionamento sem tecnico.',
    sql: `
      CREATE TABLE IF NOT EXISTS importacao_inconsistencias (
        id                 TEXT PRIMARY KEY,
        empresa_id         INTEGER NOT NULL,
        importacao_id      TEXT NOT NULL REFERENCES importacoes(id) ON DELETE CASCADE,
        tipo_entidade      TEXT NOT NULL,
        oid_origem         TEXT DEFAULT NULL,
        tipo_inconsistencia TEXT NOT NULL,
        detalhe            TEXT DEFAULT NULL,
        criado_em          TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_importacao_inconsistencias_importacao
        ON importacao_inconsistencias (importacao_id, tipo_inconsistencia);
    `,
  },
  {
    version: 17,
    descricao: 'Telefone em consultores — dado de identificacao cruzada (ex.: futuro canal WhatsApp), NAO mecanismo de login. Login continua exclusivamente via IA HUB (window._iahubUser), conforme decisao ja registrada em consultor-service.js.',
    sql: `
      ALTER TABLE consultores ADD COLUMN telefone TEXT DEFAULT NULL;
    `,
  },
  {
    version: 18,
    descricao: 'Status de encerramento do chamado (Pendente/Andamento/Encerrado) — calculado na origem via JOIN com WFPROCESS (formula e tabela fornecidas pelo usuario, validadas contra dados reais em 2026-09). Usado pela fila do radar para excluir chamados ja encerrados.',
    sql: `
      ALTER TABLE chamados ADD COLUMN status_encerramento TEXT DEFAULT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_status_encerramento
        ON chamados (empresa_id, status_encerramento);
    `,
  },
  {
    version: 19,
    descricao: 'SLA_PRAZO do chamado (Em dia/Proxima do vencimento/Em atraso) — calculo DINAMICO via WFPROCESS (formula fornecida pelo usuario, validada contra dados reais em 2026-09). Distinto de sla_status_final (que e o desfecho historico de como o chamado foi encerrado, nao seu prazo atual). Usado pela fila do radar para filtrar em_atraso/em_dia/todos.',
    sql: `
      ALTER TABLE chamados ADD COLUMN sla_prazo TEXT DEFAULT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_sla_prazo
        ON chamados (empresa_id, sla_prazo);
    `,
  },
  {
    version: 20,
    descricao: 'Preferencias da tela Radar de Chamados por empresa (ex.: intervalo de auto-refresh) — antes so em localStorage do navegador (por dispositivo), agora compartilhado entre qualquer analista que abrir a tela.',
    sql: `
      CREATE TABLE IF NOT EXISTS radar_config (
        id                        INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id                INTEGER NOT NULL UNIQUE,
        auto_refresh_segundos     INTEGER NOT NULL DEFAULT 60,
        criado_em                 TEXT NOT NULL,
        atualizado_em             TEXT NOT NULL
      );
    `,
  },
  {
    version: 21,
    descricao: 'Login externo por telefone/WhatsApp (canal alternativo ao login do IA HUB) — challenge de OTP e sessao externa, mesmo padrao de protheus_web_login_challenges/protheus_chat_tokens do IA Command (codigo/token nunca em texto plano, so hash). O envio do codigo reaproveita o WhatsApp ja configurado no IA Command via rota server-to-server protegida por segredo compartilhado (env var, sem tabela nova em nenhum dos dois sistemas).',
    sql: `
      CREATE TABLE IF NOT EXISTS svc_login_challenges (
        id            TEXT PRIMARY KEY,
        empresa_id    INTEGER NOT NULL,
        telefone      TEXT NOT NULL,
        codigo_hash   TEXT NOT NULL,
        tentativas    INTEGER NOT NULL DEFAULT 0,
        expira_em     TEXT NOT NULL,
        usado_em      TEXT DEFAULT NULL,
        ip            TEXT DEFAULT NULL,
        user_agent    TEXT DEFAULT NULL,
        criado_em     TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_login_challenges_telefone
        ON svc_login_challenges (empresa_id, telefone, expira_em);

      CREATE TABLE IF NOT EXISTS svc_sessoes_externas (
        id                TEXT PRIMARY KEY,
        empresa_id        INTEGER NOT NULL,
        consultor_id      TEXT NOT NULL REFERENCES consultores(id) ON DELETE CASCADE,
        token_hash        TEXT NOT NULL UNIQUE,
        expira_em         TEXT NOT NULL,
        criado_em         TEXT NOT NULL,
        ultimo_acesso_em  TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_sessoes_externas_expira
        ON svc_sessoes_externas (expira_em);
    `,
  },
  {
    version: 22,
    descricao: 'Preserva o texto categorico real de AGUARDANRETORNO (DYNITSMGRIDREGISTR) em posicionamentos.situacao_retorno — o campo aguardando_retorno (booleano, so distingue ATENDENTE de "nao ATENDENTE") colapsava valores distintos como RETORNO - CLIENTE em false, perdendo a informacao de quem exatamente o chamado esta aguardando (pedido do usuario, 2026-09: exibir isso no cabecalho do chat).',
    sql: `
      ALTER TABLE posicionamentos ADD COLUMN situacao_retorno TEXT DEFAULT NULL;
    `,
  },
  {
    version: 23,
    descricao: 'Preferencia por consultor: pre-analise automatica da IA ao abrir um chamado no Radar (pedido do usuario, 2026-09) — ate aqui a pre-analise so disparava no momento da IMPORTACAO (primeiro posicionamento com aguardando_retorno=true). Agora cada consultor escolhe se, ao SELECIONAR um chamado ainda sem atendimento, a IA ja analisa sozinha ou so responde quando ele perguntar. Default 1 (automatica) preserva o comportamento que ja existia para quem nao mexer na config.',
    sql: `
      ALTER TABLE consultores ADD COLUMN pre_analise_automatica INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    version: 24,
    descricao: 'Login externo por TELEFONE puro (pedido do usuario, 2026-09): remove a exigencia de escolher a empresa antes de digitar o telefone (URL /entrar-servico/:empresaSlug) — mesmo telefone pode ter consultor cadastrado em mais de uma empresa (ex. J2A e C3I), e o sistema passa a descobrir isso sozinho e permitir trocar de empresa dentro do chat ja logado, igual ja funciona no IA Command (resolverEmpresaDoCanal). svc_login_challenges recriada com empresa_id NULLABLE (challenge agora e por telefone, a empresa so e definida na escolha apos verificar o codigo) — seguro derrubar a tabela antiga: guarda so codigos de OTP com TTL de minutos, nenhum challenge sobrevive a um deploy.',
    sql: `
      DROP TABLE IF EXISTS svc_login_challenges;

      CREATE TABLE svc_login_challenges (
        id            TEXT PRIMARY KEY,
        telefone      TEXT NOT NULL,
        codigo_hash   TEXT NOT NULL,
        tentativas    INTEGER NOT NULL DEFAULT 0,
        expira_em     TEXT NOT NULL,
        usado_em      TEXT DEFAULT NULL,
        ip            TEXT DEFAULT NULL,
        user_agent    TEXT DEFAULT NULL,
        criado_em     TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_login_challenges_telefone
        ON svc_login_challenges (telefone, expira_em);
    `,
  },
  {
    version: 25,
    descricao: 'usuario_id_iahub em consultores deixa de ser obrigatorio (pedido explicito do usuario, 2026-09, reverte a decisao documentada na migration v17): o unico caminho de acesso ao Radar hoje e por telefone (login externo, resolve tudo via consultores.id/telefone, nunca usuario_id_iahub) — a intencao e cadastrar consultores como "analista com telefone", sem precisar criar/vincular um usuario de login do IA HUB para cada um. usuario_id_iahub continua existindo (usuarios ja vinculados nao perdem o vinculo) mas vira opcional — SQLite nao suporta ALTER COLUMN DROP NOT NULL, entao recria a tabela preservando id (nunca muda, FKs de atendimentos/svc_sessoes_externas continuam integras) e todos os dados existentes.',
    sql: `
      CREATE TABLE consultores_novo (
        id                       TEXT PRIMARY KEY,
        usuario_id_iahub         INTEGER DEFAULT NULL,
        empresa_id               INTEGER NOT NULL,
        id_softexpert            TEXT DEFAULT NULL,
        telefone                 TEXT DEFAULT NULL,
        ativo                    INTEGER NOT NULL DEFAULT 1,
        pre_analise_automatica   INTEGER NOT NULL DEFAULT 1,
        criado_em                TEXT NOT NULL,
        atualizado_em            TEXT NOT NULL
      );

      INSERT INTO consultores_novo (id, usuario_id_iahub, empresa_id, id_softexpert, telefone, ativo, pre_analise_automatica, criado_em, atualizado_em)
        SELECT id, usuario_id_iahub, empresa_id, id_softexpert, telefone, ativo, pre_analise_automatica, criado_em, atualizado_em FROM consultores;

      DROP TABLE consultores;
      ALTER TABLE consultores_novo RENAME TO consultores;

      -- Antes era UNIQUE(usuario_id_iahub, empresa_id) — com o campo agora
      -- opcional, um indice unico normal trataria multiplos NULL como
      -- nao-colidentes (comportamento correto: N consultores sem usuario
      -- vinculado na mesma empresa devem poder coexistir), mas o filtro
      -- WHERE explicito deixa essa intencao inequivoca e evita qualquer
      -- ambiguidade de comportamento entre versoes do SQLite.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_consultores_usuario_empresa
        ON consultores (usuario_id_iahub, empresa_id)
        WHERE usuario_id_iahub IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_consultores_empresa_ativo
        ON consultores (empresa_id, ativo);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_consultores_softexpert
        ON consultores (empresa_id, id_softexpert)
        WHERE id_softexpert IS NOT NULL;
    `,
  },
  {
    version: 26,
    descricao: 'Apelido de URL configuravel por empresa para o login externo (/entrar-servico/:apelido) — pedido explicito do usuario, 2026-09, mesmo padrao ja usado no IA Command (protheus_web_login_path em ai_config, configurado na propria tela de Configuracao de IA). O login continua funcionando SEM apelido (so por telefone, /entrar-servico) — o apelido e so um atalho de conveniencia/identidade visual por empresa (ex. /entrar-servico/j2a), nunca restringe nem substitui a resolucao por telefone que ja existe (um consultor multiempresa continua podendo trocar de empresa dentro do chat independente de qual apelido usou para entrar).',
    sql: `
      ALTER TABLE ai_config ADD COLUMN login_externo_apelido TEXT DEFAULT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_ai_config_login_externo_apelido
        ON ai_config (login_externo_apelido)
        WHERE login_externo_apelido IS NOT NULL;
    `,
  },
  {
    version: 27,
    descricao: 'Modelo especifico por provedor de IA (pedido do usuario, 2026-09, mesmo padrao do IA Command) — defaults iguais aos ja hardcoded em ai-provider-client.js/PROVIDER_CONFIGS, entao quem nunca mexer no campo continua com o comportamento identico ao de hoje. IMPORTANTE: diferente do IA Command (onde o campo e salvo mas 3 dos 5 provedores nunca sao de fato aplicados nas chamadas de producao, falha real encontrada em intent-service.js), aqui os 4 provedores respeitam o modelo escolhido — ver ai-config-service.resolverKeysEOrdem e ai-provider-client.chamarIA.',
    sql: `
      ALTER TABLE ai_config ADD COLUMN groq_modelo TEXT DEFAULT 'openai/gpt-oss-20b';
      ALTER TABLE ai_config ADD COLUMN openai_modelo TEXT DEFAULT 'gpt-4o-mini';
      ALTER TABLE ai_config ADD COLUMN claude_modelo TEXT DEFAULT 'claude-haiku-4-5-20251001';
      ALTER TABLE ai_config ADD COLUMN gemini_modelo TEXT DEFAULT 'gemini-3.5-flash';
    `,
  },
  {
    version: 28,
    descricao: 'Metadados de origem nas mensagens do Radar para reconstruir o historico importado do SoftExpert como conversa WhatsApp (abertura + um posicionamento por mensagem), sem apagar mensagens manuais do analista nem respostas da IA.',
    sql: `
      ALTER TABLE mensagens ADD COLUMN origem_sistema TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN origem_referencia TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN origem_data TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN origem_autor TEXT DEFAULT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_mensagens_origem
        ON mensagens (empresa_id, atendimento_id, origem_sistema, origem_referencia);
    `,
  },
  {
    version: 29,
    descricao: 'Data/hora prevista de conclusao do chamado (SLA_DATA_PREV_FIM) — formula fornecida pelo usuario, 2026-09: DATEADD(minute, WFPROCESS.NRTIMEESTFINISH, WFPROCESS.DTESTIMATEDFINISH). Distinto de sla_prazo (categorico, dinamico) — e uma data/hora fixa calculada no momento da importacao. Usado na aba Detalhes do Chamado e na grid de Risco SLA.',
    sql: `
      ALTER TABLE chamados ADD COLUMN sla_data_prev_fim TEXT DEFAULT NULL;

      CREATE INDEX IF NOT EXISTS idx_svc_chamados_sla_data_prev_fim
        ON chamados (empresa_id, sla_data_prev_fim);
    `,
  },
  {
    version: 30,
    descricao: 'Dados de Kanban do chamado (IDKANBAN/KEYKANBAN/ATRIBUTOSKANBAN/DATAINICIOKANBA de DYNITSM) — pedido do usuario, 2026-09: indica que uma atividade de desenvolvimento/codificacao foi gerada para o chamado. Exibido em grupo proprio na aba Detalhes do Chamado, so quando kanban_id existe.',
    sql: `
      ALTER TABLE chamados ADD COLUMN kanban_id TEXT DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN kanban_key TEXT DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN kanban_atributos TEXT DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN kanban_data_inicio TEXT DEFAULT NULL;
    `,
  },
  {
    version: 31,
    descricao: 'Campos de duracao do chamado vindos da view ITSM_CHAMADOS (dias uteis por fase do atendimento) — formulas fornecidas pelo usuario, 2026-09, todas baseadas em DBO.FN_SE_ITSM_DIASUTEIS(IDPROCESS, 12, lista-de-atividades). dias_dur/hr_dur = duracao total (hr_dur = dias_dur * 8, ja calculado na origem). Os demais sao a mesma duracao total fatiada por quem estava com o chamado: sup (suporte, sem FSW), fsw (desenvolvimento), dist (distribuidor/dono do produto), cli (cliente) e ticli (tecnologia do cliente, subconjunto de cli). Adicionados como campos extras — NAO substituem sla_data_prev_fim nem sla_prazo, que continuam vindo do JOIN com WFPROCESS.',
    sql: `
      ALTER TABLE chamados ADD COLUMN dias_dur INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN hr_dur INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN dias_dur_sup INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN dias_dur_fsw INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN dias_dur_dist INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN dias_dur_cli INTEGER DEFAULT NULL;
      ALTER TABLE chamados ADD COLUMN dias_dur_ticli INTEGER DEFAULT NULL;
    `,
  },
  {
    version: 32,
    descricao: 'Auditoria da investigacao IA: manifesto de evidencias, contexto selecionado, pesquisa, usage, fallback e quality gate por resposta sem duplicar binarios/anexos.',
    sql: `
      CREATE TABLE IF NOT EXISTS investigacao_execucoes (
        id                         TEXT PRIMARY KEY,
        empresa_id                 INTEGER NOT NULL,
        atendimento_id             TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        mensagem_id                TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL,
        mensagem_usuario_id        TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL,
        provider                   TEXT DEFAULT NULL,
        model                      TEXT DEFAULT NULL,
        status                     TEXT NOT NULL DEFAULT 'concluido',
        manifesto_json             TEXT DEFAULT NULL,
        contexto_json              TEXT DEFAULT NULL,
        pesquisa_json              TEXT DEFAULT NULL,
        quality_gate_json          TEXT DEFAULT NULL,
        usage_json                 TEXT DEFAULT NULL,
        tentativas_json            TEXT DEFAULT NULL,
        tokens_estimados_prompt    INTEGER DEFAULT NULL,
        tokens_estimados_resposta  INTEGER DEFAULT NULL,
        prompt_chars               INTEGER DEFAULT NULL,
        resposta_chars             INTEGER DEFAULT NULL,
        resposta_truncada          INTEGER NOT NULL DEFAULT 0,
        latencia_ms                INTEGER DEFAULT NULL,
        retry_de_quality_gate      INTEGER NOT NULL DEFAULT 0,
        criado_em                  TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_execucoes_atendimento
        ON investigacao_execucoes (empresa_id, atendimento_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_execucoes_mensagem
        ON investigacao_execucoes (empresa_id, mensagem_id);
    `,
  },
  {
    version: 33,
    descricao: 'Dossie tecnico persistente minimo do atendimento: estado atual, itens estruturados e relacoes de proveniencia da investigacao.',
    sql: `
      CREATE TABLE IF NOT EXISTS investigacao_dossies (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'INVESTIGANDO',
        problema_atual TEXT,
        resumo_estado TEXT,
        diagnostico_atual TEXT,
        causa_raiz TEXT,
        solucao_proposta TEXT,
        solucao_aplicada TEXT,
        resultado_validacao TEXT,
        nivel_confianca TEXT,
        perguntas_pendentes_json TEXT,
        pendencias_json TEXT,
        fontes_usadas_json TEXT,
        chamados_historicos_usados_json TEXT,
        versao INTEGER NOT NULL DEFAULT 1,
        stale INTEGER NOT NULL DEFAULT 0,
        atualizado_por_mensagem_id TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
        atualizado_por_execucao_id TEXT REFERENCES investigacao_execucoes(id) ON DELETE SET NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, atendimento_id)
      );

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_dossies_atendimento
        ON investigacao_dossies (empresa_id, atendimento_id);

      CREATE TABLE IF NOT EXISTS investigacao_itens (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        dossie_id TEXT NOT NULL REFERENCES investigacao_dossies(id) ON DELETE CASCADE,
        tipo TEXT NOT NULL,
        codigo TEXT NOT NULL,
        titulo TEXT,
        descricao TEXT NOT NULL,
        status TEXT NOT NULL,
        confianca TEXT,
        dados_json TEXT,
        ordem INTEGER NOT NULL,
        criado_por_mensagem_id TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
        atualizado_por_mensagem_id TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
        criado_por_execucao_id TEXT REFERENCES investigacao_execucoes(id) ON DELETE SET NULL,
        atualizado_por_execucao_id TEXT REFERENCES investigacao_execucoes(id) ON DELETE SET NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, atendimento_id, tipo, codigo)
      );

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_itens_dossie
        ON investigacao_itens (empresa_id, dossie_id, ordem);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_itens_tipo
        ON investigacao_itens (empresa_id, atendimento_id, tipo, ordem);

      CREATE TABLE IF NOT EXISTS investigacao_item_relacoes (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL REFERENCES investigacao_itens(id) ON DELETE CASCADE,
        alvo_tipo TEXT NOT NULL,
        alvo_id TEXT NOT NULL,
        papel TEXT NOT NULL,
        detalhe_json TEXT,
        criado_em TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_relacoes_item
        ON investigacao_item_relacoes (empresa_id, item_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_relacoes_alvo
        ON investigacao_item_relacoes (empresa_id, atendimento_id, alvo_tipo, alvo_id);
    `,
  },
  {
    version: 34,
    descricao: 'Atualizacao semantica estruturada do dossie tecnico: auditoria, idempotencia e rastreio de propostas aceitas/rejeitadas por turno.',
    sql: `
      CREATE TABLE IF NOT EXISTS investigacao_dossie_atualizacoes (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        dossie_id TEXT NOT NULL REFERENCES investigacao_dossies(id) ON DELETE CASCADE,
        mensagem_usuario_id TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL,
        mensagem_assistente_id TEXT DEFAULT NULL REFERENCES mensagens(id) ON DELETE SET NULL,
        execucao_id TEXT DEFAULT NULL REFERENCES investigacao_execucoes(id) ON DELETE SET NULL,
        idempotency_key TEXT NOT NULL,
        provider TEXT DEFAULT NULL,
        model TEXT DEFAULT NULL,
        status TEXT NOT NULL,
        interpretacao_json TEXT DEFAULT NULL,
        proposta_json TEXT DEFAULT NULL,
        estado_anterior_json TEXT DEFAULT NULL,
        alteracoes_aceitas_json TEXT DEFAULT NULL,
        alteracoes_rejeitadas_json TEXT DEFAULT NULL,
        erro TEXT DEFAULT NULL,
        usage_json TEXT DEFAULT NULL,
        tentativas_json TEXT DEFAULT NULL,
        latencia_ms INTEGER DEFAULT NULL,
        criado_em TEXT NOT NULL,
        UNIQUE (empresa_id, atendimento_id, idempotency_key)
      );

      CREATE INDEX IF NOT EXISTS idx_svc_dossie_atualizacoes_atendimento
        ON investigacao_dossie_atualizacoes (empresa_id, atendimento_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_dossie_atualizacoes_execucao
        ON investigacao_dossie_atualizacoes (empresa_id, execucao_id);
    `,
  },
  {
    version: 35,
    descricao: 'Telefone passa a ser unico por empresa em consultores (regra de negocio explicita do usuario, 2026-10: "o numero nao pode existir mais de uma vez por empresa"). Achado real em producao: upsertConsultorPlatform() buscava consultor existente so por id/id_softexpert, nunca por telefone — quando a importacao da Platform criava um registro novo para uma pessoa que ja tinha um consultor pre-Platform com id_softexpert diferente, o upsert tentava gravar usuario_id_iahub no registro novo e colidia com UNIQUE(usuario_id_iahub, empresa_id) do registro antigo, quebrando o login por telefone com uma mensagem de erro generica e enganosa ("numero nao encontrado"). Antes de criar o indice unico, resolve automaticamente qualquer duplicidade remanescente: para cada (empresa_id, telefone) duplicado, mantem o registro de MAIOR rowid (o mais recente — SQLite atribui rowid crescente por ordem de insercao, e o registro da Platform e sempre inserido depois do legado), repontando atendimentos/svc_sessoes_externas dos demais para ele antes de remove-los. Nenhum historico e perdido.',
    sql: `
      UPDATE atendimentos
         SET consultor_id = (
           SELECT c.id FROM consultores c
            JOIN consultores velho ON velho.id = atendimentos.consultor_id
            WHERE c.empresa_id = velho.empresa_id AND c.telefone = velho.telefone
            ORDER BY c.rowid DESC LIMIT 1
         )
       WHERE consultor_id IN (
         SELECT velho.id FROM consultores velho
          WHERE velho.telefone IS NOT NULL
            AND velho.rowid < (
              SELECT MAX(c2.rowid) FROM consultores c2
               WHERE c2.empresa_id = velho.empresa_id AND c2.telefone = velho.telefone
            )
       );

      UPDATE svc_sessoes_externas
         SET consultor_id = (
           SELECT c.id FROM consultores c
            JOIN consultores velho ON velho.id = svc_sessoes_externas.consultor_id
            WHERE c.empresa_id = velho.empresa_id AND c.telefone = velho.telefone
            ORDER BY c.rowid DESC LIMIT 1
         )
       WHERE consultor_id IN (
         SELECT velho.id FROM consultores velho
          WHERE velho.telefone IS NOT NULL
            AND velho.rowid < (
              SELECT MAX(c2.rowid) FROM consultores c2
               WHERE c2.empresa_id = velho.empresa_id AND c2.telefone = velho.telefone
            )
       );

      DELETE FROM consultores
       WHERE telefone IS NOT NULL
         AND rowid < (
           SELECT MAX(c2.rowid) FROM consultores c2
            WHERE c2.empresa_id = consultores.empresa_id AND c2.telefone = consultores.telefone
         );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_consultores_empresa_telefone
        ON consultores (empresa_id, telefone)
        WHERE telefone IS NOT NULL;
    `,
  },
  {
    version: 36,
    descricao: 'Metadados de origem dos anexos sincronizados do SoftExpert para idempotencia por OID real do SEBLOB, evitando depender apenas do nome do arquivo.',
    sql: `
      ALTER TABLE anexos ADD COLUMN origem_sistema TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN origem_oid TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN origem_tipo TEXT DEFAULT NULL;
      ALTER TABLE anexos ADD COLUMN origem_referencia_oid TEXT DEFAULT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_anexos_origem
        ON anexos (empresa_id, atendimento_id, origem_sistema, origem_oid)
        WHERE origem_sistema IS NOT NULL AND origem_oid IS NOT NULL;
    `,
  },
  {
    version: 37,
    descricao: 'Indices dedicados (atendimento_id como 1a coluna) para o ON DELETE CASCADE de atendimentos — achado real 2026-10: "reimportar do zero" (5112 atendimentos) levou 334s porque o cascade usa so atendimento_id no predicado, e os indices existentes tem empresa_id como 1a coluna (inutilizavel por esse predicado), forcando SCAN completo de mensagens (29264 linhas) e anexos por atendimento apagado. Indices aditivos, nao substituem os existentes (que servem outras queries que de fato filtram por empresa_id primeiro).',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_svc_mensagens_cascade_atendimento
        ON mensagens (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_anexos_cascade_atendimento
        ON anexos (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_dossies_cascade_atendimento
        ON investigacao_dossies (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_itens_cascade_atendimento
        ON investigacao_itens (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_item_relacoes_cascade_atendimento
        ON investigacao_item_relacoes (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_dossie_atualizacoes_cascade_atendimento
        ON investigacao_dossie_atualizacoes (atendimento_id);

      CREATE INDEX IF NOT EXISTS idx_svc_investigacao_execucoes_cascade_atendimento
        ON investigacao_execucoes (atendimento_id);
    `,
  },
  {
    version: 38,
    descricao: 'Total esperado de registros da importacao (COUNT previo contra a origem, quando o adapter suporta) — pedido do usuario 2026-10: barra de progresso real na tela, nao so "lidos: N" crescendo sem saber quanto falta.',
    sql: `
      ALTER TABLE importacoes ADD COLUMN total_registros_esperado INTEGER DEFAULT NULL;
    `,
  },
  {
    version: 39,
    descricao: 'Campo AGUARDANDO consolidado do chamado (view ITSM_CHAMADOS), em chamados.aguardando_consolidado — achado real 2026-10: a UI mostrava "Aguardando retorno nao informado" (chamado #036475) usando posicionamentos.situacao_retorno (por POSICIONAMENTO individual, pode ficar vazio), enquanto ITSM_CHAMADOS.AGUARDANDO (campo do CHAMADO como um todo, atualizado a cada tramite) ja tinha "RETORNO - FORNECEDOR". Decisao explicita do usuario: essa view e a fonte consolidada oficial, deve substituir o uso de situacao_retorno onde quer que apareca.',
    sql: `
      ALTER TABLE chamados ADD COLUMN aguardando_consolidado TEXT DEFAULT NULL;
    `,
  },
  {
    version: 40,
    descricao: 'Total esperado de posicionamentos da importacao (COUNT previo contra a origem), espelhando total_registros_esperado (migration 38) que ja existia so para chamados — pedido do usuario 2026-10: tela mostrava "lidos: N" de posicionamentos crescendo sem total conhecido, so chamados tinham o "X de Y".',
    sql: `
      ALTER TABLE importacoes ADD COLUMN total_posicionamentos_esperado INTEGER DEFAULT NULL;
    `,
  },
  {
    version: 41,
    descricao: 'Fase 3 — Confirmacao das solucoes: tabela de eventos de validacao (append-only, nunca UPDATE/DELETE de evento anterior) vinculada a uma mensagem especifica do assistente (nao ao atendimento inteiro), com origem distinta entre confirmacao explicita do analista e evidencia externa do SoftExpert. Estado atual de uma orientacao = ultimo evento por mensagem_assistente_id (ORDER BY criado_em DESC LIMIT 1) — historico completo preservado por design, nunca se apaga um evento anterior. Tambem adiciona rastro de transicao de status_encerramento em chamados, necessario para detectar reabertura (Encerrado -> outro valor) sem SELECT extra no momento do upsert.',
    sql: `
      -- Eventos de validacao da orientacao da IA. Cada linha e um evento imutavel:
      -- uma nova confirmacao do analista ou uma nova evidencia externa do
      -- SoftExpert sobre o MESMO atendimento geram uma linha NOVA, nunca um
      -- UPDATE na linha anterior (secao 7/8 da especificacao da Fase 3: nunca
      -- apagar historico, permitir reavaliacao, preservar evidencias antigas).
      CREATE TABLE IF NOT EXISTS validacoes_solucao (
        id                    TEXT PRIMARY KEY,
        empresa_id            INTEGER NOT NULL,
        atendimento_id        TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        mensagem_assistente_id TEXT NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
        anexo_versao_id       TEXT DEFAULT NULL REFERENCES anexos(id) ON DELETE SET NULL,
        dossie_id             TEXT DEFAULT NULL REFERENCES investigacao_dossies(id) ON DELETE SET NULL,

        -- 'confirmacao_analista' = ação humana explícita via UI (seção 4).
        -- 'evidencia_externa'    = inferido do ciclo de vida do chamado no
        --                          SoftExpert (seção 5) — NUNCA confirmação.
        origem                TEXT NOT NULL,

        -- RESOLVEU | NAO_RESOLVEU | PARCIALMENTE | NAO_TESTADO (origem
        -- confirmacao_analista) ou EVIDENCIA_EXTERNA (origem evidencia_externa,
        -- resultado real desconhecido — so registra que ALGO aconteceu no
        -- chamado, nunca interpreta isso como sucesso/falha da IA).
        resultado             TEXT NOT NULL,

        comentario            TEXT DEFAULT NULL,

        -- Preenchido somente quando origem = evidencia_externa: de onde veio o
        -- sinal (ex. 'softexpert_status_encerramento',
        -- 'softexpert_reabertura') e o payload minimo que motivou o registro —
        -- nunca usado para inferir sucesso/falha automaticamente (secao 5).
        evidencia_fonte       TEXT DEFAULT NULL,
        evidencia_detalhe_json TEXT DEFAULT NULL,

        -- Idempotencia de eventos sincronizados (origem evidencia_externa):
        -- chave deterministica (ex. hash de chamado_id+status_encerramento+
        -- oid_origem), nunca aleatoria, para que uma re-sincronizacao do
        -- mesmo chamado nao duplique o mesmo evento de evidencia. NULL para
        -- origem confirmacao_analista (cada clique e um evento novo legitimo,
        -- nao ha nada a deduplicar).
        chave_idempotencia    TEXT DEFAULT NULL,

        usuario_id            INTEGER DEFAULT NULL,
        criado_em             TEXT NOT NULL
      );

      -- Consulta mais frequente: "estado atual de uma orientacao" = ultimo
      -- evento por mensagem_assistente_id. empresa_id primeiro (mesmo padrao
      -- de todo o schema) para isolamento multiempresa eficiente. NOTA: "ultimo"
      -- aqui e por PRECEDENCIA DE ORIGEM (confirmacao_analista > evidencia_externa),
      -- nao apenas por criado_em mais recente — um evento de evidencia_externa
      -- posterior NUNCA sobrescreve uma confirmacao_analista anterior na leitura
      -- do estado atual (ver validacao-solucao-service.js:obterEstadoAtual).
      -- Resolvido em JS, nao em SQL, para manter a regra legivel e testavel.
      CREATE INDEX IF NOT EXISTS idx_svc_validacoes_mensagem
        ON validacoes_solucao (empresa_id, mensagem_assistente_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_validacoes_atendimento
        ON validacoes_solucao (empresa_id, atendimento_id, criado_em);

      -- Idempotencia por empresa: mesma chave nunca gera 2 linhas (proteção
      -- contra sincronizacao repetida do SoftExpert, secao 7/11.13 da spec).
      CREATE UNIQUE INDEX IF NOT EXISTS idx_svc_validacoes_idempotencia
        ON validacoes_solucao (empresa_id, chave_idempotencia)
        WHERE chave_idempotencia IS NOT NULL;

      -- status_encerramento_anterior: capturado no momento do upsertChamado
      -- (chamado-repository.js ja le a linha 'existente' completa antes do
      -- UPDATE, sem SELECT extra) para permitir detectar reabertura
      -- (Encerrado -> Andamento/Pendente) na sincronizacao seguinte, sem
      -- precisar de uma tabela de historico de status completa.
      ALTER TABLE chamados ADD COLUMN status_encerramento_anterior TEXT DEFAULT NULL;
    `,
  },
  {
    version: 42,
    descricao: 'Avaliacao humana das respostas investigativas da IA (utilidade tecnica real, medida fora do motor). Append-only, mesmo padrao de validacoes_solucao (migration 41): nenhuma UPDATE/DELETE de evento anterior -- "atualizar a propria avaliacao" = INSERT de um evento novo. Diferente de validacoes_solucao (estado por mensagem inteira), aqui o "estado atual" e por (mensagem, usuario): cada consultor avalia de forma independente e podem coexistir N avaliacoes atuais distintas para a mesma mensagem. Motivacao: auditoria de causa-raiz do chamado #035988 (2026-10) mostrou que o Quality Gate aprova respostas sem avaliar profundidade investigativa, e que a amostra real de execucoes auditadas (6 no banco inteiro) e pequena demais para decidir qualquer correcao no motor -- esta tabela coleta dado real de uso para decidir com evidencia de volume, no futuro.',
    sql: `
      CREATE TABLE IF NOT EXISTS avaliacoes_investigacao (
        id                             TEXT PRIMARY KEY,
        empresa_id                     INTEGER NOT NULL,
        atendimento_id                 TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE CASCADE,
        mensagem_assistente_id         TEXT NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,

        -- Resolvido automaticamente pelo repository (SELECT ... WHERE
        -- mensagem_id = ? ORDER BY criado_em DESC LIMIT 1) -- nunca exigido
        -- do chamador. NULL quando a mensagem nao tem execucao auditada
        -- (ex. falha de provider antes do Quality Gate, caso do #035988).
        execucao_id                    TEXT DEFAULT NULL REFERENCES investigacao_execucoes(id) ON DELETE SET NULL,

        -- 5 criterios fixos, 0-5 cada. Colunas explicitas (nao JSON): dominio
        -- nunca varia por tipo de resposta, permite AVG/GROUP BY direto em
        -- SQL no relatorio agregado. Faixa validada no service (sem CHECK --
        -- nenhuma tabela do schema usa, mesmo padrao do enum "resultado" em
        -- validacoes_solucao).
        nota_compreensao_problema      INTEGER NOT NULL,
        nota_aproveitamento_evidencias INTEGER NOT NULL,
        nota_profundidade_tecnica      INTEGER NOT NULL,
        nota_orientacao_pratica        INTEGER NOT NULL,
        nota_confiabilidade_tecnica    INTEGER NOT NULL,

        observacoes                    TEXT DEFAULT NULL,

        -- Sinalizacao independente das 5 notas -- um erro critico pode
        -- coexistir com notas nao tao baixas (ex. a IA investigou bem mas
        -- citou um dado factualmente errado). Nunca escreve no dossie de
        -- investigacao (decisao explicita do usuario): fica so aqui e no
        -- relatorio agregado.
        erro_tecnico_critico           INTEGER NOT NULL DEFAULT 0,

        -- NUNCA NULL -- avaliacao e sempre evento humano explicito (decisao
        -- inegociavel do usuario), nunca inferido nem atribuido ao proprio
        -- modelo como substituto do consultor. Sempre req.session.user_id,
        -- nunca aceito do corpo da requisicao.
        usuario_id                     INTEGER NOT NULL,
        criado_em                      TEXT NOT NULL
      );

      -- Consulta mais frequente: estado atual de UM consultor para UMA
      -- mensagem ("minha avaliacao atual" no chat).
      CREATE INDEX IF NOT EXISTS idx_svc_avaliacoes_mensagem_usuario
        ON avaliacoes_investigacao (empresa_id, mensagem_assistente_id, usuario_id, criado_em);

      CREATE INDEX IF NOT EXISTS idx_svc_avaliacoes_atendimento
        ON avaliacoes_investigacao (empresa_id, atendimento_id, criado_em);

      -- Relatorio agregado cruza com investigacao_execucoes (provider/model/
      -- quality_gate_json) sem table scan.
      CREATE INDEX IF NOT EXISTS idx_svc_avaliacoes_execucao
        ON avaliacoes_investigacao (empresa_id, execucao_id);

      -- Mesmo padrao da migration 37: indice dedicado com atendimento_id
      -- como 1a coluna para o ON DELETE CASCADE de atendimentos nao forcar
      -- SCAN completo desta tabela.
      CREATE INDEX IF NOT EXISTS idx_svc_avaliacoes_cascade_atendimento
        ON avaliacoes_investigacao (atendimento_id);
    `,
  },
  {
    version: 43,
    descricao: 'Desambigua a origem de usuario_id em avaliacoes_investigacao -- motivada pela exposicao da Avaliacao Humana no canal externo (J2A/WhatsApp, 2026-10): req.svcConsultorExterno e um ID da tabela consultores, diferente de req.session.user_id (tabela usuarios do IAHub), e os dois numeros podem colidir (ex. usuario_id=5 do IAHub e consultor_id=5 externo seriam indistinguiveis sem este campo). Mesmo padrao ja usado em origem_sistema de mensagens/anexos.',
    sql: `
      ALTER TABLE avaliacoes_investigacao ADD COLUMN origem_identidade TEXT DEFAULT NULL;
    `,
  },
  {
    version: 44,
    descricao: 'Escolha PESSOAL de pre-analise automatica do consultor, separada do padrao vindo da Platform (2026-10): pre_analise_automatica passa a ser so o PADRAO copiado do cadastro da Platform a cada login; pre_analise_pessoal (NULL = segue o padrao, 0/1 = escolha do proprio analista no chat) nunca e sobrescrita pelo login nem pela sincronizacao. Valor efetivo = pessoal ?? padrao. Coluna aditiva, sem tocar no cadastro da Platform.',
    sql: `
      ALTER TABLE consultores ADD COLUMN pre_analise_pessoal INTEGER DEFAULT NULL;
    `,
  },
  {
    version: 45,
    descricao: 'Rastreabilidade e idempotência das tentativas de retorno ao SoftExpert, sem armazenar descrição ou arquivos.',
    sql: `
      CREATE TABLE retornos_softexpert (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        chamado_id TEXT NOT NULL,
        consultor_id TEXT NOT NULL,
        origem_identidade TEXT NOT NULL,
        usuario_id TEXT NOT NULL,
        chave_idempotencia TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        quantidade_anexos INTEGER NOT NULL,
        status_posicionamento TEXT NOT NULL,
        status_anexos TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        UNIQUE (empresa_id, consultor_id, chamado_id, chave_idempotencia)
      );
      CREATE INDEX idx_svc_retornos_chamado ON retornos_softexpert (empresa_id, chamado_id, criado_em);
    `,
  },
  {
    version: 46,
    descricao: 'Etapas independentes do retorno SoftExpert, recuperação sem duplicação e prova de OTP para sessões de escrita.',
    sql: `
      ALTER TABLE retornos_softexpert ADD COLUMN fonte_id TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN numero_chamado TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN posicionamento_chave TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN posicionamento_oid TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN status_historico TEXT NOT NULL DEFAULT 'desabilitado';
      ALTER TABLE retornos_softexpert ADD COLUMN sincronizacao_status TEXT NOT NULL DEFAULT 'pendente';
      ALTER TABLE retornos_softexpert ADD COLUMN contrato_hash TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN atualizado_em TEXT;
      ALTER TABLE retornos_softexpert ADD COLUMN em_processamento INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE retorno_softexpert_anexos (
        id TEXT PRIMARY KEY, retorno_id TEXT NOT NULL REFERENCES retornos_softexpert(id),
        indice INTEGER NOT NULL, arquivo_hash TEXT NOT NULL, nome TEXT NOT NULL,
        tamanho INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendente', registro_id TEXT,
        UNIQUE (retorno_id, indice)
      );
      CREATE TABLE retorno_softexpert_eventos (
        id TEXT PRIMARY KEY, retorno_id TEXT NOT NULL REFERENCES retornos_softexpert(id),
        etapa TEXT NOT NULL, status TEXT NOT NULL, criado_em TEXT NOT NULL
      );
      CREATE INDEX idx_retorno_eventos ON retorno_softexpert_eventos(retorno_id, criado_em);
      ALTER TABLE svc_sessoes_externas ADD COLUMN otp_verificado_em TEXT;
      CREATE TABLE svc_login_escolhas (
        token_hash TEXT PRIMARY KEY, telefone TEXT NOT NULL, expira_em TEXT NOT NULL,
        otp_verificado_em TEXT NOT NULL, usado_em TEXT
      );
    `,
  },
  {
    version: 47,
    descricao: 'Monitor de Acessos (2026-10): presença por sessão (chat J2A por telefone e rotinas internas do IA Service) alimentada por sinal periódico da tela, e trilha curta das telas visitadas. Nunca guarda texto digitado pelo usuário — só tela, ação e chamado.',
    sql: `
      CREATE TABLE svc_presenca (
        id                TEXT PRIMARY KEY,
        empresa_id        INTEGER NOT NULL,
        origem            TEXT NOT NULL CHECK (origem IN ('chat', 'interno')),
        sessao_ref        TEXT NOT NULL,
        consultor_id      TEXT,
        usuario_id_iahub  INTEGER,
        inicio_em         TEXT NOT NULL,
        ultimo_sinal_em   TEXT NOT NULL,
        segundos_ativos   INTEGER NOT NULL DEFAULT 0,
        tela              TEXT,
        acao              TEXT,
        chamado_id        TEXT,
        chamado_numero    TEXT
      );
      CREATE UNIQUE INDEX idx_svc_presenca_sessao ON svc_presenca (empresa_id, origem, sessao_ref);
      CREATE INDEX idx_svc_presenca_sinal ON svc_presenca (empresa_id, ultimo_sinal_em);
      CREATE TABLE svc_presenca_eventos (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        presenca_id     TEXT NOT NULL REFERENCES svc_presenca(id) ON DELETE CASCADE,
        tela            TEXT,
        acao            TEXT,
        chamado_numero  TEXT,
        criado_em       TEXT NOT NULL
      );
      CREATE INDEX idx_svc_presenca_eventos ON svc_presenca_eventos (presenca_id, criado_em);
    `,
  },
  {
    version: 48,
    descricao: 'Monitor de Acessos: registra quando a tela foi fechada (saiu_em). Achado na homologação (2026-10): fechar a aba ou sair do J2A deixava o usuário como "Online" até o próximo ciclo, porque só existia o sinal periódico. Um novo sinal visível limpa saiu_em (recarregar a página ou outra aba aberta na mesma sessão).',
    sql: `
      ALTER TABLE svc_presenca ADD COLUMN saiu_em TEXT;
    `,
  },
  {
    version: 49,
    descricao: 'Chat interno (2026-10, modelo WhatsApp): conversas diretas entre analistas do chat J2A da mesma empresa, mensagens e recibos por destinatário (entregue/visto). "Enviar para todos" vira uma mensagem em cada conversa direta (como lista de transmissão), marcada com transmissao=1. Texto em claro, mesmo critério das mensagens de atendimento do IA Service.',
    sql: `
      CREATE TABLE svc_chat_conversas (
        id            TEXT PRIMARY KEY,
        empresa_id    INTEGER NOT NULL,
        chave_direta  TEXT NOT NULL,
        criado_em     TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, chave_direta)
      );
      CREATE TABLE svc_chat_participantes (
        conversa_id   TEXT NOT NULL REFERENCES svc_chat_conversas(id) ON DELETE CASCADE,
        empresa_id    INTEGER NOT NULL,
        consultor_id  TEXT NOT NULL,
        PRIMARY KEY (conversa_id, consultor_id)
      );
      CREATE INDEX idx_svc_chat_participantes_consultor ON svc_chat_participantes (empresa_id, consultor_id);
      CREATE TABLE svc_chat_mensagens (
        id            TEXT PRIMARY KEY,
        conversa_id   TEXT NOT NULL REFERENCES svc_chat_conversas(id) ON DELETE CASCADE,
        empresa_id    INTEGER NOT NULL,
        remetente_id  TEXT NOT NULL,
        texto         TEXT NOT NULL,
        transmissao   INTEGER NOT NULL DEFAULT 0,
        criado_em     TEXT NOT NULL
      );
      CREATE INDEX idx_svc_chat_mensagens_conversa ON svc_chat_mensagens (conversa_id, criado_em);
      CREATE INDEX idx_svc_chat_mensagens_transmissao ON svc_chat_mensagens (empresa_id, remetente_id, transmissao, criado_em);
      CREATE TABLE svc_chat_recibos (
        mensagem_id     TEXT NOT NULL REFERENCES svc_chat_mensagens(id) ON DELETE CASCADE,
        destinatario_id TEXT NOT NULL,
        entregue_em     TEXT,
        visto_em        TEXT,
        PRIMARY KEY (mensagem_id, destinatario_id)
      );
      CREATE INDEX idx_svc_chat_recibos_destinatario ON svc_chat_recibos (destinatario_id, visto_em);
    `,
  },
  {
    version: 50,
    descricao: 'Monitor de Acessos: auditoria das ações administrativas (derrubar acesso de uma pessoa, limpar o monitor) — quem fez, quando, contra quem e o motivo informado.',
    sql: `
      CREATE TABLE svc_monitor_auditoria (
        id          TEXT PRIMARY KEY,
        empresa_id  INTEGER NOT NULL,
        acao        TEXT NOT NULL,
        alvo        TEXT,
        usuario_id  INTEGER,
        motivo      TEXT,
        detalhe     TEXT,
        criado_em   TEXT NOT NULL
      );
      CREATE INDEX idx_svc_monitor_auditoria ON svc_monitor_auditoria (empresa_id, criado_em);
    `,
  },
  {
    version: 51,
    descricao: 'Chat interno: edição e exclusão para todos pelo autor da mensagem.',
    sql: `
      BEGIN TRANSACTION;
      ALTER TABLE svc_chat_mensagens ADD COLUMN editado_em TEXT;
      ALTER TABLE svc_chat_mensagens ADD COLUMN apagado_em TEXT;
      COMMIT;
    `,
  },
  {
    version: 52,
    descricao: 'Chat interno: exclusão pessoal de mensagens e limpeza do histórico por participante.',
    sql: `
      CREATE TABLE svc_chat_mensagens_ocultas (
        mensagem_id TEXT NOT NULL REFERENCES svc_chat_mensagens(id) ON DELETE CASCADE,
        consultor_id TEXT NOT NULL,
        empresa_id INTEGER NOT NULL,
        apagado_em TEXT NOT NULL,
        PRIMARY KEY (mensagem_id, consultor_id)
      );
      CREATE INDEX idx_svc_chat_ocultas_consultor ON svc_chat_mensagens_ocultas (empresa_id, consultor_id);
    `,
  },
  {
    version: 53,
    descricao: 'ID SoftExpert deixa de ser unico por empresa (regra explicita do usuario, 2026-10-26: o login acha o analista PELO TELEFONE e usa o ID SoftExpert do cadastro dele, mesmo que outro analista use o mesmo ID). Bug real em producao: dois telefones da J2A com ID 957 na Platform; o login do segundo tentava gravar 957 no proprio consultor, o indice unico recusava e o usuario via "Numero nao encontrado". O telefone continua unico por empresa (idx_svc_consultores_empresa_telefone). Troca o indice unico por um comum (mesma busca), sem alterar dados.',
    sql: `
      DROP INDEX IF EXISTS idx_svc_consultores_softexpert;
      CREATE INDEX IF NOT EXISTS idx_svc_consultores_empresa_softexpert
        ON consultores (empresa_id, id_softexpert)
        WHERE id_softexpert IS NOT NULL;
    `,
  },
  {
    version: 54,
    descricao: 'Histórico de Acessos (pedido do usuário, 2026-10-28): uma linha por login (chat J2A = sessão externa; interno = sessão do IAHub), com quando entrou, último sinal, tempo de tela, telas, chamados, IP, navegador e como terminou — e as tentativas de login com falha do J2A. Separado de svc_presenca (estado ao vivo, apagado por Limpar/Sair/retenção de 3 dias): o histórico é guardado para sempre e só sai pela exclusão por período feita no próprio painel (auditada em svc_monitor_auditoria). Nome/telefone gravados no momento do acesso para continuar legível se o cadastro mudar.',
    sql: `
      CREATE TABLE svc_acessos_historico (
        id                    TEXT PRIMARY KEY,
        empresa_id            INTEGER NOT NULL,
        origem                TEXT NOT NULL CHECK (origem IN ('chat', 'interno')),
        sessao_ref            TEXT NOT NULL,
        consultor_id          TEXT,
        usuario_id_iahub      INTEGER,
        nome                  TEXT,
        telefone              TEXT,
        ip                    TEXT,
        ip_encaminhado        TEXT,
        navegador             TEXT,
        entrou_em             TEXT NOT NULL,
        ultimo_sinal_em       TEXT,
        segundos_ativos       INTEGER NOT NULL DEFAULT 0,
        telas_visitadas       INTEGER NOT NULL DEFAULT 0,
        chamados              TEXT,
        encerrado_em          TEXT,
        motivo_encerramento   TEXT,
        encerrado_por         INTEGER
      );
      CREATE UNIQUE INDEX idx_svc_acessos_historico_sessao ON svc_acessos_historico (empresa_id, origem, sessao_ref);
      CREATE INDEX idx_svc_acessos_historico_entrada ON svc_acessos_historico (empresa_id, entrou_em);
      CREATE TABLE svc_acessos_falhas (
        id              TEXT PRIMARY KEY,
        empresa_id      INTEGER,
        telefone        TEXT,
        etapa           TEXT NOT NULL,
        motivo          TEXT NOT NULL,
        ip              TEXT,
        ip_encaminhado  TEXT,
        navegador       TEXT,
        criado_em       TEXT NOT NULL
      );
      CREATE INDEX idx_svc_acessos_falhas ON svc_acessos_falhas (empresa_id, criado_em);
    `,
  },
  {
    version: 55,
    descricao: 'Limpeza de anexos de chamados encerrados (pedido do usuário, 2026-11-02, LGPD e disco): marca a cópia do SoftExpert cujo arquivo e texto extraído foram apagados. O registro fica (dossiê e validações apontam para ele); o original continua no SoftExpert e volta a ser copiado no primeiro uso.',
    sql: `
      ALTER TABLE anexos ADD COLUMN arquivo_removido_em TEXT DEFAULT NULL;
    `,
  },
  {
    version: 56,
    descricao: 'Exclusão de mensagens do chat (pedido do usuário, 2026-11-02): exclusão lógica de mensagens digitadas no chat e de respostas da IA (mensagens do SoftExpert nunca). A mensagem some do chat e deixa de ir para a IA, mas o registro fica: avaliações, validações e auditoria continuam apontando para ela.',
    sql: `
      ALTER TABLE mensagens ADD COLUMN excluida_em TEXT DEFAULT NULL;
      ALTER TABLE mensagens ADD COLUMN excluida_por TEXT DEFAULT NULL;
    `,
  },
  {
    version: 57,
    descricao: 'Texto lido de cada print para a pesquisa (2026-11-03, #036914: 24,5 s relendo prints a cada turno e a cada reinício). Antes só em memória do processo; agora gravado no próprio anexo — print já lido nunca volta para a IA. NULL = ainda não lido; vazio = lido, sem texto legível. Apagado junto com o arquivo (limpeza de encerrados) e quando o arquivo é copiado de novo.',
    sql: `
      ALTER TABLE anexos ADD COLUMN texto_print_busca TEXT DEFAULT NULL;
    `,
  },
  {
    version: 58,
    descricao: 'Histórico de análises de logs autorizado em 2026-11-04: diagnóstico comprimido, evidências selecionadas e hash do arquivo, sem guardar o log original.',
    sql: `
      CREATE TABLE analises_logs (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        chamado_id TEXT REFERENCES chamados(id) ON DELETE SET NULL,
        numero_chamado TEXT,
        nome_arquivo TEXT NOT NULL,
        hash_arquivo TEXT NOT NULL,
        origem_tipo TEXT NOT NULL CHECK (origem_tipo IN ('avulso', 'chat', 'softexpert')),
        ocorrencias INTEGER NOT NULL DEFAULT 0,
        grupos INTEGER NOT NULL DEFAULT 0,
        resultado_gzip BLOB NOT NULL,
        bytes_resultado INTEGER NOT NULL,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL
      );
      CREATE INDEX idx_svc_logs_empresa_data ON analises_logs (empresa_id, atualizado_em DESC);
      CREATE INDEX idx_svc_logs_chamado_data ON analises_logs (empresa_id, chamado_id, atualizado_em DESC);
    `,
  },
  {
    version: 59,
    descricao: 'Autoria das análises de logs: identidades internas e externas distintas, mantendo o compartilhamento por empresa.',
    sql: `
      ALTER TABLE analises_logs ADD COLUMN criador_tipo TEXT;
      ALTER TABLE analises_logs ADD COLUMN criador_id TEXT;
      ALTER TABLE analises_logs ADD COLUMN editor_tipo TEXT;
      ALTER TABLE analises_logs ADD COLUMN editor_id TEXT;
    `,
  },
  {
    version: 60,
    descricao: 'Jade no Primeiro Atendimento (pedido do usuário, 2026-11-19): configuração por fonte (liga/desliga, modo, intervalo de leitura, limite diário) e registro de cada chamado tratado. O registro é a garantia de "uma ação por chamado" e por isso não cai em cascata com a fonte nem com as limpezas do chat.',
    sql: `
      CREATE TABLE jade_pa_config (
        empresa_id INTEGER NOT NULL,
        fonte_id TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        ativo INTEGER NOT NULL DEFAULT 0 CHECK (ativo IN (0, 1)),
        modo TEXT NOT NULL DEFAULT 'simulacao' CHECK (modo IN ('simulacao', 'publicar')),
        devolucao_ativa INTEGER NOT NULL DEFAULT 0 CHECK (devolucao_ativa IN (0, 1)),
        intervalo_minutos INTEGER NOT NULL DEFAULT 5 CHECK (intervalo_minutos BETWEEN 1 AND 60),
        limite_diario INTEGER NOT NULL DEFAULT 30 CHECK (limite_diario BETWEEN 1 AND 200),
        ciclo_trava_ate TEXT,
        ultimo_ciclo_em TEXT,
        ultimo_ciclo_resumo TEXT,
        atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, fonte_id)
      );
      CREATE TABLE jade_pa_execucoes (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL,
        fonte_id TEXT NOT NULL,
        numero_chamado TEXT NOT NULL,
        chamado_id TEXT,
        atendimento_id TEXT,
        mensagem_analise_id TEXT,
        estado TEXT NOT NULL CHECK (estado IN ('detectado', 'gerando', 'simulado', 'pronto', 'publicando', 'publicado', 'devolvendo', 'devolvido', 'descartado', 'falha')),
        decisao TEXT CHECK (decisao IN ('responder', 'devolver')),
        motivo TEXT,
        texto_cliente TEXT,
        tentativas_geracao INTEGER NOT NULL DEFAULT 0,
        tentativas_publicacao INTEGER NOT NULL DEFAULT 0,
        tentativas_devolucao INTEGER NOT NULL DEFAULT 0,
        ultimo_erro TEXT,
        alerta INTEGER NOT NULL DEFAULT 0,
        detectado_em TEXT NOT NULL,
        gerado_em TEXT,
        publicado_em TEXT,
        devolvido_em TEXT,
        atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, numero_chamado)
      );
      CREATE INDEX idx_jade_pa_exec_estado ON jade_pa_execucoes (empresa_id, estado);
      CREATE INDEX idx_jade_pa_exec_data ON jade_pa_execucoes (empresa_id, detectado_em DESC);
    `,
  },
  {
    version: 61,
    descricao: 'Jade no Primeiro Atendimento, fases 2 e 3: código do usuário da Jade no SoftExpert (ADUSER.CDUSER) usado como analista do posicionamento. Nome e matrícula são lidos do SoftExpert na hora do envio; a credencial fica no contrato de escrita do servidor. Lista opcional de chamados permitidos (teste em produção só no chamado de teste, pedido do usuário em 2026-11-19): preenchida, a Jade ignora todos os outros.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN usuario_softexpert TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_config ADD COLUMN somente_chamados TEXT DEFAULT NULL;
    `,
  },
  {
    version: 62,
    descricao: 'Jade no Primeiro Atendimento: limite diário passa a aceitar 0 = sem limite e até 1.000.000 (pedido do usuário, 2026-11-19; antes 1 a 200) e processamentos simultâneos por leitura (1 a 10, padrão 3). SQLite não altera CHECK, então recria jade_pa_config preservando todas as linhas.',
    sql: `
      CREATE TABLE jade_pa_config_novo (
        empresa_id INTEGER NOT NULL,
        fonte_id TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
        ativo INTEGER NOT NULL DEFAULT 0 CHECK (ativo IN (0, 1)),
        modo TEXT NOT NULL DEFAULT 'simulacao' CHECK (modo IN ('simulacao', 'publicar')),
        devolucao_ativa INTEGER NOT NULL DEFAULT 0 CHECK (devolucao_ativa IN (0, 1)),
        intervalo_minutos INTEGER NOT NULL DEFAULT 5 CHECK (intervalo_minutos BETWEEN 1 AND 60),
        limite_diario INTEGER NOT NULL DEFAULT 30 CHECK (limite_diario BETWEEN 0 AND 1000000),
        ciclo_trava_ate TEXT,
        ultimo_ciclo_em TEXT,
        ultimo_ciclo_resumo TEXT,
        atualizado_em TEXT NOT NULL,
        usuario_softexpert TEXT DEFAULT NULL,
        somente_chamados TEXT DEFAULT NULL,
        processamentos_simultaneos INTEGER NOT NULL DEFAULT 3 CHECK (processamentos_simultaneos BETWEEN 1 AND 10),
        PRIMARY KEY (empresa_id, fonte_id)
      );
      INSERT INTO jade_pa_config_novo (empresa_id, fonte_id, ativo, modo, devolucao_ativa, intervalo_minutos, limite_diario,
          ciclo_trava_ate, ultimo_ciclo_em, ultimo_ciclo_resumo, atualizado_em, usuario_softexpert, somente_chamados)
        SELECT empresa_id, fonte_id, ativo, modo, devolucao_ativa, intervalo_minutos, limite_diario,
          ciclo_trava_ate, ultimo_ciclo_em, ultimo_ciclo_resumo, atualizado_em, usuario_softexpert, somente_chamados FROM jade_pa_config;
      DROP TABLE jade_pa_config;
      ALTER TABLE jade_pa_config_novo RENAME TO jade_pa_config;
    `,
  },
  {
    version: 63,
    descricao: 'Jade no Primeiro Atendimento: trilha de auditoria por chamado (pedido do usuário, 2026-11-20) — cada etapa (detecção, importação, anexos, análise, retorno, gravação na grade, devolução) com sucesso, aviso ou erro e o que foi gravado no SoftExpert. Nunca guarda token nem envelope SOAP. Sem limpeza automática, como jade_pa_execucoes.',
    sql: `
      CREATE TABLE jade_pa_eventos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        execucao_id TEXT NOT NULL REFERENCES jade_pa_execucoes(id) ON DELETE CASCADE,
        empresa_id INTEGER NOT NULL,
        etapa TEXT NOT NULL,
        situacao TEXT NOT NULL CHECK (situacao IN ('ok', 'info', 'aviso', 'erro')),
        resumo TEXT NOT NULL,
        detalhes TEXT,
        momento TEXT NOT NULL
      );
      CREATE INDEX idx_jade_pa_eventos_exec ON jade_pa_eventos (execucao_id, id);
    `,
  },
  {
    version: 64,
    descricao: 'Jade no Primeiro Atendimento: lotes (pedido do usuário, 2026-11-20) — cada leitura que tratou chamado ou teve erro vira um lote numerado com início, fim, duração e origem (agendado/manual); cada registro da auditoria aponta o lote. proximo_ciclo_em guarda quando roda a próxima leitura (contador da tela; mudar o intervalo recomeça a contagem).',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN proximo_ciclo_em TEXT DEFAULT NULL;
      CREATE TABLE jade_pa_lotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL,
        fonte_id TEXT NOT NULL,
        origem TEXT NOT NULL CHECK (origem IN ('agendado', 'manual')),
        inicio TEXT NOT NULL,
        fim TEXT,
        duracao_ms INTEGER,
        resumo TEXT
      );
      CREATE INDEX idx_jade_pa_lotes_fonte ON jade_pa_lotes (empresa_id, fonte_id, id DESC);
      ALTER TABLE jade_pa_eventos ADD COLUMN lote_id INTEGER DEFAULT NULL;
      CREATE INDEX idx_jade_pa_eventos_lote ON jade_pa_eventos (lote_id, execucao_id);
    `,
  },
  {
    version: 65,
    descricao: 'Jade no Primeiro Atendimento: limpeza dos logs do job por período ou tudo (pedido do usuário, 2026-11-20). Apaga lotes e auditoria; o registro do chamado (jade_pa_execucoes) fica, porque é ele que impede a Jade de agir duas vezes — logs_limpos_em só o tira da grade.',
    sql: `
      ALTER TABLE jade_pa_execucoes ADD COLUMN logs_limpos_em TEXT DEFAULT NULL;
    `,
  },
  {
    version: 66,
    descricao: 'Jade no Primeiro Atendimento: aviso por WhatsApp ao fim de cada lote (pedido do usuário, 2026-11-20) — uma mensagem com os chamados sem PA e outra com os que tiveram PA pela Jade, cada uma para os grupos escolhidos (ids de whatsapp_recipient_groups do IA Command, em JSON; o cadastro fica lá). motivo_codigo separa o descarte "triagem atuou" (sem aviso) do "texto vencido" (sem PA = falha). aviso_whatsapp_em garante um aviso por chamado; o que já terminou antes desta versão fica marcado como avisado, para o primeiro lote não mandar o histórico inteiro.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN grupos_aviso_falha TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_config ADD COLUMN grupos_aviso_sucesso TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_execucoes ADD COLUMN motivo_codigo TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_execucoes ADD COLUMN aviso_whatsapp_em TEXT DEFAULT NULL;
      UPDATE jade_pa_execucoes SET aviso_whatsapp_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE estado IN ('publicado', 'devolvido', 'falha', 'descartado', 'simulado');
    `,
  },
  {
    version: 67,
    descricao: 'Índice vetorial local de chamados: vetores por empresa e modelo, removidos quando a origem muda.',
    sql: `
      CREATE TABLE IF NOT EXISTS chamados_embeddings (
        chamado_id TEXT PRIMARY KEY REFERENCES chamados(id) ON DELETE CASCADE,
        empresa_id INTEGER NOT NULL,
        modelo TEXT NOT NULL,
        dimensoes INTEGER NOT NULL,
        hash_conteudo TEXT NOT NULL,
        vetor BLOB NOT NULL,
        criado_em TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_svc_embeddings_empresa ON chamados_embeddings (empresa_id, modelo);
      CREATE TRIGGER IF NOT EXISTS trg_svc_embeddings_chamado_update AFTER UPDATE ON chamados
      BEGIN DELETE FROM chamados_embeddings WHERE chamado_id = NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS trg_svc_embeddings_pos_insert AFTER INSERT ON posicionamentos
      BEGIN DELETE FROM chamados_embeddings WHERE chamado_id = NEW.chamado_id; END;
      CREATE TRIGGER IF NOT EXISTS trg_svc_embeddings_pos_update AFTER UPDATE ON posicionamentos
      BEGIN DELETE FROM chamados_embeddings WHERE chamado_id IN (OLD.chamado_id, NEW.chamado_id); END;
      CREATE TRIGGER IF NOT EXISTS trg_svc_embeddings_pos_delete AFTER DELETE ON posicionamentos
      BEGIN DELETE FROM chamados_embeddings WHERE chamado_id = OLD.chamado_id; END;
    `,
  },
  {
    version: 68,
    descricao: 'Avaliações humanas dos candidatos da base e controle dos convites por consultor e período.',
    sql: `
      CREATE TABLE IF NOT EXISTS avaliacoes_base_candidatos (
        id TEXT PRIMARY KEY, empresa_id INTEGER NOT NULL,
        mensagem_id TEXT NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
        candidato_id TEXT NOT NULL, consultor_id TEXT NOT NULL,
        mesmo_problema TEXT NOT NULL, utilidade TEXT NOT NULL, resultado TEXT NOT NULL,
        criado_em TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_avaliacoes_base_mensagem ON avaliacoes_base_candidatos (empresa_id, mensagem_id, candidato_id, criado_em);
      CREATE TABLE IF NOT EXISTS avaliacoes_base_convites (
        empresa_id INTEGER NOT NULL, consultor_id TEXT NOT NULL, data_local TEXT NOT NULL,
        periodo TEXT NOT NULL, criado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, consultor_id, data_local, periodo)
      );
    `,
  },
  {
    version: 69,
    descricao: 'Jade no Primeiro Atendimento: contadores de leituras (pedido do usuário, 2026-11-24). A leitura agendada sem chamado não fica em jade_pa_lotes; os contadores mostram que o job rodou sem guardar cada leitura — o do dia (zera quando muda o dia, data local do servidor) e o acumulado desde leituras_desde. "Limpar logs" (tudo ou período) zera os dois e recomeça leituras_desde.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN leituras_dia TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_config ADD COLUMN leituras_dia_total INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE jade_pa_config ADD COLUMN leituras_dia_sem_chamados INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE jade_pa_config ADD COLUMN leituras_desde TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_config ADD COLUMN leituras_total INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE jade_pa_config ADD COLUMN leituras_sem_chamados INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 70,
    descricao: 'Jaade: identifica a execução proprietária da trava e dos lotes.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN ciclo_dono TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_lotes ADD COLUMN ciclo_dono TEXT DEFAULT NULL;
    `,
  },
  {
    version: 71,
    descricao: 'Jaade no PA (pedido do usuário, 2026-11-30, caso #037190): chamado de referência informado pelo cliente (NCHAMADOREF ou número citado no texto, só do mesmo cliente) entra na análise e no retorno; e seção fixa no retorno sobre arquivos que a IA não conseguiu ler. Ambos desligados por padrão.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN referencia_ativa INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE jade_pa_config ADD COLUMN aviso_arquivos_ativo INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 72,
    descricao: 'Jaade no PA: aviso por WhatsApp também pelo IA Talk (pedido do usuário, 2026-11-30), desacoplado do IA Command. canal_aviso escolhe por onde sai (padrão iacommand = como hoje, grupos do IA Command); com iatalk, a Jaade manda a cada pessoa das listas abaixo (nome e telefone, JSON) pela API v1 do IA Talk e a auditoria mostra quem recebeu.',
    sql: `
      ALTER TABLE jade_pa_config ADD COLUMN canal_aviso TEXT NOT NULL DEFAULT 'iacommand' CHECK (canal_aviso IN ('iacommand', 'iatalk'));
      ALTER TABLE jade_pa_config ADD COLUMN destinatarios_aviso_falha TEXT DEFAULT NULL;
      ALTER TABLE jade_pa_config ADD COLUMN destinatarios_aviso_sucesso TEXT DEFAULT NULL;
    `,
  },
  {
    version: 73,
    descricao: 'Fontes de notícias de suporte por empresa.',
    sql: `
      CREATE TABLE IF NOT EXISTS noticias_fontes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL,
        sistema TEXT NOT NULL,
        nome TEXT NOT NULL,
        url TEXT NOT NULL,
        observacao TEXT NOT NULL DEFAULT '',
        ativa INTEGER NOT NULL DEFAULT 0 CHECK (ativa IN (0, 1)),
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, url)
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_fontes_empresa ON noticias_fontes (empresa_id, sistema, nome);
    `,
  },
  {
    version: 74,
    descricao: 'Notícias de sistemas: registros e histórico de coletas.',
    sql: `
      CREATE TABLE IF NOT EXISTS noticias_coletas (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL,
        fonte_id INTEGER NOT NULL, inicio TEXT NOT NULL, fim TEXT,
        situacao TEXT NOT NULL, mensagem TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_coletas_empresa ON noticias_coletas (empresa_id, id DESC);
      CREATE TABLE IF NOT EXISTS noticias_registros (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL,
        fonte_id INTEGER NOT NULL, url TEXT NOT NULL, titulo TEXT NOT NULL,
        conteudo TEXT NOT NULL, links_json TEXT NOT NULL, hash TEXT NOT NULL,
        criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
        UNIQUE (empresa_id, fonte_id, url)
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_registros_empresa ON noticias_registros (empresa_id, atualizado_em DESC);
      CREATE TABLE IF NOT EXISTS noticias_travas (
        empresa_id INTEGER NOT NULL, fonte_id INTEGER NOT NULL, dono TEXT NOT NULL,
        expira_em TEXT NOT NULL, PRIMARY KEY (empresa_id, fonte_id)
      );
    `,
  },
  {
    version: 75,
    descricao: 'Agendamento de notícias por empresa.',
    sql: `
      CREATE TABLE IF NOT EXISTS noticias_agenda (
        empresa_id INTEGER PRIMARY KEY, ativa INTEGER NOT NULL DEFAULT 0 CHECK (ativa IN (0,1)),
        intervalo_minutos INTEGER NOT NULL DEFAULT 1440, proxima_em TEXT,
        destinatarios_json TEXT NOT NULL DEFAULT '[]', atualizado_em TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS noticias_envios (
        empresa_id INTEGER NOT NULL, registro_id INTEGER NOT NULL, hash TEXT NOT NULL, telefone TEXT NOT NULL,
        situacao TEXT NOT NULL, mensagem_id TEXT, erro TEXT, atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, registro_id, hash, telefone)
      );
    `,
  },
  {
    version: 76,
    descricao: 'Avisos de notícias para grupos de destinatários do IA Command.',
    sql: `
      ALTER TABLE noticias_agenda ADD COLUMN grupos_json TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE IF NOT EXISTS noticias_envios_grupos (
        empresa_id INTEGER NOT NULL, registro_id INTEGER NOT NULL, hash TEXT NOT NULL,
        grupos_json TEXT NOT NULL, situacao TEXT NOT NULL, resultado TEXT, atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, registro_id, hash)
      );
    `,
  },
  {
    version: 77,
    descricao: 'Recorrências por calendário para notícias.',
    sql: `
      ALTER TABLE noticias_agenda ADD COLUMN schedule_tipo TEXT NOT NULL DEFAULT 'intervalo';
      ALTER TABLE noticias_agenda ADD COLUMN schedule_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE noticias_agenda ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/Manaus';
    `,
  },
  {
    version: 78,
    descricao: 'Controle da carga inicial de exemplos de notícias por empresa.',
    sql: `
      CREATE TABLE IF NOT EXISTS noticias_cargas_iniciais (
        empresa_id INTEGER NOT NULL, identificador TEXT NOT NULL, situacao TEXT NOT NULL,
        registrado_em TEXT NOT NULL, PRIMARY KEY (empresa_id, identificador)
      );
    `,
  },
  {
    version: 79,
    descricao: 'Fila persistente para percorrer links das fontes de notícias.',
    sql: `
      CREATE TABLE IF NOT EXISTS noticias_fila (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL, fonte_id INTEGER NOT NULL,
        url TEXT NOT NULL, descoberto_em TEXT NOT NULL, verificado_em TEXT, ultimo_erro TEXT,
        UNIQUE (empresa_id, fonte_id, url)
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_fila_proxima ON noticias_fila (empresa_id, fonte_id, verificado_em, id);
    `,
  },
  {
    version: 80,
    descricao: 'Identifica registros de notícias com conteúdo ou links truncados.',
    sql: `ALTER TABLE noticias_registros ADD COLUMN conteudo_limitado INTEGER NOT NULL DEFAULT 0 CHECK (conteudo_limitado IN (0, 1));`,
  },
  {
    version: 81,
    descricao: 'Situação e data de publicação das notícias.',
    sql: `
      ALTER TABLE noticias_registros ADD COLUMN ativa INTEGER NOT NULL DEFAULT 1 CHECK (ativa IN (0, 1));
      ALTER TABLE noticias_registros ADD COLUMN publicada_em TEXT;
    `,
  },
  {
    version: 82,
    descricao: 'Envio de notícias por modelo e grupos do IA Talk.',
    sql: `
      ALTER TABLE noticias_agenda ADD COLUMN talk_modelo TEXT NOT NULL DEFAULT '';
      ALTER TABLE noticias_agenda ADD COLUMN talk_grupos_json TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE noticias_envios_talk_grupos (
        empresa_id INTEGER NOT NULL, registro_id INTEGER NOT NULL, hash TEXT NOT NULL,
        grupo_codigo TEXT NOT NULL, situacao TEXT NOT NULL, mensagem_id TEXT, erro TEXT, atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, registro_id, hash, grupo_codigo)
      );
    `,
  },
  {
    version: 83,
    descricao: 'Agendas independentes e histórico de execução de notícias.',
    sql: `
      CREATE TABLE noticias_agendas (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL, nome TEXT NOT NULL,
        ativa INTEGER NOT NULL DEFAULT 0 CHECK (ativa IN (0,1)), intervalo_minutos INTEGER NOT NULL DEFAULT 1440,
        proxima_em TEXT, destinatarios_json TEXT NOT NULL DEFAULT '[]', grupos_json TEXT NOT NULL DEFAULT '[]',
        schedule_tipo TEXT NOT NULL DEFAULT 'intervalo', schedule_json TEXT NOT NULL DEFAULT '{}',
        timezone TEXT NOT NULL DEFAULT 'America/Manaus', talk_modelo TEXT NOT NULL DEFAULT '',
        talk_grupos_json TEXT NOT NULL DEFAULT '[]', atualizado_em TEXT NOT NULL,
        excluida INTEGER NOT NULL DEFAULT 0 CHECK (excluida IN (0,1))
      );
      CREATE INDEX idx_noticias_agendas_empresa ON noticias_agendas (empresa_id, excluida, id);
      INSERT INTO noticias_agendas (empresa_id, nome, ativa, intervalo_minutos, proxima_em, destinatarios_json, grupos_json, schedule_tipo, schedule_json, timezone, talk_modelo, talk_grupos_json, atualizado_em)
        SELECT empresa_id, 'Notícias de sistemas', ativa, intervalo_minutos, proxima_em, destinatarios_json, grupos_json, schedule_tipo, schedule_json, timezone, talk_modelo, talk_grupos_json, atualizado_em FROM noticias_agenda;
      CREATE TABLE noticias_agenda_execucoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL, agenda_id INTEGER NOT NULL,
        inicio TEXT NOT NULL, fim TEXT, situacao TEXT NOT NULL, resumo TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_noticias_agenda_execucoes ON noticias_agenda_execucoes (empresa_id, agenda_id, id DESC);
      CREATE TABLE noticias_agenda_envios (
        empresa_id INTEGER NOT NULL, agenda_id INTEGER NOT NULL, registro_id INTEGER NOT NULL, hash TEXT NOT NULL,
        tipo TEXT NOT NULL CHECK (tipo IN ('pessoa','grupo_talk','lista_command')), destino TEXT NOT NULL,
        nome TEXT NOT NULL DEFAULT '', situacao TEXT NOT NULL, mensagem_id TEXT, erro TEXT, atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, agenda_id, registro_id, hash, tipo, destino)
      );
      CREATE INDEX idx_noticias_agenda_envios_pendentes ON noticias_agenda_envios (empresa_id, agenda_id, situacao, registro_id);
      INSERT OR IGNORE INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,nome,situacao,mensagem_id,erro,atualizado_em)
        SELECT e.empresa_id,a.id,e.registro_id,e.hash,'pessoa',e.telefone,COALESCE((SELECT json_extract(j.value,'$.nome') FROM json_each(a.destinatarios_json) j WHERE json_extract(j.value,'$.telefone')=e.telefone LIMIT 1),''),e.situacao,e.mensagem_id,e.erro,e.atualizado_em
        FROM noticias_envios e JOIN noticias_agendas a ON a.empresa_id=e.empresa_id;
      INSERT OR IGNORE INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,nome,situacao,mensagem_id,erro,atualizado_em)
        SELECT e.empresa_id,a.id,e.registro_id,e.hash,'grupo_talk',e.grupo_codigo,e.grupo_codigo,e.situacao,e.mensagem_id,e.erro,e.atualizado_em
        FROM noticias_envios_talk_grupos e JOIN noticias_agendas a ON a.empresa_id=e.empresa_id;
      INSERT OR IGNORE INTO noticias_agenda_envios (empresa_id,agenda_id,registro_id,hash,tipo,destino,nome,situacao,erro,atualizado_em)
        SELECT e.empresa_id,a.id,e.registro_id,e.hash,'lista_command',CAST(j.value AS TEXT),CAST(j.value AS TEXT),e.situacao,e.resultado,e.atualizado_em
        FROM noticias_envios_grupos e JOIN noticias_agendas a ON a.empresa_id=e.empresa_id JOIN json_each(e.grupos_json) j;
    `,
  },
  {
    version: 84,
    descricao: 'Cancela avisos de notícias pendentes para grupos do WhatsApp.',
    sql: `
      UPDATE noticias_agenda_envios SET situacao='cancelado', erro='Envio para grupos do WhatsApp desativado nesta rotina.', atualizado_em=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE tipo='grupo_talk' AND situacao='pendente';
      UPDATE noticias_envios_talk_grupos SET situacao='cancelado', erro='Envio para grupos do WhatsApp desativado nesta rotina.', atualizado_em=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE situacao='pendente';
    `,
  },
  {
    version: 85,
    descricao: 'Modelo de mensagem do IA Talk por agendamento de notícias.',
    sql: `ALTER TABLE noticias_agendas ADD COLUMN modelo_codigo TEXT NOT NULL DEFAULT 'msg_iaservice_noticia';`,
  },
  {
    version: 86,
    descricao: 'Detalhes de entrega por execução de notícias.',
    sql: `CREATE TABLE noticias_agenda_execucao_entregas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL, agenda_id INTEGER NOT NULL,
      execucao_id INTEGER NOT NULL, registro_id INTEGER NOT NULL, noticia TEXT NOT NULL,
      tipo TEXT NOT NULL, destinatario TEXT NOT NULL, situacao TEXT NOT NULL,
      mensagem_id TEXT, detalhe TEXT, atualizado_em TEXT NOT NULL
    );
    CREATE INDEX idx_noticias_execucao_entregas ON noticias_agenda_execucao_entregas (empresa_id,agenda_id,execucao_id,id);
    CREATE INDEX idx_noticias_execucao_mensagem ON noticias_agenda_execucao_entregas (empresa_id,mensagem_id);`,
  },
  {
    version: 87,
    descricao: 'Texto das mensagens no histórico de entregas de notícias.',
    sql: `ALTER TABLE noticias_agenda_execucao_entregas ADD COLUMN texto TEXT;`,
  },
  {
    version: 88,
    descricao: 'Política de período de notícias por empresa e fontes sem data.',
    sql: `CREATE TABLE noticias_configuracao (empresa_id INTEGER PRIMARY KEY, periodo_dias INTEGER NOT NULL DEFAULT 30 CHECK (periodo_dias IN (10,15,30,60,90,180,365)), atualizado_em TEXT NOT NULL);
      ALTER TABLE noticias_fontes ADD COLUMN enviar_sem_data INTEGER NOT NULL DEFAULT 0 CHECK (enviar_sem_data IN (0,1));
      ALTER TABLE noticias_registros ADD COLUMN aguarda_data INTEGER NOT NULL DEFAULT 0 CHECK (aguarda_data IN (0,1));
      ALTER TABLE noticias_fila ADD COLUMN ignorado_periodo INTEGER NOT NULL DEFAULT 0 CHECK (ignorado_periodo IN (0,1));`,
  },
  {
    version: 89,
    descricao: 'Fontes selecionadas por agendamento de notícias.',
    sql: `ALTER TABLE noticias_agendas ADD COLUMN fontes_ids_json TEXT DEFAULT NULL;`,
  },
  {
    version: 90,
    descricao: 'Listas de destinatários do IA Service por empresa.',
    sql: `CREATE TABLE svc_listas_destinatarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL,
      nome TEXT NOT NULL COLLATE NOCASE, descricao TEXT NOT NULL DEFAULT '',
      ativa INTEGER NOT NULL DEFAULT 1 CHECK (ativa IN (0,1)),
      criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
      UNIQUE (empresa_id, nome), UNIQUE (empresa_id, id)
    );
    CREATE TABLE svc_listas_destinatarios_membros (
      empresa_id INTEGER NOT NULL, lista_id INTEGER NOT NULL, identidade_id TEXT NOT NULL,
      PRIMARY KEY (empresa_id, lista_id, identidade_id),
      FOREIGN KEY (empresa_id, lista_id) REFERENCES svc_listas_destinatarios (empresa_id, id) ON DELETE CASCADE
    );
    CREATE INDEX idx_svc_listas_membros_identidade ON svc_listas_destinatarios_membros (empresa_id, identidade_id);`,
  },
  {
    version: 91,
    descricao: 'Origem das listas nos envios individuais de notícias.',
    sql: `ALTER TABLE noticias_agenda_envios ADD COLUMN listas_origem_json TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    version: 92,
    descricao: 'Cadastra novas fontes de notícias (Central TOTVS Reforma Tributária e Instagram) desligadas por padrão para empresas com fontes existentes.',
    sql: `INSERT OR IGNORE INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em)
      SELECT DISTINCT f.empresa_id, v.sistema, v.nome, v.url, v.observacao, 0, 0, datetime('now'), datetime('now')
      FROM noticias_fontes f
      JOIN (
        SELECT 'TOTVS Protheus' AS sistema, 'TOTVS — Contabilidade Gerencial (Reforma Tributária)' AS nome, 'https://centraldeatendimento.totvs.com/hc/pt-br/sections/56479483719059-Contabilidade-gerencial-Reforma-Tribut%C3%A1ria' AS url, 'Seção oficial da Central de Atendimento TOTVS com artigos do Protheus sobre Reforma Tributária.' AS observacao
        UNION ALL
        SELECT 'TOTVS Protheus', 'TOTVS — Instagram (ERP Protheus)', 'https://www.instagram.com/totvs/', 'Monitoramento via Pesquisa Web e filtro por IA para publicações técnicas do ERP Protheus.'
        UNION ALL
        SELECT 'SoftExpert Suite', 'SoftExpert — Instagram', 'https://www.instagram.com/softexpert/', 'Monitoramento via Pesquisa Web e filtro por IA para publicações técnicas da SoftExpert.'
      ) v;`,
  },
  {
    version: 93,
    descricao: 'Jaade no PA: serviços (DYNSERVICOS.SERVICO) marcados na tela que levam o chamado direto como IA-RESPONDIDO, sem pedido de informação ao cliente (pedido do usuário, 2026-12-07). Lista de nomes em JSON; NULL = nenhum marcado (como hoje).',
    sql: `ALTER TABLE jade_pa_config ADD COLUMN servicos_responder TEXT DEFAULT NULL;`,
  },
  {
    version: 94,
    descricao: 'Cadastra fonte geral da Central de Atendimento TOTVS (Protheus) desligada por padrão.',
    sql: `INSERT OR IGNORE INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em)
      SELECT DISTINCT f.empresa_id, 'TOTVS Protheus', 'TOTVS — Central de Atendimento (Protheus)', 'https://centraldeatendimento.totvs.com/hc/pt-br', 'Portal geral da Central de Atendimento TOTVS; coleta os artigos atualizados recentemente do ERP Protheus.', 0, 0, datetime('now'), datetime('now')
      FROM noticias_fontes f;`,
  },
  {
    version: 95,
    descricao: 'Atualiza URLs das fontes de Instagram para os feeds RSS.app configurados.',
    sql: `UPDATE noticias_fontes SET url = 'https://rss.app/feeds/J3IqSicTdRIEf2FC.xml', observacao = 'Feed RSS do Instagram da TOTVS filtrado por IA para publicações técnicas do ERP Protheus.', atualizado_em = datetime('now')
      WHERE url = 'https://www.instagram.com/totvs/' AND NOT EXISTS (SELECT 1 FROM noticias_fontes f2 WHERE f2.empresa_id = noticias_fontes.empresa_id AND f2.url = 'https://rss.app/feeds/J3IqSicTdRIEf2FC.xml');
      UPDATE noticias_fontes SET url = 'https://rss.app/feeds/jA60ZA39EsM7DJwr.xml', observacao = 'Feed RSS do Instagram da SoftExpert filtrado por IA para publicações técnicas.', atualizado_em = datetime('now')
      WHERE url = 'https://www.instagram.com/softexpert/' AND NOT EXISTS (SELECT 1 FROM noticias_fontes f2 WHERE f2.empresa_id = noticias_fontes.empresa_id AND f2.url = 'https://rss.app/feeds/jA60ZA39EsM7DJwr.xml');`,
  },
  {
    version: 96,
    descricao: 'Cadastra fonte SoftExpert novidades da versao 3.1 desligada por padrao.',
    sql: `INSERT OR IGNORE INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em)
      SELECT DISTINCT f.empresa_id, 'SoftExpert Suite', 'SoftExpert — novidades da versão 3.1', 'https://documents.softexpert.com/pt_BR/sesuite-31/news_31', 'Novidades por módulo da versão 3.1 do SoftExpert Suite (páginas sem data de publicação).', 0, 0, datetime('now'), datetime('now')
      FROM noticias_fontes f;`,
  },
  {
    version: 97,
    descricao: 'Inclui 5 dias na restricao CHECK de periodo_dias em noticias_configuracao.',
    sql: `CREATE TABLE noticias_configuracao_nova (empresa_id INTEGER PRIMARY KEY, periodo_dias INTEGER NOT NULL DEFAULT 30 CHECK (periodo_dias IN (5,10,15,30,60,90,180,365)), atualizado_em TEXT NOT NULL);
      INSERT INTO noticias_configuracao_nova (empresa_id, periodo_dias, atualizado_em) SELECT empresa_id, periodo_dias, atualizado_em FROM noticias_configuracao;
      DROP TABLE noticias_configuracao;
      ALTER TABLE noticias_configuracao_nova RENAME TO noticias_configuracao;`,
  },
  {
    version: 98,
    descricao: 'Limita periodos a 5, 10, 15, 20 e 30 dias e adiciona periodo_chat_dias em noticias_configuracao.',
    sql: `CREATE TABLE noticias_configuracao_v2 (
        empresa_id INTEGER PRIMARY KEY,
        periodo_dias INTEGER NOT NULL DEFAULT 30 CHECK (periodo_dias IN (5,10,15,20,30)),
        periodo_chat_dias INTEGER NOT NULL DEFAULT 10 CHECK (periodo_chat_dias IN (5,10,15,20,30)),
        atualizado_em TEXT NOT NULL
      );
      INSERT INTO noticias_configuracao_v2 (empresa_id, periodo_dias, periodo_chat_dias, atualizado_em)
      SELECT empresa_id, CASE WHEN periodo_dias IN (5,10,15,20,30) THEN periodo_dias ELSE 30 END, 10, atualizado_em
      FROM noticias_configuracao;
      DROP TABLE noticias_configuracao;
      ALTER TABLE noticias_configuracao_v2 RENAME TO noticias_configuracao;`,
  },
  {
    version: 99,
    descricao: 'Cria tabelas de configuracao de redes sociais e historico de publicacoes da Central de Noticias.',
    sql: `CREATE TABLE IF NOT EXISTS noticias_redes_config (
        empresa_id INTEGER PRIMARY KEY,
        instagram_business_id TEXT DEFAULT '',
        instagram_access_token TEXT DEFAULT '',
        instagram_username TEXT DEFAULT '',
        url_publica_base TEXT DEFAULT '',
        linkedin_client_id TEXT DEFAULT '',
        linkedin_client_secret TEXT DEFAULT '',
        linkedin_organization_urn TEXT DEFAULT '',
        linkedin_access_token TEXT DEFAULT '',
        linkedin_refresh_token TEXT DEFAULT '',
        linkedin_token_expira_em TEXT DEFAULT '',
        linkedin_nome_pagina TEXT DEFAULT '',
        atualizado_em TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS noticias_publicacoes_sociais (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL,
        registro_id INTEGER NOT NULL,
        sistema TEXT NOT NULL,
        titulo TEXT NOT NULL,
        tema TEXT NOT NULL DEFAULT 'claro',
        rede TEXT NOT NULL,
        situacao TEXT NOT NULL,
        post_id_externo TEXT DEFAULT '',
        url_post TEXT DEFAULT '',
        erro TEXT DEFAULT '',
        usuario_nome TEXT DEFAULT '',
        criado_em TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_pub_sociais_empresa_reg
        ON noticias_publicacoes_sociais (empresa_id, registro_id);`,
  },
  {
    version: 100,
    descricao: 'Cria tabela de modelos de arte customizaveis para publicacao na Central de Noticias.',
    sql: `CREATE TABLE IF NOT EXISTS noticias_modelos_arte (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL,
        nome TEXT NOT NULL,
        sistema TEXT NOT NULL DEFAULT 'Ambos',
        tema_base TEXT NOT NULL DEFAULT 'claro',
        cor_fundo TEXT DEFAULT '',
        cor_destaque TEXT DEFAULT '',
        cor_texto TEXT DEFAULT '',
        kicker TEXT DEFAULT '',
        cta_titulo TEXT DEFAULT '',
        cta_texto TEXT DEFAULT '',
        logo_empresa_data_uri TEXT DEFAULT '',
        logo_sistema_data_uri TEXT DEFAULT '',
        imagem_fundo_data_uri TEXT DEFAULT '',
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL,
        atualizado_em TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_noticias_modelos_arte_empresa
        ON noticias_modelos_arte (empresa_id, ativo);`,
  },
  {
    version: 101,
    descricao: 'Horário de publicação informado pela fonte da notícia.',
    sql: `ALTER TABLE noticias_registros ADD COLUMN publicada_data_hora TEXT;`,
  },
  {
    version: 102,
    descricao: 'Classifica publicações de redes sociais e filtra os agendamentos por assunto.',
    sql: `ALTER TABLE noticias_fontes ADD COLUMN rede_social TEXT NOT NULL DEFAULT '' CHECK (rede_social IN ('', 'linkedin', 'instagram'));
      ALTER TABLE noticias_registros ADD COLUMN assunto TEXT NOT NULL DEFAULT 'tecnico' CHECK (assunto IN ('tecnico', 'marketing', 'revisao'));
      ALTER TABLE noticias_registros ADD COLUMN assunto_revisado INTEGER NOT NULL DEFAULT 0 CHECK (assunto_revisado IN (0, 1));
      ALTER TABLE noticias_agendas ADD COLUMN assunto TEXT NOT NULL DEFAULT 'tecnico' CHECK (assunto IN ('tecnico', 'marketing'));
      UPDATE noticias_fontes SET rede_social = 'linkedin' WHERE url IN ('https://rss.app/feeds/MTITCoZl1ogSujl3.xml', 'https://rss.app/feeds/PSApWvJMIZZsd5V6.xml');
      UPDATE noticias_fontes SET rede_social = 'instagram' WHERE url IN ('https://rss.app/feeds/J3IqSicTdRIEf2FC.xml', 'https://rss.app/feeds/jA60ZA39EsM7DJwr.xml');`,
  },
  {
    version: 103,
    descricao: 'Cria tabela de rascunhos sociais por noticia na Central de Noticias.',
    sql: `CREATE TABLE IF NOT EXISTS noticias_rascunhos_sociais (
        empresa_id INTEGER NOT NULL,
        registro_id INTEGER NOT NULL,
        tema TEXT NOT NULL DEFAULT 'claro',
        modelo_id INTEGER,
        titulo TEXT NOT NULL DEFAULT '',
        resumo TEXT NOT NULL DEFAULT '',
        legenda TEXT NOT NULL DEFAULT '',
        atualizado_em TEXT NOT NULL,
        PRIMARY KEY (empresa_id, registro_id)
      );`,
  },
  {
    version: 104,
    descricao: 'Adiciona estilo (classico/editorial) e perfil_post em noticias_modelos_arte.',
    sql: `ALTER TABLE noticias_modelos_arte ADD COLUMN estilo TEXT NOT NULL DEFAULT 'editorial';
      ALTER TABLE noticias_modelos_arte ADD COLUMN perfil_post TEXT NOT NULL DEFAULT 'boletim';`,
  },
  {
    version: 105,
    descricao: 'Adiciona conteudo_arte (JSON com grupo e todos os textos editáveis da arte) em noticias_rascunhos_sociais.',
    sql: `ALTER TABLE noticias_rascunhos_sociais ADD COLUMN conteudo_arte TEXT;`,
  },
  {
    version: 106,
    descricao: 'Jaade: coleta opcional de anexos de Error.log por IMAP.',
    sql: `ALTER TABLE jade_pa_config ADD COLUMN coletar_logs INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE radar_log_caixas (
        caixa TEXT PRIMARY KEY, empresa_id INTEGER NOT NULL, fonte_id TEXT NOT NULL,
        validade TEXT NOT NULL, ultimo_uid INTEGER NOT NULL, atualizado_em TEXT NOT NULL
      );
      CREATE TABLE radar_log_emails (
        id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, fonte_id TEXT NOT NULL,
        caixa TEXT NOT NULL REFERENCES radar_log_caixas(caixa), validade TEXT NOT NULL, uid INTEGER NOT NULL,
        remetente TEXT, message_id TEXT, recebido_em TEXT, processado_em TEXT NOT NULL,
        situacao TEXT NOT NULL, motivo TEXT, UNIQUE(caixa, validade, uid)
      );
      CREATE INDEX radar_emails_escopo ON radar_log_emails(empresa_id, fonte_id, id);
      CREATE INDEX radar_emails_reentrega ON radar_log_emails(caixa, message_id, remetente);
      CREATE TABLE radar_log_anexos (
        id INTEGER PRIMARY KEY, email_id INTEGER NOT NULL REFERENCES radar_log_emails(id),
        parte TEXT NOT NULL, nome TEXT NOT NULL, sha256 TEXT NOT NULL, original BLOB NOT NULL,
        UNIQUE(email_id, parte)
      );
      CREATE TABLE radar_log_ocorrencias (
        id INTEGER PRIMARY KEY, anexo_id INTEGER NOT NULL REFERENCES radar_log_anexos(id),
        linha INTEGER NOT NULL, ocorrido_em_local TEXT, ambiente TEXT, thread TEXT,
        mensagem TEXT NOT NULL, assinatura TEXT NOT NULL, pilha_json TEXT NOT NULL,
        metadados_json TEXT NOT NULL, UNIQUE(anexo_id, linha)
      );
      CREATE INDEX radar_ocorrencias_assinatura ON radar_log_ocorrencias(assinatura);`,
  },
  {
    version: 107,
    descricao: 'Radar de Erros: conta de e-mail protegida por empresa e fonte da Jaade.',
    sql: `CREATE TABLE radar_email_config (
      empresa_id INTEGER NOT NULL, fonte_id TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
      dados TEXT NOT NULL, segredo TEXT NOT NULL, versao INTEGER NOT NULL,
      PRIMARY KEY (empresa_id, fonte_id)
    );
    ALTER TABLE radar_log_emails ADD COLUMN assunto TEXT;`,
  },
  {
    version: 108,
    descricao: 'Radar de Erros: diagnóstico técnico opcional por ocorrência.',
    sql: 'ALTER TABLE radar_log_ocorrencias ADD COLUMN diagnostico_json TEXT;',
  },
  {
    version: 109,
    descricao: 'Radar de Erros: associação de remetentes a clientes e solicitantes do SoftExpert.',
    sql: `CREATE TABLE radar_log_clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL,
      fonte_id TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
      remetente TEXT NOT NULL, ambiente TEXT NOT NULL DEFAULT '', cddepartment TEXT NOT NULL,
      cliente TEXT NOT NULL, documento TEXT NOT NULL, cduser TEXT NOT NULL, iduser TEXT NOT NULL,
      solicitante TEXT NOT NULL, email TEXT NOT NULL, ativo INTEGER NOT NULL, versao INTEGER NOT NULL DEFAULT 1,
      UNIQUE(empresa_id, fonte_id, remetente, ambiente)
    );`,
  },
  {
    version: 110,
    descricao: 'Jaade: caixa de entrada do IA Talk, responsabilidade e verificação de contatos.',
    sql: `CREATE TABLE jaade_talk_eventos (
      id INTEGER PRIMARY KEY, empresa INTEGER NOT NULL, aplicacao TEXT NOT NULL, canal TEXT NOT NULL,
      conversa TEXT NOT NULL, evento TEXT NOT NULL, tipo TEXT NOT NULL, versao INTEGER NOT NULL,
      recebido INTEGER NOT NULL, hash TEXT NOT NULL, envelope TEXT, estado TEXT NOT NULL,
      reserva TEXT, prazo INTEGER, tentativas INTEGER NOT NULL DEFAULT 0,
      UNIQUE(empresa,aplicacao,evento)
    );
    CREATE INDEX jaade_talk_fila ON jaade_talk_eventos(empresa,aplicacao,canal,estado,id);
    CREATE INDEX jaade_talk_ordem ON jaade_talk_eventos(empresa,aplicacao,canal,conversa,id);
    CREATE TABLE jaade_talk_responsaveis (
      empresa INTEGER NOT NULL, aplicacao TEXT NOT NULL, canal TEXT NOT NULL, conversa TEXT NOT NULL,
      versao INTEGER NOT NULL, dono TEXT NOT NULL,
      PRIMARY KEY(empresa,aplicacao,canal,conversa)
    );
    CREATE TABLE jaade_talk_contatos (
      empresa INTEGER NOT NULL, fonte TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
      contato TEXT NOT NULL, departamento TEXT NOT NULL, usuario TEXT NOT NULL, email_hash TEXT NOT NULL,
      desafio TEXT, tentativas INTEGER NOT NULL, criado INTEGER NOT NULL, expira INTEGER NOT NULL,
      verificado INTEGER, revogado INTEGER, PRIMARY KEY(empresa,fonte,contato)
    );
    CREATE INDEX jaade_talk_limite ON jaade_talk_contatos(empresa,fonte,email_hash,criado);`,
  },
  {
    version: 111,
    descricao: 'Jaade: solicitações locais confirmadas e rascunhos do WhatsApp.',
    sql: `CREATE TABLE jaade_solicitacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, empresa INTEGER NOT NULL, fonte TEXT NOT NULL,
      escopo TEXT NOT NULL, inicio TEXT NOT NULL, evento TEXT NOT NULL,
      estado TEXT NOT NULL CHECK(estado IN ('rascunho','confirmada','cancelada')),
      versao INTEGER NOT NULL, criado INTEGER NOT NULL, atualizado INTEGER NOT NULL,
      conteudo TEXT NOT NULL, UNIQUE(empresa,fonte,escopo,inicio)
    );
    CREATE UNIQUE INDEX jaade_solicitacao_aberta ON jaade_solicitacoes(empresa,fonte,escopo) WHERE estado='rascunho';
    CREATE INDEX jaade_solicitacao_lista ON jaade_solicitacoes(empresa,fonte,atualizado DESC,id DESC);`,
  },
  {
    version: 112,
    descricao: 'Abertura de chamados no SoftExpert: reserva única por incidente ou solicitação e etapas conferidas.',
    sql: `CREATE TABLE softexpert_aberturas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER NOT NULL,
      fonte_id TEXT NOT NULL REFERENCES fontes_historicas(id) ON DELETE CASCADE,
      canal TEXT NOT NULL CHECK(canal IN ('IA-EMAIL','IA-WHATSAPP')),
      chave TEXT NOT NULL,
      referencia TEXT NOT NULL UNIQUE,
      estado TEXT NOT NULL CHECK(estado IN ('reservada','enviando','indeterminada','criada','anexada','concluida','aguardando_automatica','recusada')),
      protocolo TEXT,
      dados_json TEXT NOT NULL,
      itens_json TEXT NOT NULL DEFAULT '[]',
      arquivo_nome TEXT, arquivo_sha256 TEXT, arquivo_bytes INTEGER,
      autor INTEGER, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
      versao INTEGER NOT NULL DEFAULT 1, tentativas INTEGER NOT NULL DEFAULT 0,
      ultimo_erro TEXT, eventos_json TEXT NOT NULL DEFAULT '[]',
      UNIQUE(empresa_id, fonte_id, canal, chave)
    );
    CREATE INDEX softexpert_aberturas_lista ON softexpert_aberturas(empresa_id, fonte_id, atualizado_em DESC);`,
  },
  {
    version: 113,
    descricao: 'Abertura no SoftExpert: chamado (IDPROCESS) gravado no e-mail do Radar e opções do job da Jaade para abrir chamados de e-mail e de WhatsApp (desligadas por padrão) e módulo padrão por produto (Protheus e SoftExpert, comum aos canais) quando o módulo não é identificado.',
    sql: `ALTER TABLE radar_log_emails ADD COLUMN chamado_softexpert TEXT;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_softexpert_em TEXT;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_abertura_id INTEGER;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_tentativa_em TEXT;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_pendencia TEXT;
    ALTER TABLE jade_pa_config ADD COLUMN abertura_email INTEGER NOT NULL DEFAULT 0 CHECK (abertura_email IN (0, 1));
    ALTER TABLE jade_pa_config ADD COLUMN abertura_whatsapp INTEGER NOT NULL DEFAULT 0 CHECK (abertura_whatsapp IN (0, 1));
    ALTER TABLE jade_pa_config ADD COLUMN abertura_email_desde_id INTEGER;
    ALTER TABLE jade_pa_config ADD COLUMN abertura_modulo_padrao TEXT;
    ALTER TABLE jade_pa_config ADD COLUMN abertura_modulo_padrao_se TEXT;`,
  },
  {
    version: 114,
    descricao: 'Jaade PA: serviços direto como IA-RESPONDIDO separados por produto. servicos_responder fica para o Protheus; servicos_responder_se para o SoftExpert (decisão do usuário, 18/12/2026).',
    sql: 'ALTER TABLE jade_pa_config ADD COLUMN servicos_responder_se TEXT DEFAULT NULL;',
  },
  {
    version: 115,
    descricao: 'Abertura no SoftExpert: um chamado por problema do cliente (cliente + assinatura do erro, qualquer ambiente). Repetição com chamado em andamento liga o e-mail e anexa o novo log (no máximo um anexo por dia por chamado); chamado finalizado abre novo citando o anterior (decisão do usuário, 18/12/2026).',
    sql: `ALTER TABLE softexpert_aberturas ADD COLUMN problema TEXT;
    ALTER TABLE softexpert_aberturas ADD COLUMN reincidencia_de TEXT;
    ALTER TABLE softexpert_aberturas ADD COLUMN repeticao_anexo_em TEXT;
    CREATE INDEX softexpert_aberturas_problema ON softexpert_aberturas(empresa_id, fonte_id, problema, id);
    ALTER TABLE radar_log_emails ADD COLUMN chamado_repeticao INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 116,
    descricao: 'Jaade WhatsApp — fila de abertura e aviso do protocolo oficial.',
    sql: `ALTER TABLE jaade_solicitacoes ADD COLUMN idprocess TEXT;
    ALTER TABLE jaade_solicitacoes ADD COLUMN integracao TEXT NOT NULL DEFAULT 'manual';
    ALTER TABLE jaade_solicitacoes ADD COLUMN aviso TEXT;
    ALTER TABLE jaade_solicitacoes ADD COLUMN tentativa_em INTEGER;
    CREATE INDEX jaade_fila_se ON jaade_solicitacoes(empresa,fonte,integracao,aviso,tentativa_em);`,
  },
  {
    version: 117,
    descricao: 'Abertura no SoftExpert: versão da abertura concluída já verificada pelo saneamento (auditoria PA4-G, 19/12/2026, migração autorizada pelo usuário). Só marca de trabalho: o índice parcial guarda apenas as concluídas ainda não verificadas, então o agendador sabe em uma consulta se há saneamento a fazer; outro índice parcial guarda só as aberturas pendentes (nem concluída nem recusada), para o agendador saber se há reconciliação sem ler o histórico. Nunca prova nada: aviso, PA e vínculos continuam exigindo a conferência aprovada no histórico. Aditiva, sem alterar dados existentes.',
    sql: `ALTER TABLE softexpert_aberturas ADD COLUMN prova_versao INTEGER;
    CREATE INDEX softexpert_aberturas_sem_verificacao ON softexpert_aberturas(empresa_id, fonte_id, canal, id)
      WHERE estado='concluida' AND (prova_versao IS NULL OR prova_versao<>versao);
    CREATE INDEX softexpert_aberturas_pendentes ON softexpert_aberturas(empresa_id, fonte_id, canal, id)
      WHERE estado NOT IN ('concluida','recusada');`,
  },
  {
    version: 118,
    descricao: 'Jaade: chave da empresa "Abertura no SoftExpert" sai de IA Gestão › Parâmetros por Empresa para as Configurações da Jaade (decisão do usuário, 19/12/2026, migração autorizada). O valor antigo é copiado na primeira leitura de cada empresa e fica preservado no IAHub para retorno.',
    sql: `CREATE TABLE IF NOT EXISTS jaade_empresa_config (
      empresa_id INTEGER PRIMARY KEY,
      abertura_softexpert INTEGER NOT NULL DEFAULT 0 CHECK (abertura_softexpert IN (0, 1)),
      origem TEXT NOT NULL DEFAULT 'tela' CHECK (origem IN ('tela', 'copia_parametros')),
      atualizado_em TEXT NOT NULL,
      atualizado_por INTEGER
    );`,
  },
  {
    version: 119,
    descricao: 'Jaade: aviso por WhatsApp à equipe quando o job abre chamado pelo e-mail do Radar (nasce desligado; mesmo canal do aviso do PA). Situação do aviso por e-mail do Radar, com os dados do chamado guardados no momento da abertura.',
    sql: `ALTER TABLE jade_pa_config ADD COLUMN aviso_radar INTEGER NOT NULL DEFAULT 0 CHECK (aviso_radar IN (0, 1));
    ALTER TABLE jade_pa_config ADD COLUMN grupos_aviso_radar TEXT;
    ALTER TABLE jade_pa_config ADD COLUMN destinatarios_aviso_radar TEXT;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_aviso TEXT CHECK (chamado_aviso IS NULL OR chamado_aviso IN ('aberto', 'repeticao', 'pendencia', 'simulacao', 'agrupado'));
    ALTER TABLE radar_log_emails ADD COLUMN chamado_aviso_dados TEXT;
    ALTER TABLE radar_log_emails ADD COLUMN chamado_aviso_em TEXT;
    CREATE INDEX IF NOT EXISTS radar_log_emails_aviso_pendente ON radar_log_emails(empresa_id, fonte_id, id)
      WHERE chamado_aviso IS NOT NULL AND chamado_aviso_em IS NULL;`,
  },
  {
    version: 120,
    descricao: 'Jaade no IA Talk: escolha de setor pendente gravada por conversa e versão (sobrevive a reinício; o laço vence o prazo e manda ao setor reserva sem esperar nova mensagem do cliente).',
    sql: `CREATE TABLE IF NOT EXISTS jaade_talk_escolhas_setor (
      empresa INTEGER NOT NULL, aplicacao TEXT NOT NULL, canal TEXT NOT NULL, conversa TEXT NOT NULL,
      versao INTEGER NOT NULL, dados TEXT NOT NULL, aberto_em INTEGER NOT NULL,
      PRIMARY KEY(empresa,aplicacao,canal,conversa)
    );
    CREATE INDEX IF NOT EXISTS jaade_talk_escolhas_prazo ON jaade_talk_escolhas_setor(empresa,aberto_em);`,
  },
  {
    version: 121,
    descricao: 'Jaade PA: registra a origem de abertura do chamado (DYNITSM.TEXTO77: manual, IA-EMAIL ou IA-WHATSAPP) para exibição na grade e na auditoria.',
    sql: `ALTER TABLE jade_pa_execucoes ADD COLUMN origem_canal TEXT DEFAULT NULL;`,
  },
  // ── Merge feature/ia-talk × jaade/paralelismo-pa (23/12/2026) ─────────────────────────────────
  // Produção aplicou as 118–121 acima (jaade/paralelismo-pa, 19–20/12). As 118–121 criadas em
  // paralelo na feature/ia-talk viraram 122–125, e as da estabilização do WhatsApp (122–123)
  // viraram 126–127. Com run(db) idempotente: um banco que já tenha os objetos não falha.
  {
    version: 122,
    descricao: 'Jaade WhatsApp: destinatários da equipe avisados quando um chamado é aberto pelo canal WhatsApp (IA Talk).',
    sql: '-- Coluna criada de forma idempotente em run.',
    run(db) { adicionarColuna(db, 'jade_pa_config', 'destinatarios_aviso_whatsapp', 'TEXT DEFAULT NULL'); },
  },
  {
    version: 123,
    descricao: 'Jaade WhatsApp: rastreio de entrega das notificações ao cliente e ao consultor (abertura emergencial).',
    sql: '-- Colunas criadas de forma idempotente em run.',
    run(db) {
      for (const c of ['aviso_cliente_msg_id TEXT', 'aviso_cliente_status TEXT', 'aviso_cliente_em INTEGER',
        'aviso_consultor_msg_id TEXT', 'aviso_consultor_status TEXT', 'aviso_consultor_em INTEGER']) {
        const [nome, tipo] = c.split(' ');
        adicionarColuna(db, 'jaade_solicitacoes', nome, tipo + ' DEFAULT NULL');
      }
    },
  },
  {
    version: 124,
    descricao: 'Cadastra fonte TOTVS Blog (todos os módulos) desligada por padrão na Central de Notícias.',
    sql: `INSERT OR IGNORE INTO noticias_fontes (empresa_id, sistema, nome, url, observacao, ativa, enviar_sem_data, criado_em, atualizado_em)
      SELECT DISTINCT f.empresa_id, 'TOTVS Protheus', 'TOTVS — Blog (Todos os módulos)', 'https://www.totvs.com/blog/', 'Blog oficial da TOTVS com publicações de Fiscal, Reforma Tributária, RH, Manufatura e demais módulos.', 0, 0, datetime('now'), datetime('now')
      FROM noticias_fontes f;`,
  },
  {
    version: 125,
    descricao: 'Lista de destinatários adicionais para retorno no WhatsApp em Clientes e remetentes.',
    sql: '-- Coluna criada de forma idempotente em run.',
    run(db) { adicionarColuna(db, 'radar_log_clientes', 'destinatarios_whatsapp', 'TEXT DEFAULT NULL'); },
  },
  {
    version: 126,
    descricao: 'Jaade WhatsApp: motivo da revisão, situação própria do anexo (pendente/enviado/falhou com novas tentativas) e referências para a consulta de chamados.',
    // Só colunas novas (todas opcionais) e índices: nenhuma linha existente muda de significado.
    // contato_ref/solicitante_ref guardam HMAC com a chave do servidor, nunca o telefone.
    sql: '-- Colunas e índices criados de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'jaade_solicitacoes', 'erro', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jaade_solicitacoes', 'anexo_status', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jaade_solicitacoes', 'anexo_erro', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jaade_solicitacoes', 'anexo_tentativas', 'INTEGER NOT NULL DEFAULT 0');
      adicionarColuna(db, 'jaade_solicitacoes', 'anexo_proxima_em', 'INTEGER DEFAULT NULL');
      adicionarColuna(db, 'jaade_solicitacoes', 'contato_ref', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jaade_solicitacoes', 'solicitante_ref', 'TEXT DEFAULT NULL');
      db.exec(`CREATE INDEX IF NOT EXISTS jaade_anexo_pendente ON jaade_solicitacoes(empresa,fonte,anexo_status,anexo_proxima_em);
    CREATE INDEX IF NOT EXISTS jaade_consulta_contato ON jaade_solicitacoes(empresa,fonte,contato_ref,criado);
    CREATE INDEX IF NOT EXISTS jaade_consulta_solicitante ON jaade_solicitacoes(empresa,fonte,solicitante_ref,criado);`);
    },
  },
  {
    version: 127,
    descricao: 'Jaade WhatsApp (máquina de estados, chave iatalk.jaade.maquina_v2): etapa da conversa gravada no banco, com dados cifrados e controle de versão.',
    // Tabela nova: o fluxo atual (chave desligada) não lê nem grava aqui.
    sql: `CREATE TABLE IF NOT EXISTS jaade_conversa_estado (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa INTEGER NOT NULL, aplicacao TEXT NOT NULL, canal TEXT NOT NULL, conversa TEXT NOT NULL,
      responsavel_versao INTEGER NOT NULL,
      etapa TEXT NOT NULL,
      dados TEXT NOT NULL,
      versao INTEGER NOT NULL DEFAULT 1,
      criado INTEGER NOT NULL, atualizado INTEGER NOT NULL, expira INTEGER NOT NULL,
      UNIQUE(empresa, aplicacao, canal, conversa)
    );
    CREATE INDEX IF NOT EXISTS jaade_conversa_estado_expira ON jaade_conversa_estado(expira);`,
  },
  {
    version: 128,
    descricao: 'Reconciliação do merge (23/12/2026): garante os objetos das migrações 118–121 de produção em bancos que aplicaram outra numeração. Em produção não muda nada.',
    sql: '-- Objetos garantidos de forma idempotente em run.',
    run(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS jaade_empresa_config (
      empresa_id INTEGER PRIMARY KEY,
      abertura_softexpert INTEGER NOT NULL DEFAULT 0 CHECK (abertura_softexpert IN (0, 1)),
      origem TEXT NOT NULL DEFAULT 'tela' CHECK (origem IN ('tela', 'copia_parametros')),
      atualizado_em TEXT NOT NULL,
      atualizado_por INTEGER
    );`);
      adicionarColuna(db, 'jade_pa_config', 'aviso_radar', 'INTEGER NOT NULL DEFAULT 0 CHECK (aviso_radar IN (0, 1))');
      adicionarColuna(db, 'jade_pa_config', 'grupos_aviso_radar', 'TEXT');
      adicionarColuna(db, 'jade_pa_config', 'destinatarios_aviso_radar', 'TEXT');
      adicionarColuna(db, 'radar_log_emails', 'chamado_aviso', "TEXT CHECK (chamado_aviso IS NULL OR chamado_aviso IN ('aberto', 'repeticao', 'pendencia', 'simulacao', 'agrupado'))");
      adicionarColuna(db, 'radar_log_emails', 'chamado_aviso_dados', 'TEXT');
      adicionarColuna(db, 'radar_log_emails', 'chamado_aviso_em', 'TEXT');
      db.exec(`CREATE INDEX IF NOT EXISTS radar_log_emails_aviso_pendente ON radar_log_emails(empresa_id, fonte_id, id)
      WHERE chamado_aviso IS NOT NULL AND chamado_aviso_em IS NULL;
    CREATE TABLE IF NOT EXISTS jaade_talk_escolhas_setor (
      empresa INTEGER NOT NULL, aplicacao TEXT NOT NULL, canal TEXT NOT NULL, conversa TEXT NOT NULL,
      versao INTEGER NOT NULL, dados TEXT NOT NULL, aberto_em INTEGER NOT NULL,
      PRIMARY KEY(empresa,aplicacao,canal,conversa)
    );
    CREATE INDEX IF NOT EXISTS jaade_talk_escolhas_prazo ON jaade_talk_escolhas_setor(empresa,aberto_em);`);
      adicionarColuna(db, 'jade_pa_execucoes', 'origem_canal', 'TEXT DEFAULT NULL');
    },
  },
  {
    version: 129,
    descricao: 'Jaade: quantidade de e-mails do Radar por ciclo na abertura automática de chamados (antes fixa em 5; padrão 20, faixa 1 a 1000; o job para antes do tempo-limite da tarefa).',
    sql: '-- Coluna garantida de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'jade_pa_config', 'abertura_email_por_ciclo', 'INTEGER NOT NULL DEFAULT 20 CHECK (abertura_email_por_ciclo BETWEEN 1 AND 1000)');
    },
  },
  {
    version: 130,
    descricao: 'Radar: garante radar_log_clientes.destinatarios_whatsapp (vínculo de cliente) e e-mails abertos ao mesmo tempo na abertura automática (padrão 3, 1 a 10).',
    sql: '-- Colunas garantidas de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'radar_log_clientes', 'destinatarios_whatsapp', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jade_pa_config', 'abertura_email_simultaneos', 'INTEGER NOT NULL DEFAULT 3 CHECK (abertura_email_simultaneos BETWEEN 1 AND 10)');
    },
  },
  {
    version: 131,
    descricao: 'Jaade: agendas independentes por empresa, fonte e processo.',
    run(db) {
      db.transaction(() => {
        // O PA mantém suas colunas originais, inclusive o vencimento e a trava.
        adicionarColuna(db, 'jade_pa_config', 'agenda_pausada', 'INTEGER NOT NULL DEFAULT 0');
        adicionarColuna(db, 'jade_pa_config', 'pa_pausado', 'INTEGER NOT NULL DEFAULT 0');
        adicionarColuna(db, 'jade_pa_config', 'pa_saldo_ms', 'INTEGER');
        adicionarColuna(db, 'jade_pa_config', 'agenda_versao', 'INTEGER NOT NULL DEFAULT 0');
        adicionarColuna(db, 'jade_pa_config', 'ciclo_agenda_inicio', 'TEXT');
        adicionarColuna(db, 'jade_pa_config', 'intervalo_aux_original', 'INTEGER');
        db.exec(`
          UPDATE jade_pa_config SET intervalo_aux_original = intervalo_minutos WHERE intervalo_aux_original IS NULL;
          CREATE TABLE IF NOT EXISTS jaade_agendas (
            empresa_id INTEGER NOT NULL, fonte_id TEXT NOT NULL, job TEXT NOT NULL,
            minutos INTEGER NOT NULL CHECK(minutos BETWEEN 1 AND 60),
            proxima_em TEXT, pausada INTEGER NOT NULL DEFAULT 0, saldo_ms INTEGER,
            PRIMARY KEY (empresa_id, fonte_id, job),
            FOREIGN KEY (empresa_id, fonte_id) REFERENCES jade_pa_config(empresa_id, fonte_id) ON DELETE CASCADE
          );
          CREATE TABLE IF NOT EXISTS jaade_agenda_eventos (
            id INTEGER PRIMARY KEY, empresa_id INTEGER NOT NULL, fonte_id TEXT NOT NULL,
            job TEXT NOT NULL, usuario TEXT NOT NULL, acao TEXT NOT NULL,
            em TEXT NOT NULL, minutos INTEGER, resultado TEXT NOT NULL
          );
        `);
      }).immediate();
    },
  },
  {
    version: 132,
    descricao: 'Jaade: referência da execução automática para retentativas das auxiliares.',
    run(db) {
      adicionarColuna(db, 'jaade_agendas', 'execucao_agendada_id', 'INTEGER');
    },
  },
  {
    version: 133,
    descricao: 'Notícias: desliga fontes bloqueadas do TDN e os 4 feeds expirados do rss.app.',
    run(db) {
      db.transaction(() => {
        db.exec(`
          UPDATE noticias_fontes
          SET ativa = 0, atualizado_em = datetime('now')
          WHERE ativa = 1
            AND (
              url LIKE 'https://tdn.totvs.com/%'
              OR url IN (
                'https://rss.app/feeds/MTITCoZl1ogSujl3.xml',
                'https://rss.app/feeds/J3IqSicTdRIEf2FC.xml',
                'https://rss.app/feeds/PSApWvJMIZZsd5V6.xml',
                'https://rss.app/feeds/jA60ZA39EsM7DJwr.xml'
              )
            );
        `);
      }).immediate();
    },
  },
  {
    version: 134,
    descricao: 'Jaade WhatsApp: serviço padrão do Protheus e do SoftExpert quando a IA não identificar o serviço no relato.',
    sql: '-- Colunas criadas de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'jade_pa_config', 'abertura_servico_padrao', 'TEXT DEFAULT NULL');
      adicionarColuna(db, 'jade_pa_config', 'abertura_servico_padrao_se', 'TEXT DEFAULT NULL');
    },
  },
  {
    version: 135,
    descricao: 'Jaade WhatsApp: grupos do IA Command para aviso de chamado aberto pelo WhatsApp.',
    sql: '-- Coluna criada de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'jade_pa_config', 'grupos_aviso_whatsapp', 'TEXT DEFAULT NULL');
    },
  },
  {
    version: 136,
    descricao: 'Jaade WhatsApp: parâmetro aviso_whatsapp_sempre e trava aviso_equipe_em para evitar duplicidade.',
    sql: '-- Colunas criadas de forma idempotente em run.',
    run(db) {
      adicionarColuna(db, 'jade_pa_config', 'aviso_whatsapp_sempre', 'INTEGER NOT NULL DEFAULT 0');
      adicionarColuna(db, 'jaade_solicitacoes', 'aviso_equipe_em', 'INTEGER DEFAULT NULL');
    },
  },
];

module.exports = MIGRATIONS;
