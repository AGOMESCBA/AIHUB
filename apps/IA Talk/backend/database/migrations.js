'use strict';

// Migrações do banco do IA Talk. SÓ o Claude Code cria migrações (uma única
// numeração; ver apps/IA Talk/AGENTS.md). Nunca alterar uma versão já
// publicada: criar a próxima.
//
// C0 cria só o núcleo de identidade e auditoria. Canais, mensagens, eventos e
// aplicações entram nas etapas C1–C4, seguindo docs/contratos.md.

module.exports = [
  {
    versao: 1,
    descricao: 'Núcleo: empresas, usuários, vínculos de usuário com empresa e auditoria',
    sql: `
      CREATE TABLE empresas (
        id              TEXT PRIMARY KEY,
        nome            TEXT NOT NULL,
        documento       TEXT,
        apelido         TEXT COLLATE NOCASE UNIQUE,
        logo_url        TEXT,
        situacao        TEXT NOT NULL DEFAULT 'ativa' CHECK (situacao IN ('ativa', 'inativa')),
        hub_empresa_id  INTEGER UNIQUE,
        criado_em       TEXT NOT NULL,
        atualizado_em   TEXT NOT NULL
      );

      CREATE TABLE usuarios (
        id                        TEXT PRIMARY KEY,
        nome                      TEXT NOT NULL,
        telefone                  TEXT NOT NULL UNIQUE,
        email                     TEXT,
        hub_usuario_id            TEXT UNIQUE,
        administrador_plataforma  INTEGER NOT NULL DEFAULT 0 CHECK (administrador_plataforma IN (0, 1)),
        situacao                  TEXT NOT NULL DEFAULT 'ativo' CHECK (situacao IN ('ativo', 'inativo')),
        ultimo_acesso_em          TEXT,
        criado_em                 TEXT NOT NULL,
        atualizado_em             TEXT NOT NULL
      );

      CREATE TABLE membros (
        id             TEXT PRIMARY KEY,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        usuario_id     TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        papel          TEXT NOT NULL CHECK (papel IN ('admin_empresa', 'supervisor', 'atendente', 'auditor')),
        situacao       TEXT NOT NULL DEFAULT 'ativo' CHECK (situacao IN ('ativo', 'inativo')),
        criado_em      TEXT NOT NULL,
        atualizado_em  TEXT NOT NULL,
        UNIQUE (empresa_id, usuario_id)
      );
      CREATE INDEX idx_membros_usuario ON membros (usuario_id);

      -- empresa_id NULL = ação da administração da plataforma.
      CREATE TABLE auditoria (
        id            TEXT PRIMARY KEY,
        empresa_id    TEXT REFERENCES empresas(id) ON DELETE CASCADE,
        em            TEXT NOT NULL,
        usuario_id    TEXT,
        aplicacao_id  TEXT,
        acao          TEXT NOT NULL,
        alvo_tipo     TEXT,
        alvo_id       TEXT,
        resumo        TEXT,
        ip            TEXT
      );
      CREATE INDEX idx_auditoria_empresa_em ON auditoria (empresa_id, em);
    `,
  },
  {
    versao: 2,
    descricao: 'C1 — sessões, login por código, sites autorizados, e-mail de envio, aplicações e tokens',
    sql: `
      -- Sessão: só o hash do token fica no banco (padrão do chat Protheus).
      CREATE TABLE sessoes (
        id             TEXT PRIMARY KEY,
        token_hash     TEXT NOT NULL UNIQUE,
        usuario_id     TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        origem         TEXT NOT NULL CHECK (origem IN ('telefone', 'hub', 'servidor')),
        criada_em      TEXT NOT NULL,
        ultimo_uso_em  TEXT NOT NULL,
        expira_em      TEXT NOT NULL,
        revogada_em    TEXT,
        ip             TEXT
      );
      CREATE INDEX idx_sessoes_usuario ON sessoes (usuario_id);

      -- Código de login: hash do código e do telefone; nunca o valor.
      CREATE TABLE desafios_login (
        id             TEXT PRIMARY KEY,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        usuario_id     TEXT REFERENCES usuarios(id) ON DELETE CASCADE,
        telefone_hash  TEXT NOT NULL,
        codigo_hash    TEXT,
        enviado_por    TEXT CHECK (enviado_por IN ('whatsapp', 'email', 'nenhum')),
        tentativas     INTEGER NOT NULL DEFAULT 0,
        criado_em      TEXT NOT NULL,
        expira_em      TEXT NOT NULL,
        consumido_em   TEXT,
        ip             TEXT
      );
      CREATE INDEX idx_desafios_telefone ON desafios_login (telefone_hash, criado_em);
      CREATE INDEX idx_desafios_ip ON desafios_login (ip, criado_em);

      CREATE TABLE sites_autorizados (
        empresa_id     TEXT PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        origens        TEXT NOT NULL DEFAULT '[]',
        versao         INTEGER NOT NULL DEFAULT 0,
        atualizado_em  TEXT,
        atualizado_por TEXT
      );

      CREATE TABLE email_envio (
        empresa_id      TEXT PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        tipo            TEXT NOT NULL CHECK (tipo IN ('gmail', 'smtp')),
        email           TEXT NOT NULL,
        senha_cifrada   TEXT,
        smtp_host       TEXT,
        smtp_porta      INTEGER,
        smtp_seguro     INTEGER NOT NULL DEFAULT 1 CHECK (smtp_seguro IN (0, 1)),
        remetente_nome  TEXT,
        situacao        TEXT NOT NULL DEFAULT 'nao_testado' CHECK (situacao IN ('nao_testado', 'testado', 'falhou')),
        atualizado_em   TEXT NOT NULL
      );

      CREATE TABLE aplicacoes (
        id                        TEXT PRIMARY KEY,
        empresa_id                TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nome                      TEXT NOT NULL,
        descricao                 TEXT,
        situacao                  TEXT NOT NULL DEFAULT 'ativa' CHECK (situacao IN ('ativa', 'inativa')),
        escopos                   TEXT NOT NULL DEFAULT '[]',
        webhook_url               TEXT,
        webhook_ativo             INTEGER NOT NULL DEFAULT 0 CHECK (webhook_ativo IN (0, 1)),
        webhook_segredo_cifrado   TEXT,
        criado_em                 TEXT NOT NULL,
        atualizado_em             TEXT NOT NULL
      );
      CREATE INDEX idx_aplicacoes_empresa ON aplicacoes (empresa_id);

      -- canal_id sem chave estrangeira até a C2 criar a tabela de canais.
      CREATE TABLE aplicacao_canais (
        aplicacao_id  TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        canal_id      TEXT NOT NULL,
        PRIMARY KEY (aplicacao_id, canal_id)
      );

      CREATE TABLE aplicacao_tokens (
        id             TEXT PRIMARY KEY,
        aplicacao_id   TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        prefixo        TEXT NOT NULL,
        token_hash     TEXT NOT NULL UNIQUE,
        criado_em      TEXT NOT NULL,
        ultimo_uso_em  TEXT,
        revogado_em    TEXT
      );
      CREATE INDEX idx_aplicacao_tokens_aplicacao ON aplicacao_tokens (aplicacao_id);
    `,
  },
  {
    versao: 3,
    descricao: 'C1 — entrada pelo IAHub (ticket de uso único) e link de primeiro acesso',
    sql: `
      ALTER TABLE empresas ADD COLUMN hub_empresa_nome TEXT;

      -- Ticket assinado pelo IAHub: cada jti vale uma única vez.
      CREATE TABLE tickets_hub_usados (
        jti       TEXT PRIMARY KEY,
        usado_em  TEXT NOT NULL,
        expira_em TEXT NOT NULL
      );

      -- Link de uso único gerado no servidor (primeiro administrador, suporte).
      CREATE TABLE links_acesso (
        id          TEXT PRIMARY KEY,
        token_hash  TEXT NOT NULL UNIQUE,
        usuario_id  TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        criado_em   TEXT NOT NULL,
        expira_em   TEXT NOT NULL,
        usado_em    TEXT
      );
    `,
  },
  {
    versao: 4,
    descricao: 'C2 — canais de WhatsApp, empresas que usam o número, concessão e log do canal',
    sql: `
      CREATE TABLE canais (
        id                     TEXT PRIMARY KEY,
        empresa_dona_id        TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nome                   TEXT NOT NULL,
        numero                 TEXT,
        provedor               TEXT NOT NULL CHECK (provedor IN ('wweb', 'meta')),
        estado                 TEXT NOT NULL DEFAULT 'parado',
        estado_desde           TEXT NOT NULL,
        estado_detalhe         TEXT,
        ligado                 INTEGER NOT NULL DEFAULT 0 CHECK (ligado IN (0, 1)),
        sessao_id              TEXT NOT NULL UNIQUE,
        -- Modo de teste: só grava/aceita mensagens dos números da lista; das demais guarda a contagem.
        modo_teste             INTEGER NOT NULL DEFAULT 1 CHECK (modo_teste IN (0, 1)),
        numeros_teste          TEXT NOT NULL DEFAULT '[]',
        recebidas_descartadas  INTEGER NOT NULL DEFAULT 0,
        ultima_mensagem_em     TEXT,
        criado_em              TEXT NOT NULL,
        atualizado_em          TEXT NOT NULL
      );

      CREATE TABLE canal_empresas (
        canal_id    TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
        empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        padrao      INTEGER NOT NULL DEFAULT 0 CHECK (padrao IN (0, 1)),
        PRIMARY KEY (canal_id, empresa_id)
      );
      CREATE INDEX idx_canal_empresas_empresa ON canal_empresas (empresa_id);

      -- Um único processo segura o número (ficha cresce a cada concessão).
      CREATE TABLE canal_concessoes (
        canal_id    TEXT PRIMARY KEY REFERENCES canais(id) ON DELETE CASCADE,
        dono        TEXT,
        ficha       INTEGER NOT NULL DEFAULT 0,
        valida_ate  TEXT
      );

      CREATE TABLE canal_log (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        canal_id  TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
        em        TEXT NOT NULL,
        tipo      TEXT NOT NULL,
        mensagem  TEXT NOT NULL
      );
      CREATE INDEX idx_canal_log_canal ON canal_log (canal_id, id);
    `,
  },
  {
    versao: 5,
    descricao: 'Rotinas do IAHub na sessão (permissões por usuário e empresa da IA Gestão)',
    sql: `
      -- JSON com as rotinas talk-* liberadas no IAHub para esta pessoa nesta empresa.
      -- NULL = sessão sem origem no Hub (vale o papel do Talk) ou administrador do Hub.
      ALTER TABLE sessoes ADD COLUMN rotinas_hub TEXT;
    `,
  },
  {
    versao: 6,
    descricao: 'Empresas que a pessoa pode vincular a um canal (regra do IA Command, assinada pelo IAHub)',
    sql: `
      -- JSON [{ id, nome }] com ids de empresa do IAHub: IA Talk liberado e rotina talk-canais
      -- (ou administrador do IAHub). NULL = sessão sem origem no Hub.
      ALTER TABLE sessoes ADD COLUMN empresas_canais_hub TEXT;
    `,
  },
  {
    versao: 7,
    descricao: 'C3 — envio de mensagens: fila (outbox), linha do tempo de estados e idempotência da API v1',
    sql: `
      -- Publicado desligado: só a administração da plataforma liga o envio de cada canal.
      ALTER TABLE canais ADD COLUMN envio_habilitado INTEGER NOT NULL DEFAULT 0 CHECK (envio_habilitado IN (0, 1));

      -- Gravada ANTES de sair (outbox): se o Talk cair, a fila continua de onde parou.
      -- destino fica completo só aqui (para enviar); nas respostas sai sempre mascarado.
      CREATE TABLE mensagens (
        id                    TEXT PRIMARY KEY,
        empresa_id            TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
        aplicacao_id          TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL,
        usuario_id            TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        origem                TEXT NOT NULL CHECK (origem IN ('api', 'teste_tela')),
        direcao               TEXT NOT NULL DEFAULT 'saida' CHECK (direcao IN ('saida', 'entrada')),
        destino               TEXT NOT NULL,
        tipo                  TEXT NOT NULL,
        conteudo              TEXT,
        previa                TEXT,
        estado                TEXT NOT NULL,
        tentativas            INTEGER NOT NULL DEFAULT 0,
        proxima_tentativa_em  TEXT,
        id_provedor           TEXT,
        correlacao_id         TEXT,
        metadados             TEXT NOT NULL DEFAULT '{}',
        ultimo_erro           TEXT,
        criada_em             TEXT NOT NULL,
        atualizada_em         TEXT NOT NULL
      );
      CREATE INDEX idx_mensagens_fila ON mensagens (canal_id, estado, criada_em);
      CREATE INDEX idx_mensagens_empresa ON mensagens (empresa_id, criada_em DESC, id DESC);
      CREATE UNIQUE INDEX idx_mensagens_provedor ON mensagens (canal_id, id_provedor) WHERE id_provedor IS NOT NULL;

      CREATE TABLE mensagem_estados (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        mensagem_id  TEXT NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
        estado       TEXT NOT NULL,
        em           TEXT NOT NULL,
        detalhe      TEXT
      );
      CREATE INDEX idx_mensagem_estados ON mensagem_estados (mensagem_id, id);

      -- Idempotency-Key da API v1: mesma chave + mesmo corpo = mesma resposta (24 h).
      CREATE TABLE idempotencia (
        aplicacao_id  TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        chave         TEXT NOT NULL,
        impressao     TEXT NOT NULL,
        mensagem_id   TEXT NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
        criado_em     TEXT NOT NULL,
        PRIMARY KEY (aplicacao_id, chave)
      );
    `,
  },
  {
    versao: 8,
    descricao: 'Regras do canal na tela: envio e recebimento separados (antes uma chave só, modo_teste)',
    sql: `
      -- envio_modo: desligado | teste (só a lista) | qualquer. recebimento_modo: teste (só a lista) | todos.
      -- modo_teste e envio_habilitado ficam só por compatibilidade (não são mais lidos).
      ALTER TABLE canais ADD COLUMN envio_modo TEXT NOT NULL DEFAULT 'desligado' CHECK (envio_modo IN ('desligado', 'teste', 'qualquer'));
      ALTER TABLE canais ADD COLUMN recebimento_modo TEXT NOT NULL DEFAULT 'teste' CHECK (recebimento_modo IN ('teste', 'todos'));
      UPDATE canais SET
        envio_modo = CASE WHEN envio_habilitado = 0 THEN 'desligado' WHEN modo_teste = 1 THEN 'teste' ELSE 'qualquer' END,
        recebimento_modo = CASE WHEN modo_teste = 1 THEN 'teste' ELSE 'todos' END;
    `,
  },
  {
    versao: 9,
    descricao: 'Terminal mostra o texto enviado sem gravá-lo no log: a linha guarda só a referência da mensagem',
    sql: `
      -- O texto fica na mensagem (com controle por empresa); o log continua sem texto (AGENTS.md).
      ALTER TABLE canal_log ADD COLUMN mensagem_id TEXT;
    `,
  },
  {
    versao: 10,
    descricao: 'C9 — atendimento: setores, contatos, conversas, chamados do sistema de origem, retornos; origem das mensagens ampliada',
    copiaAntes: true,
    semChavesEstrangeiras: true,
    executar(db) {
      // 1) mensagens: o CHECK de origem só muda recriando a tabela (procedimento oficial do SQLite).
      //    'atendimento' = resposta do atendente; 'automatica' = aviso de fora do horário.
      const COLUNAS = `id, empresa_id, canal_id, aplicacao_id, usuario_id, origem, direcao, destino, tipo, conteudo, previa, estado,
        tentativas, proxima_tentativa_em, id_provedor, correlacao_id, metadados, ultimo_erro, criada_em, atualizada_em`;
      const antes = db.prepare('SELECT COUNT(*) AS n FROM mensagens').get().n;
      db.exec(`
        CREATE TABLE mensagens_v10 (
          id                    TEXT PRIMARY KEY,
          empresa_id            TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
          aplicacao_id          TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL,
          usuario_id            TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
          origem                TEXT NOT NULL CHECK (origem IN ('api', 'teste_tela', 'atendimento', 'automatica')),
          direcao               TEXT NOT NULL DEFAULT 'saida' CHECK (direcao IN ('saida', 'entrada')),
          destino               TEXT NOT NULL,
          tipo                  TEXT NOT NULL,
          conteudo              TEXT,
          previa                TEXT,
          estado                TEXT NOT NULL,
          tentativas            INTEGER NOT NULL DEFAULT 0,
          proxima_tentativa_em  TEXT,
          id_provedor           TEXT,
          correlacao_id         TEXT,
          metadados             TEXT NOT NULL DEFAULT '{}',
          ultimo_erro           TEXT,
          criada_em             TEXT NOT NULL,
          atualizada_em         TEXT NOT NULL
        );
        INSERT INTO mensagens_v10 (${COLUNAS}) SELECT ${COLUNAS} FROM mensagens;
      `);
      const depois = db.prepare('SELECT COUNT(*) AS n FROM mensagens_v10').get().n;
      if (depois !== antes) throw new Error(`Migração 10: ${antes} mensagens antes e ${depois} depois da cópia; nada foi gravado.`);
      db.exec(`
        DROP TABLE mensagens;
        ALTER TABLE mensagens_v10 RENAME TO mensagens;
        CREATE INDEX idx_mensagens_fila ON mensagens (canal_id, estado, criada_em);
        CREATE INDEX idx_mensagens_empresa ON mensagens (empresa_id, criada_em DESC, id DESC);
        CREATE UNIQUE INDEX idx_mensagens_provedor ON mensagens (canal_id, id_provedor) WHERE id_provedor IS NOT NULL;
      `);

      // 2) Atendimento (docs/contratos.md §8). Tudo publicado desligado: canal nasce 'integracao'.
      db.exec(`
        CREATE TABLE setores (
          id             TEXT PRIMARY KEY,
          empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          codigo         TEXT NOT NULL,
          nome           TEXT NOT NULL,
          descricao      TEXT NOT NULL DEFAULT '',
          situacao       TEXT NOT NULL DEFAULT 'ativo' CHECK (situacao IN ('ativo', 'inativo')),
          horario        TEXT NOT NULL DEFAULT '{"ligado":false,"fuso":"America/Cuiaba","dias":[]}',
          fora_horario   TEXT NOT NULL DEFAULT '{"ligado":false,"texto":""}',
          versao         INTEGER NOT NULL DEFAULT 1,
          criado_em      TEXT NOT NULL,
          atualizado_em  TEXT NOT NULL,
          UNIQUE (empresa_id, codigo)
        );
        CREATE UNIQUE INDEX idx_setores_nome ON setores (empresa_id, nome COLLATE NOCASE);

        CREATE TABLE setor_membros (
          setor_id    TEXT NOT NULL REFERENCES setores(id) ON DELETE CASCADE,
          usuario_id  TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
          PRIMARY KEY (setor_id, usuario_id)
        );
        CREATE INDEX idx_setor_membros_usuario ON setor_membros (usuario_id);

        ALTER TABLE canais ADD COLUMN uso TEXT NOT NULL DEFAULT 'integracao' CHECK (uso IN ('integracao', 'atendimento', 'compartilhado'));
        ALTER TABLE canais ADD COLUMN atendimento_empresa_id TEXT REFERENCES empresas(id) ON DELETE SET NULL;
        ALTER TABLE canais ADD COLUMN setor_padrao_id TEXT REFERENCES setores(id) ON DELETE SET NULL;

        -- Contato é por empresa: o mesmo telefone em duas empresas são dois contatos.
        CREATE TABLE contatos (
          id             TEXT PRIMARY KEY,
          empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          telefone       TEXT NOT NULL,
          nome           TEXT NOT NULL,
          nome_whatsapp  TEXT,
          criado_em      TEXT NOT NULL,
          atualizado_em  TEXT NOT NULL,
          UNIQUE (empresa_id, telefone)
        );

        CREATE TABLE protocolos (
          empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          ano         INTEGER NOT NULL,
          ultimo      INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (empresa_id, ano)
        );

        CREATE TABLE conversas (
          id                           TEXT PRIMARY KEY,
          empresa_id                   TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          protocolo                    TEXT NOT NULL,
          canal_id                     TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
          contato_id                   TEXT NOT NULL REFERENCES contatos(id) ON DELETE CASCADE,
          setor_id                     TEXT NOT NULL REFERENCES setores(id),
          responsavel_id               TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
          situacao                     TEXT NOT NULL DEFAULT 'aberta' CHECK (situacao IN ('aberta', 'encerrada')),
          prioridade                   TEXT NOT NULL DEFAULT 'normal' CHECK (prioridade IN ('normal', 'alta')),
          nao_lidas                    INTEGER NOT NULL DEFAULT 0,
          etiquetas                    TEXT NOT NULL DEFAULT '[]',
          motivo_encerramento          TEXT,
          ultimo_aviso_fora_horario_em TEXT,
          aberta_em                    TEXT NOT NULL,
          atualizada_em                TEXT NOT NULL,
          encerrada_em                 TEXT,
          UNIQUE (empresa_id, protocolo)
        );
        -- No máximo uma conversa aberta por contato em cada número (vale até com duas mensagens chegando juntas).
        CREATE UNIQUE INDEX idx_conversas_uma_aberta ON conversas (canal_id, contato_id) WHERE situacao = 'aberta';
        CREATE INDEX idx_conversas_lista ON conversas (empresa_id, situacao, setor_id, atualizada_em DESC);
        CREATE INDEX idx_conversas_contato ON conversas (contato_id, aberta_em);

        -- Texto do atendimento fica aqui (nunca no log). Saída aponta para a mensagem da fila (estado vem dela).
        CREATE TABLE conversa_itens (
          id           TEXT PRIMARY KEY,
          conversa_id  TEXT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
          categoria    TEXT NOT NULL CHECK (categoria IN ('mensagem', 'nota', 'evento')),
          direcao      TEXT CHECK (direcao IN ('entrada', 'saida')),
          autor_tipo   TEXT NOT NULL CHECK (autor_tipo IN ('contato', 'atendente', 'sistema', 'ia')),
          autor_id     TEXT,
          autor_nome   TEXT NOT NULL,
          tipo         TEXT,
          texto        TEXT,
          mensagem_id  TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
          id_provedor  TEXT,
          em           TEXT NOT NULL
        );
        CREATE INDEX idx_conversa_itens ON conversa_itens (conversa_id, em, id);
        CREATE INDEX idx_conversa_itens_mensagem ON conversa_itens (mensagem_id) WHERE mensagem_id IS NOT NULL;

        -- Chamado do sistema de origem ligado à conversa (§8.9). Cada aplicação só vê os seus.
        CREATE TABLE conversa_referencias (
          conversa_id   TEXT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
          aplicacao_id  TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
          sistema       TEXT NOT NULL,
          ref_id        TEXT NOT NULL,
          titulo        TEXT,
          link          TEXT,
          criado_em     TEXT NOT NULL,
          PRIMARY KEY (conversa_id, aplicacao_id, sistema, ref_id)
        );
        CREATE INDEX idx_referencias_chamado ON conversa_referencias (aplicacao_id, sistema, ref_id);

        CREATE TABLE respostas_rapidas (
          id             TEXT PRIMARY KEY,
          empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          atalho         TEXT NOT NULL,
          titulo         TEXT NOT NULL,
          texto          TEXT NOT NULL,
          setor_id       TEXT REFERENCES setores(id) ON DELETE SET NULL,
          situacao       TEXT NOT NULL DEFAULT 'ativa' CHECK (situacao IN ('ativa', 'inativa')),
          atualizado_em  TEXT NOT NULL,
          UNIQUE (empresa_id, atalho)
        );

        -- Retornos para o sistema de origem: ficam até ele confirmar (pelo menos uma vez).
        CREATE TABLE retornos (
          id                  TEXT PRIMARY KEY,
          aplicacao_id        TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
          empresa_id          TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
          tipo                TEXT NOT NULL,
          em                  TEXT NOT NULL,
          conversa_id         TEXT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
          conversa_protocolo  TEXT NOT NULL,
          conversa_situacao   TEXT NOT NULL,
          dados               TEXT NOT NULL DEFAULT '{}',
          confirmado_em       TEXT
        );
        CREATE INDEX idx_retornos_pendentes ON retornos (aplicacao_id, em, id) WHERE confirmado_em IS NULL;
      `);
    },
  },
  {
    versao: 11,
    descricao: 'Mensagens pendentes de decisão no número compartilhado',
    sql: `CREATE TABLE IF NOT EXISTS atendimento_entradas_pendentes (
      canal_id TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      mensagem_id TEXT NOT NULL,
      dados TEXT NOT NULL,
      criada_em TEXT NOT NULL,
      ultima_tentativa_em TEXT,
      tentativas INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (canal_id, mensagem_id)
    );
    CREATE INDEX IF NOT EXISTS idx_atendimento_entradas_pendentes ON atendimento_entradas_pendentes (criada_em);`,
  },
  {
    // Onda 1 (contratos.md §9). Só acrescenta: JSON vazio (NULL) = valores padrão de
    // atendimento/config-onda1.js, que nascem desligados. Conversa em triagem = triagem_desde preenchido.
    versao: 12,
    descricao: 'Onda 1: configuração do setor, menu de setores no canal e triagem da conversa',
    sql: `ALTER TABLE setores ADD COLUMN menu TEXT;
    ALTER TABLE setores ADD COLUMN distribuicao TEXT;
    ALTER TABLE setores ADD COLUMN alertas TEXT;
    ALTER TABLE setores ADD COLUMN sla TEXT;
    ALTER TABLE setores ADD COLUMN pesquisa TEXT;
    ALTER TABLE canais ADD COLUMN menu TEXT;
    ALTER TABLE conversas ADD COLUMN triagem_desde TEXT;
    ALTER TABLE conversas ADD COLUMN triagem_tentativas INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS idx_conversas_triagem ON conversas (triagem_desde) WHERE triagem_desde IS NOT NULL;`,
  },
  {
    // Política de atendimento da empresa (§9.10): padrão que vale para todos os setores que não
    // personalizaram o bloco. Sem linha = padrões do sistema (desligados).
    versao: 13,
    descricao: 'Política de atendimento da empresa (padrão para todos os setores)',
    sql: `CREATE TABLE IF NOT EXISTS atendimento_politica (
      empresa_id     TEXT PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
      blocos         TEXT NOT NULL DEFAULT '{}',
      versao         INTEGER NOT NULL DEFAULT 1,
      atualizado_em  TEXT NOT NULL
    );`,
  },
  {
    // P1 (§10): mídia no atendimento e na API. Arquivo cifrado em disco (caminho relativo à pasta de
    // dados); no banco só a descrição. Sem caminho = não guardado (motivo) ou já apagado pelo prazo.
    versao: 14,
    descricao: 'Mídia: arquivos recebidos e enviados (áudio, imagem, documento)',
    sql: `CREATE TABLE IF NOT EXISTS midias (
      id           TEXT PRIMARY KEY,
      empresa_id   TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
      canal_id     TEXT REFERENCES canais(id) ON DELETE SET NULL,
      conversa_id  TEXT REFERENCES conversas(id) ON DELETE SET NULL,
      direcao      TEXT NOT NULL CHECK (direcao IN ('entrada', 'saida')),
      nome         TEXT NOT NULL,
      mime         TEXT,
      tamanho      INTEGER NOT NULL DEFAULT 0,
      voz          INTEGER NOT NULL DEFAULT 0 CHECK (voz IN (0, 1)),
      sha256       TEXT,
      caminho      TEXT,
      motivo       TEXT CHECK (motivo IS NULL OR motivo IN ('grande', 'recusado', 'falhou')),
      criada_em    TEXT NOT NULL,
      expira_em    TEXT NOT NULL,
      apagada_em   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_midias_expira ON midias (expira_em) WHERE caminho IS NOT NULL AND apagada_em IS NULL;
    ALTER TABLE conversa_itens ADD COLUMN midia_id TEXT REFERENCES midias(id) ON DELETE SET NULL;
    ALTER TABLE mensagens ADD COLUMN midia_id TEXT REFERENCES midias(id) ON DELETE SET NULL;`,
  },
  {
    // P2: ponto de controle do recebimento. Na reconexão o canal recupera o que chegou depois dele
    // (no máximo 24 h); sem ponto (número novo) nada antigo é importado.
    versao: 15,
    descricao: 'Recebimento: até quando o canal já recebeu (recuperar o que chegou com o canal fora)',
    sql: 'ALTER TABLE canais ADD COLUMN recebido_ate TEXT;',
  },
  {
    // Modelo híbrido: a classificação nasce institucional para preservar integralmente os canais
    // existentes. Sem linhas em canal_setores, o número institucional atende todos os setores.
    versao: 16,
    descricao: 'Atuação híbrida: números institucionais por setor e números individuais por usuário',
    sql: `ALTER TABLE canais ADD COLUMN tipo_numero TEXT NOT NULL DEFAULT 'institucional'
      CHECK (tipo_numero IN ('institucional', 'individual'));
    ALTER TABLE canais ADD COLUMN titular_usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL;

    CREATE TABLE canal_setores (
      canal_id    TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
      setor_id    TEXT NOT NULL REFERENCES setores(id) ON DELETE CASCADE,
      PRIMARY KEY (canal_id, setor_id)
    );
    CREATE INDEX idx_canal_setores_empresa ON canal_setores (empresa_id, canal_id);

    CREATE TABLE canal_autorizacoes (
      empresa_id    TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
      canal_id      TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      usuario_id    TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      pode_ver      INTEGER NOT NULL DEFAULT 0 CHECK (pode_ver IN (0, 1)),
      pode_enviar   INTEGER NOT NULL DEFAULT 0 CHECK (pode_enviar IN (0, 1)),
      origem        TEXT NOT NULL DEFAULT 'concedida' CHECK (origem IN ('titular', 'concedida')),
      concedida_por TEXT,
      concedida_em  TEXT NOT NULL,
      revogada_em   TEXT,
      revogada_por  TEXT,
      PRIMARY KEY (empresa_id, canal_id, usuario_id)
    );
    CREATE INDEX idx_canal_autorizacoes_usuario ON canal_autorizacoes (usuario_id, empresa_id);`,
  },
  {
    // Grupos corporativos (§15). Oficializa o esquema da prova (backend/grupos/registro-grupo.js:
    // mesmos nomes e colunas) e acrescenta cadastro, situação, setores, autorizações por grupo,
    // participantes, ponto de recuperação e associação com o atendimento. Só cria: nenhum grupo,
    // autorização ou participante nasce aqui. As garantias entre empresas ficam no próprio banco
    // (chaves compostas e gatilhos), além das rotas.
    versao: 17,
    descricao: 'Grupos corporativos: cadastro, sessões que observam, permissões, mensagens e associação com o atendimento',
    sql: `
    -- Chaves compostas: setor e conversa só se ligam a registros da MESMA empresa.
    CREATE UNIQUE INDEX idx_setores_id_empresa ON setores (id, empresa_id);

    -- Conversa do WhatsApp (individual ou grupo). Grupo: importacao 'corporativa' = cadastrado;
    -- 'ignorada' = classificação removida (histórico fica). situacao 'inativa' = não grava nada novo.
    CREATE TABLE conversas_whatsapp (
      id                TEXT PRIMARY KEY,
      empresa_id        TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
      tipo              TEXT NOT NULL CHECK (tipo IN ('individual', 'grupo')),
      canal_id          TEXT REFERENCES canais(id) ON DELETE CASCADE,
      contato_id        TEXT REFERENCES contatos(id) ON DELETE CASCADE,
      grupo_ref         TEXT,
      nome              TEXT,
      importacao        TEXT NOT NULL CHECK (importacao IN ('corporativa', 'pendente', 'ignorada')),
      situacao          TEXT NOT NULL DEFAULT 'ativa' CHECK (situacao IN ('ativa', 'inativa')),
      situacao_desde    TEXT,
      classificada_por  TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      classificada_em   TEXT,
      atualizada_por    TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      criada_em         TEXT NOT NULL,
      atualizada_em     TEXT NOT NULL,
      CHECK ((tipo = 'grupo' AND grupo_ref IS NOT NULL AND canal_id IS NULL AND contato_id IS NULL)
          OR (tipo = 'individual' AND grupo_ref IS NULL AND canal_id IS NOT NULL AND contato_id IS NOT NULL)),
      -- "<dígitos>[-<dígitos>]@g.us", como o provedor entrega.
      CHECK (grupo_ref IS NULL OR (grupo_ref GLOB '[0-9]*@g.us' AND substr(grupo_ref, 1, length(grupo_ref) - 5) NOT GLOB '*[^0-9-]*')),
      -- Grupo sem classificação corporativa nunca fica ativo.
      CHECK (tipo <> 'grupo' OR importacao = 'corporativa' OR situacao = 'inativa')
    );
    CREATE UNIQUE INDEX idx_cw_id_empresa ON conversas_whatsapp (id, empresa_id);
    CREATE UNIQUE INDEX idx_cw_grupo ON conversas_whatsapp (empresa_id, grupo_ref) WHERE tipo = 'grupo';
    CREATE UNIQUE INDEX idx_cw_individual ON conversas_whatsapp (canal_id, contato_id) WHERE tipo = 'individual';
    -- Um grupo ativo pertence a uma única empresa (sem ambiguidade entre empresas).
    CREATE UNIQUE INDEX idx_cw_grupo_ativo ON conversas_whatsapp (grupo_ref)
      WHERE tipo = 'grupo' AND importacao = 'corporativa' AND situacao = 'ativa';

    -- Sessões (canais) que observam a conversa. participa: o número está hoje no grupo (provedor);
    -- observa: o administrador habilitou este número para o grupo. recebido_ate: ponto de recuperação.
    CREATE TABLE conversa_canais (
      conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
      canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      participa             INTEGER NOT NULL DEFAULT 1 CHECK (participa IN (0, 1)),
      observa               INTEGER NOT NULL DEFAULT 1 CHECK (observa IN (0, 1)),
      primeira_vez_em       TEXT NOT NULL,
      ultima_vez_em         TEXT NOT NULL,
      saiu_em               TEXT,
      recebido_ate          TEXT,
      recebido_ate_id       TEXT,
      PRIMARY KEY (conversa_whatsapp_id, canal_id)
    );
    CREATE INDEX idx_conversa_canais_canal ON conversa_canais (canal_id);
    CREATE TRIGGER trg_conversa_canais_empresa_ins BEFORE INSERT ON conversa_canais
      WHEN NOT EXISTS (SELECT 1 FROM conversas_whatsapp cw JOIN canais c ON c.id = NEW.canal_id
        WHERE cw.id = NEW.conversa_whatsapp_id
          AND (c.empresa_dona_id = cw.empresa_id
               OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = cw.empresa_id)))
      BEGIN SELECT RAISE(ABORT, 'canal_fora_da_empresa'); END;
    CREATE TRIGGER trg_conversa_canais_empresa_upd BEFORE UPDATE OF canal_id, conversa_whatsapp_id ON conversa_canais
      WHEN NOT EXISTS (SELECT 1 FROM conversas_whatsapp cw JOIN canais c ON c.id = NEW.canal_id
        WHERE cw.id = NEW.conversa_whatsapp_id
          AND (c.empresa_dona_id = cw.empresa_id
               OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = cw.empresa_id)))
      BEGIN SELECT RAISE(ABORT, 'canal_fora_da_empresa'); END;

    -- Grupos que a sessão encontrou no WhatsApp: só metadados (nome e quantidade), nunca conteúdo
    -- nem a lista de participantes de um grupo não corporativo.
    CREATE TABLE grupos_detectados (
      canal_id       TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      grupo_ref      TEXT NOT NULL CHECK (grupo_ref GLOB '[0-9]*@g.us' AND substr(grupo_ref, 1, length(grupo_ref) - 5) NOT GLOB '*[^0-9-]*'),
      nome           TEXT,
      participantes  INTEGER CHECK (participantes IS NULL OR participantes >= 0),
      participa      INTEGER NOT NULL DEFAULT 1 CHECK (participa IN (0, 1)),
      detectado_em   TEXT NOT NULL,
      visto_em       TEXT NOT NULL,
      saiu_em        TEXT,
      PRIMARY KEY (canal_id, grupo_ref)
    );
    CREATE INDEX idx_grupos_detectados_grupo ON grupos_detectados (grupo_ref);

    -- Setores autorizados a atender o grupo (todos da empresa do grupo).
    CREATE TABLE grupo_setores (
      conversa_whatsapp_id  TEXT NOT NULL,
      empresa_id            TEXT NOT NULL,
      setor_id              TEXT NOT NULL,
      incluido_por          TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      incluido_em           TEXT NOT NULL,
      PRIMARY KEY (conversa_whatsapp_id, setor_id),
      FOREIGN KEY (conversa_whatsapp_id, empresa_id) REFERENCES conversas_whatsapp (id, empresa_id) ON DELETE CASCADE,
      FOREIGN KEY (setor_id, empresa_id) REFERENCES setores (id, empresa_id) ON DELETE CASCADE
    );

    -- Quem vê e quem envia no grupo. Só membros da empresa do grupo; enviar exige ver; papel não concede.
    CREATE TABLE grupo_autorizacoes (
      conversa_whatsapp_id  TEXT NOT NULL,
      empresa_id            TEXT NOT NULL,
      usuario_id            TEXT NOT NULL,
      pode_ver              INTEGER NOT NULL DEFAULT 0 CHECK (pode_ver IN (0, 1)),
      pode_enviar           INTEGER NOT NULL DEFAULT 0 CHECK (pode_enviar IN (0, 1)),
      concedida_por         TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      concedida_em          TEXT NOT NULL,
      revogada_em           TEXT,
      revogada_por          TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      PRIMARY KEY (conversa_whatsapp_id, usuario_id),
      CHECK (pode_enviar = 0 OR pode_ver = 1),
      FOREIGN KEY (conversa_whatsapp_id, empresa_id) REFERENCES conversas_whatsapp (id, empresa_id) ON DELETE CASCADE,
      FOREIGN KEY (empresa_id, usuario_id) REFERENCES membros (empresa_id, usuario_id) ON DELETE CASCADE
    );
    CREATE INDEX idx_grupo_autorizacoes_usuario ON grupo_autorizacoes (usuario_id, empresa_id);

    -- Participantes conhecidos de um grupo cadastrado: telefone (@c.us) OU código interno (@lid).
    CREATE TABLE grupo_participantes (
      id                    TEXT PRIMARY KEY,
      conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
      telefone              TEXT CHECK (telefone IS NULL OR (telefone <> '' AND telefone NOT GLOB '*[^0-9]*')),
      lid                   TEXT CHECK (lid IS NULL OR (lid <> '' AND lid NOT GLOB '*[^0-9]*')),
      nome                  TEXT,
      administrador         INTEGER NOT NULL DEFAULT 0 CHECK (administrador IN (0, 1)),
      primeira_vez_em       TEXT NOT NULL,
      ultima_vez_em         TEXT NOT NULL,
      saiu_em               TEXT,
      CHECK ((telefone IS NULL) <> (lid IS NULL))
    );
    CREATE UNIQUE INDEX idx_grupo_participantes_telefone ON grupo_participantes (conversa_whatsapp_id, telefone) WHERE telefone IS NOT NULL;
    CREATE UNIQUE INDEX idx_grupo_participantes_lid ON grupo_participantes (conversa_whatsapp_id, lid) WHERE lid IS NOT NULL;

    -- Mensagem canônica da conversa e observações por sessão (esquema da prova, §1.3).
    -- atendimento_id/associacao: a que atendimento (tabela conversas) a mensagem pertence.
    CREATE TABLE conversa_mensagens (
      id                    TEXT PRIMARY KEY,
      conversa_whatsapp_id  TEXT NOT NULL REFERENCES conversas_whatsapp(id) ON DELETE CASCADE,
      direcao               TEXT NOT NULL CHECK (direcao IN ('entrada', 'saida')),
      origem                TEXT NOT NULL CHECK (origem IN ('recebida', 'central', 'fora_da_central', 'desconhecida')),
      autor_tipo            TEXT NOT NULL CHECK (autor_tipo IN ('participante', 'proprio', 'desconhecido')),
      autor_telefone        TEXT,
      autor_lid             TEXT,
      tipo                  TEXT NOT NULL,
      texto                 TEXT,
      midia_id              TEXT REFERENCES midias(id) ON DELETE SET NULL,
      em                    TEXT NOT NULL,
      mensagem_id           TEXT REFERENCES mensagens(id) ON DELETE SET NULL,
      identificacao         TEXT NOT NULL DEFAULT 'completa' CHECK (identificacao IN ('completa', 'formato_desconhecido', 'sem_identificador')),
      chave_dedup           TEXT,
      chave_versao          INTEGER,
      possivel_duplicata_de TEXT REFERENCES conversa_mensagens(id) ON DELETE SET NULL,
      atendimento_id        TEXT REFERENCES conversas(id) ON DELETE SET NULL,
      associacao            TEXT NOT NULL DEFAULT 'pendente'
                            CHECK (associacao IN ('pendente', 'ambigua', 'automatica', 'manual', 'sem_atendimento')),
      associada_por         TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
      associada_em          TEXT,
      criada_em             TEXT NOT NULL,
      CHECK (autor_telefone IS NULL OR autor_lid IS NULL)
    );
    CREATE INDEX idx_cm_conversa ON conversa_mensagens (conversa_whatsapp_id, em);
    CREATE INDEX idx_cm_atendimento ON conversa_mensagens (atendimento_id) WHERE atendimento_id IS NOT NULL;
    CREATE INDEX idx_cm_duplicata ON conversa_mensagens (possivel_duplicata_de) WHERE possivel_duplicata_de IS NOT NULL;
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

    CREATE TABLE observacoes_sem_identificador (
      id                    TEXT PRIMARY KEY,
      canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
      conversa_mensagem_id  TEXT NOT NULL REFERENCES conversa_mensagens(id) ON DELETE CASCADE,
      via                   TEXT NOT NULL CHECK (via IN ('evento', 'recuperacao', 'criacao', 'envio')),
      observada_em          TEXT NOT NULL
    );
    CREATE INDEX idx_osi_mensagem ON observacoes_sem_identificador (conversa_mensagem_id);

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

    -- Conteúdo de grupo só entra com o grupo cadastrado e ativo (defesa no banco, além do processamento).
    CREATE TRIGGER trg_cm_grupo_ativo BEFORE INSERT ON conversa_mensagens
      WHEN EXISTS (SELECT 1 FROM conversas_whatsapp cw WHERE cw.id = NEW.conversa_whatsapp_id AND cw.tipo = 'grupo'
                   AND NOT (cw.importacao = 'corporativa' AND cw.situacao = 'ativa'))
      BEGIN SELECT RAISE(ABORT, 'grupo_nao_corporativo'); END;
    CREATE TRIGGER trg_gp_grupo_ativo BEFORE INSERT ON grupo_participantes
      WHEN NOT EXISTS (SELECT 1 FROM conversas_whatsapp cw WHERE cw.id = NEW.conversa_whatsapp_id AND cw.tipo = 'grupo'
                       AND cw.importacao = 'corporativa' AND cw.situacao = 'ativa')
      BEGIN SELECT RAISE(ABORT, 'grupo_nao_corporativo'); END;

    -- Atendimento (tabela conversas) da conversa do WhatsApp: mesma empresa sempre.
    ALTER TABLE conversas ADD COLUMN conversa_whatsapp_id TEXT REFERENCES conversas_whatsapp(id) ON DELETE SET NULL;
    CREATE INDEX idx_conversas_whatsapp ON conversas (conversa_whatsapp_id) WHERE conversa_whatsapp_id IS NOT NULL;
    CREATE TRIGGER trg_conversas_cw_empresa_ins BEFORE INSERT ON conversas
      WHEN NEW.conversa_whatsapp_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM conversas_whatsapp cw WHERE cw.id = NEW.conversa_whatsapp_id AND cw.empresa_id = NEW.empresa_id)
      BEGIN SELECT RAISE(ABORT, 'atendimento_fora_da_empresa'); END;
    CREATE TRIGGER trg_conversas_cw_empresa_upd BEFORE UPDATE OF conversa_whatsapp_id, empresa_id ON conversas
      WHEN NEW.conversa_whatsapp_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM conversas_whatsapp cw WHERE cw.id = NEW.conversa_whatsapp_id AND cw.empresa_id = NEW.empresa_id)
      BEGIN SELECT RAISE(ABORT, 'atendimento_fora_da_empresa'); END;

    -- Mensagem só se associa a atendimento da mesma conversa do WhatsApp (logo, da mesma empresa).
    CREATE TRIGGER trg_cm_atendimento_ins BEFORE INSERT ON conversa_mensagens
      WHEN NEW.atendimento_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM conversas a WHERE a.id = NEW.atendimento_id AND a.conversa_whatsapp_id = NEW.conversa_whatsapp_id)
      BEGIN SELECT RAISE(ABORT, 'atendimento_de_outra_conversa'); END;
    CREATE TRIGGER trg_cm_atendimento_upd BEFORE UPDATE OF atendimento_id, conversa_whatsapp_id ON conversa_mensagens
      WHEN NEW.atendimento_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM conversas a WHERE a.id = NEW.atendimento_id AND a.conversa_whatsapp_id = NEW.conversa_whatsapp_id)
      BEGIN SELECT RAISE(ABORT, 'atendimento_de_outra_conversa'); END;

    -- Item da linha do tempo do atendimento que espelha a mensagem canônica (§1.4).
    ALTER TABLE conversa_itens ADD COLUMN conversa_mensagem_id TEXT REFERENCES conversa_mensagens(id) ON DELETE SET NULL;
    CREATE INDEX idx_conversa_itens_cm ON conversa_itens (conversa_mensagem_id) WHERE conversa_mensagem_id IS NOT NULL;`,
  },
  {
    versao: 18,
    descricao: 'Estado de leitura dos itens de grupo',
    sql: `ALTER TABLE conversa_itens ADD COLUMN grupo_nao_lida INTEGER CHECK (grupo_nao_lida IN (0, 1));`,
  },
  {
    versao: 19,
    descricao: 'Preservação das mídias sem expiração automática',
    sql: `
      UPDATE midias SET expira_em = '9999-12-31T23:59:59.999Z'
        WHERE caminho IS NOT NULL AND apagada_em IS NULL;
      -- IF NOT EXISTS: o retorno de versão (deploy/ia-talk/preservar-midias.js) cria os mesmos
      -- gatilhos num banco restaurado de antes desta migração; ao atualizar de novo, não pode falhar.
      CREATE TRIGGER IF NOT EXISTS midias_sem_expiracao_insert AFTER INSERT ON midias
        WHEN NEW.caminho IS NOT NULL AND NEW.apagada_em IS NULL AND NEW.expira_em <> '9999-12-31T23:59:59.999Z'
        BEGIN UPDATE midias SET expira_em = '9999-12-31T23:59:59.999Z' WHERE id = NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS midias_sem_expiracao_update AFTER UPDATE OF expira_em, caminho, apagada_em ON midias
        WHEN NEW.caminho IS NOT NULL AND NEW.apagada_em IS NULL AND NEW.expira_em <> '9999-12-31T23:59:59.999Z'
        BEGIN UPDATE midias SET expira_em = '9999-12-31T23:59:59.999Z' WHERE id = NEW.id; END;`,
  },
  {
    versao: 20,
    descricao: 'Auditoria de mensagens: falhas e lacunas de recebimento, limpeza manual e bloqueio de reimportação',
    sql: `
      -- Falhas e lacunas do recebimento, consultáveis pela empresa. Nunca guarda conteúdo:
      -- "chave" é o SHA-256 do identificador da mensagem (o identificador cita o telefone).
      CREATE TABLE recebimento_ocorrencias (
        id                    TEXT PRIMARY KEY,
        empresa_id            TEXT REFERENCES empresas(id) ON DELETE CASCADE,
        canal_id              TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
        conversa_whatsapp_id  TEXT REFERENCES conversas_whatsapp(id) ON DELETE SET NULL,
        escopo                TEXT NOT NULL CHECK (escopo IN ('individual', 'grupo', 'canal')),
        tipo                  TEXT NOT NULL CHECK (tipo IN ('falha_gravacao', 'lacuna', 'midia_nao_guardada', 'saida_nao_vinculada')),
        motivo                TEXT NOT NULL,
        detalhe               TEXT,
        chave                 TEXT,
        mensagem_em           TEXT,
        periodo_de            TEXT,
        periodo_ate           TEXT,
        quantidade            INTEGER NOT NULL DEFAULT 1 CHECK (quantidade >= 1),
        criada_em             TEXT NOT NULL,
        atualizada_em         TEXT NOT NULL,
        resolvida_em          TEXT,
        resolucao             TEXT
      );
      CREATE UNIQUE INDEX idx_ocorrencias_abertas ON recebimento_ocorrencias (canal_id, tipo, chave)
        WHERE chave IS NOT NULL AND resolvida_em IS NULL;
      CREATE INDEX idx_ocorrencias_empresa ON recebimento_ocorrencias (empresa_id, criada_em DESC);
      CREATE INDEX idx_ocorrencias_falhas ON recebimento_ocorrencias (canal_id, mensagem_em)
        WHERE tipo = 'falha_gravacao' AND resolvida_em IS NULL;

      -- Limpeza manual definitiva: a prévia fica registrada e só ela pode ser executada.
      CREATE TABLE limpezas (
        id                  TEXT PRIMARY KEY,
        empresa_id          TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        usuario_id          TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        usuario_nome        TEXT,
        plataforma          INTEGER NOT NULL DEFAULT 0 CHECK (plataforma IN (0, 1)),
        escopo              TEXT NOT NULL CHECK (escopo IN ('individuais', 'grupos', 'tudo')),
        grupo_id            TEXT,
        de                  TEXT NOT NULL,
        ate                 TEXT NOT NULL,
        situacao            TEXT NOT NULL CHECK (situacao IN ('previa', 'executada', 'descartada')),
        previa              TEXT NOT NULL,
        resultado           TEXT,
        criada_em           TEXT NOT NULL,
        confirmar_ate       TEXT NOT NULL,
        executada_em        TEXT,
        ip                  TEXT
      );
      CREATE INDEX idx_limpezas_empresa ON limpezas (empresa_id, criada_em DESC);

      -- Conteúdo apagado não volta pela recuperação: fica só o SHA-256 do identificador técnico.
      CREATE TABLE mensagens_apagadas (
        empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        chave       TEXT NOT NULL,
        limpeza_id  TEXT NOT NULL REFERENCES limpezas(id) ON DELETE CASCADE,
        PRIMARY KEY (empresa_id, chave)
      );

      -- Arquivos cuja linha já saiu do banco: apagados do disco depois da confirmação da transação.
      CREATE TABLE midias_remover (
        caminho      TEXT PRIMARY KEY,
        limpeza_id   TEXT,
        tentativas   INTEGER NOT NULL DEFAULT 0,
        ultimo_erro  TEXT,
        criada_em    TEXT NOT NULL
      );

      -- Por que um anexo não foi guardado, além do motivo curto do contrato (grande|recusado|falhou).
      ALTER TABLE midias ADD COLUMN motivo_detalhe TEXT;`,
  },
  {
    versao: 21,
    descricao: 'Mensageria: modelos de mensagem com versões e tokens próprios, lotes da API v1, grupo liberado para a API com código de integração',
    sql: `
      -- Modelo de mensagem da empresa. O texto e as variáveis atuais ficam aqui; cada edição gera
      -- uma linha imutável em modelo_versoes, que é o que o item do lote referencia.
      CREATE TABLE modelos_mensagem (
        id             TEXT PRIMARY KEY,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        codigo         TEXT NOT NULL,
        nome           TEXT NOT NULL,
        descricao      TEXT,
        situacao       TEXT NOT NULL DEFAULT 'ativo' CHECK (situacao IN ('ativo', 'inativo')),
        canal_id       TEXT NOT NULL REFERENCES canais(id) ON DELETE CASCADE,
        texto          TEXT NOT NULL,
        variaveis      TEXT NOT NULL DEFAULT '[]',
        versao         INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
        criado_por     TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        criado_em      TEXT NOT NULL,
        atualizado_por TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        atualizado_em  TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_modelos_codigo ON modelos_mensagem (empresa_id, codigo);

      CREATE TABLE modelo_versoes (
        modelo_id   TEXT NOT NULL REFERENCES modelos_mensagem(id) ON DELETE CASCADE,
        versao      INTEGER NOT NULL,
        canal_id    TEXT NOT NULL,
        texto       TEXT NOT NULL,
        variaveis   TEXT NOT NULL,
        criado_por  TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        criado_em   TEXT NOT NULL,
        PRIMARY KEY (modelo_id, versao)
      );

      -- Tokens próprios de um modelo: cada sistema que usa o modelo recebe o seu, com apelido
      -- (ex.: "SoftExpert"). Só envia aquele modelo. Token completo aparece uma vez; aqui só o hash.
      CREATE TABLE modelo_tokens (
        id             TEXT PRIMARY KEY,
        modelo_id      TEXT NOT NULL REFERENCES modelos_mensagem(id) ON DELETE CASCADE,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        apelido        TEXT NOT NULL,
        prefixo        TEXT NOT NULL,
        token_hash     TEXT NOT NULL UNIQUE,
        criado_por     TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        criado_em      TEXT NOT NULL,
        ultimo_uso_em  TEXT,
        revogado_por   TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        revogado_em    TEXT
      );
      CREATE UNIQUE INDEX idx_modelo_tokens_apelido ON modelo_tokens (modelo_id, apelido) WHERE revogado_em IS NULL;

      -- Lote recebido pela API v1 (POST /v1/lotes). Quem enviou: token geral da aplicação
      -- (aplicacao_id) ou token do modelo (modelo_token_id). chave = Idempotency-Key, única por
      -- quem enviou; vencidas as 24 h, a chave é liberada (fica NULL) e o lote continua para auditoria.
      -- referencia_lote: texto livre do sistema de origem, nunca interpretado.
      CREATE TABLE lotes (
        id               TEXT PRIMARY KEY,
        empresa_id       TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        aplicacao_id     TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL,
        modelo_token_id  TEXT REFERENCES modelo_tokens(id) ON DELETE SET NULL,
        chave            TEXT,
        impressao        TEXT NOT NULL,
        referencia_lote  TEXT,
        itens_total      INTEGER NOT NULL,
        itens_aceitos    INTEGER NOT NULL,
        itens_recusados  INTEGER NOT NULL,
        criado_em        TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_lotes_chave ON lotes (COALESCE(aplicacao_id, modelo_token_id), chave) WHERE chave IS NOT NULL;
      CREATE INDEX idx_lotes_referencia ON lotes (empresa_id, referencia_lote) WHERE referencia_lote IS NOT NULL;
      CREATE INDEX idx_lotes_empresa ON lotes (empresa_id, criado_em DESC, id DESC);

      -- Item do lote: aceito (com o conteúdo efetivamente montado) ou recusado (com o erro).
      -- destino completo só aqui e em mensagens (para enviar); nas respostas sai mascarado.
      CREATE TABLE lote_itens (
        id                    TEXT PRIMARY KEY,
        lote_id               TEXT NOT NULL REFERENCES lotes(id) ON DELETE CASCADE,
        empresa_id            TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        indice                INTEGER NOT NULL,
        referencia_externa    TEXT,
        situacao              TEXT NOT NULL CHECK (situacao IN ('aceito', 'recusado')),
        erro                  TEXT,
        canal_id              TEXT REFERENCES canais(id) ON DELETE SET NULL,
        destino_tipo          TEXT CHECK (destino_tipo IS NULL OR destino_tipo IN ('telefone', 'grupo')),
        destino               TEXT,
        conversa_whatsapp_id  TEXT REFERENCES conversas_whatsapp(id) ON DELETE SET NULL,
        modelo_id             TEXT REFERENCES modelos_mensagem(id) ON DELETE SET NULL,
        modelo_codigo         TEXT,
        modelo_versao         INTEGER,
        conteudo              TEXT,
        arquivos              TEXT NOT NULL DEFAULT '[]',
        partes                INTEGER NOT NULL DEFAULT 0,
        limpo_em              TEXT,
        criado_em             TEXT NOT NULL,
        UNIQUE (lote_id, indice)
      );
      CREATE INDEX idx_lote_itens_referencia ON lote_itens (empresa_id, referencia_externa) WHERE referencia_externa IS NOT NULL;

      -- Cada envio de um item é uma mensagem comum da fila; parte = ordem dentro do item.
      ALTER TABLE mensagens ADD COLUMN lote_item_id TEXT REFERENCES lote_itens(id) ON DELETE SET NULL;
      ALTER TABLE mensagens ADD COLUMN parte INTEGER;
      CREATE INDEX idx_mensagens_lote_item ON mensagens (lote_item_id, parte) WHERE lote_item_id IS NOT NULL;

      -- Limpeza manual (§16.4) apagou um envio do item: o item também perde o conteúdo e os nomes de arquivo.
      CREATE TRIGGER trg_mensagens_lote_limpeza AFTER DELETE ON mensagens
        WHEN OLD.lote_item_id IS NOT NULL
        BEGIN
          UPDATE lote_itens SET conteudo = NULL,
            arquivos = (SELECT COALESCE(json_group_array(json_remove(value, '$.nome')), '[]') FROM json_each(lote_itens.arquivos)),
            limpo_em = COALESCE(limpo_em, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          WHERE id = OLD.lote_item_id;
        END;

      -- Grupo liberado para envio pela API (qualquer token válido da empresa; publicado desligado)
      -- e código estável escolhido pela empresa (o nome pode mudar ou repetir).
      ALTER TABLE conversas_whatsapp ADD COLUMN api_liberado INTEGER NOT NULL DEFAULT 0 CHECK (api_liberado IN (0, 1));
      ALTER TABLE conversas_whatsapp ADD COLUMN codigo_integracao TEXT;
      CREATE UNIQUE INDEX idx_cw_codigo_integracao ON conversas_whatsapp (empresa_id, codigo_integracao) WHERE codigo_integracao IS NOT NULL;
    `,
  },
  {
    versao: 22,
    descricao: 'Mensageria: grupo liberado para a API só para as aplicações e modelos autorizados nele (contratos §17.4)',
    sql: `
      -- Quem pode enviar pela API a um grupo: uma aplicação (todos os tokens gerais dela) OU um
      -- modelo (todos os tokens desse modelo). Vale junto com conversas_whatsapp.api_liberado, que
      -- continua como chave geral do grupo. Nada é concedido sozinho; revogar mantém a linha (auditoria).
      CREATE TABLE grupo_api_autorizacoes (
        id                    TEXT PRIMARY KEY,
        conversa_whatsapp_id  TEXT NOT NULL,
        empresa_id            TEXT NOT NULL,
        aplicacao_id          TEXT REFERENCES aplicacoes(id) ON DELETE CASCADE,
        modelo_id             TEXT REFERENCES modelos_mensagem(id) ON DELETE CASCADE,
        concedida_por         TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        concedida_em          TEXT NOT NULL,
        revogada_por          TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        revogada_em           TEXT,
        CHECK ((aplicacao_id IS NULL) <> (modelo_id IS NULL)),
        FOREIGN KEY (conversa_whatsapp_id, empresa_id) REFERENCES conversas_whatsapp (id, empresa_id) ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX idx_gaa_aplicacao ON grupo_api_autorizacoes (conversa_whatsapp_id, aplicacao_id) WHERE aplicacao_id IS NOT NULL AND revogada_em IS NULL;
      CREATE UNIQUE INDEX idx_gaa_modelo ON grupo_api_autorizacoes (conversa_whatsapp_id, modelo_id) WHERE modelo_id IS NOT NULL AND revogada_em IS NULL;

      -- Aplicação ou modelo de outra empresa nunca entra (mesma garantia de canal_fora_da_empresa).
      CREATE TRIGGER trg_gaa_empresa_ins BEFORE INSERT ON grupo_api_autorizacoes
        WHEN (NEW.aplicacao_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aplicacoes a WHERE a.id = NEW.aplicacao_id AND a.empresa_id = NEW.empresa_id))
          OR (NEW.modelo_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM modelos_mensagem m WHERE m.id = NEW.modelo_id AND m.empresa_id = NEW.empresa_id))
        BEGIN SELECT RAISE(ABORT, 'credencial_fora_da_empresa'); END;
      CREATE TRIGGER trg_gaa_empresa_upd BEFORE UPDATE OF aplicacao_id, modelo_id, empresa_id, conversa_whatsapp_id ON grupo_api_autorizacoes
        BEGIN SELECT RAISE(ABORT, 'autorizacao_imutavel'); END;
    `,
  },
  {
    versao: 23,
    descricao: 'Mensageria: token do modelo guardado também cifrado, para ser visto de novo na tela (decisão do usuário)',
    sql: `
      -- Envelope de seguranca/cifra.js (chave mestra do IA Talk). A API continua conferindo pelo
      -- token_hash. Tokens gerados antes desta versão ficam NULL: não há como recuperar o valor.
      ALTER TABLE modelo_tokens ADD COLUMN token_cifrado TEXT;
    `,
  },
  {
    versao: 24,
    descricao: 'Mensageria: "Enviar teste" na Prévia do modelo — o lote guarda o usuário que testou pela tela',
    sql: `
      -- Lote do teste pela tela: sem aplicação e sem token (usa a sessão); passa pelas mesmas regras da API.
      ALTER TABLE lotes ADD COLUMN teste_usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL;
    `,
  },
  {
    versao: 25,
    descricao: 'Listas de destinatarios por empresa para mensagens individuais',
    sql: `
      CREATE TABLE listas_destinatarios (id TEXT PRIMARY KEY, empresa_id TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE, nome TEXT NOT NULL, descricao TEXT NOT NULL DEFAULT '', ativa INTEGER NOT NULL DEFAULT 1 CHECK (ativa IN (0,1)), criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL, UNIQUE(id,empresa_id));
      CREATE UNIQUE INDEX idx_listas_dest_nome ON listas_destinatarios(empresa_id,nome COLLATE NOCASE);
      CREATE TABLE listas_destinatarios_membros (lista_id TEXT NOT NULL, empresa_id TEXT NOT NULL, usuario_id TEXT NOT NULL REFERENCES usuarios(id), criado_em TEXT NOT NULL, PRIMARY KEY(lista_id,usuario_id), FOREIGN KEY(lista_id,empresa_id) REFERENCES listas_destinatarios(id,empresa_id) ON DELETE CASCADE);
      CREATE TRIGGER trg_lista_membro_empresa BEFORE INSERT ON listas_destinatarios_membros WHEN NOT EXISTS (SELECT 1 FROM membros m WHERE m.empresa_id=NEW.empresa_id AND m.usuario_id=NEW.usuario_id) BEGIN SELECT RAISE(ABORT,'usuario_fora_da_empresa'); END;
    `,
  },
  {
    // Jaade (frente Claude, docs/continuidade-jaade-claude.md): conversa atendida por uma aplicação
    // (automação) e webhooks do Talk para o consumidor (contratos §6, C4). Só acrescenta: setor sem
    // aplicação (NULL, o padrão) e aplicação com webhook desligado (padrão) não mudam nada.
    versao: 26,
    descricao: 'Jaade: setor atendido por automação, responsável automação na conversa e fila de webhooks',
    sql: `
      -- Setor atendido por uma aplicação (ex.: Jaade do IA Service). Conversa nova nele nasce com a automação.
      ALTER TABLE setores ADD COLUMN automacao_aplicacao_id TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL;
      -- Aplicação que responde a conversa agora (NULL = fila ou pessoa). Versão sobe a cada troca de
      -- responsável: a automação só envia com a versão que conhece (descarta decisão antiga).
      ALTER TABLE conversas ADD COLUMN automacao_aplicacao_id TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL;
      ALTER TABLE conversas ADD COLUMN responsavel_versao INTEGER NOT NULL DEFAULT 0;
      -- Última aplicação que atendeu: continua vendo a conversa e recebe 409 (não 404) ao responder depois da troca.
      ALTER TABLE conversas ADD COLUMN automacao_ultima_aplicacao_id TEXT REFERENCES aplicacoes(id) ON DELETE SET NULL;

      -- Aplicação de outra empresa nunca atende o setor.
      CREATE TRIGGER trg_setor_automacao_empresa BEFORE UPDATE OF automacao_aplicacao_id ON setores
        WHEN NEW.automacao_aplicacao_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aplicacoes a WHERE a.id = NEW.automacao_aplicacao_id AND a.empresa_id = NEW.empresa_id)
        BEGIN SELECT RAISE(ABORT, 'aplicacao_fora_da_empresa'); END;
      CREATE TRIGGER trg_setor_automacao_empresa_ins BEFORE INSERT ON setores
        WHEN NEW.automacao_aplicacao_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aplicacoes a WHERE a.id = NEW.automacao_aplicacao_id AND a.empresa_id = NEW.empresa_id)
        BEGIN SELECT RAISE(ABORT, 'aplicacao_fora_da_empresa'); END;

      -- Eventos a entregar por webhook (pelo menos uma vez). chave = origem do evento (dedupe por aplicação).
      -- O corpo guarda o que vai no POST (sem segredo). Some com a conversa (limpeza manual) e após 7 dias.
      CREATE TABLE webhook_eventos (
        id             TEXT PRIMARY KEY,
        aplicacao_id   TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        empresa_id     TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        tipo           TEXT NOT NULL,
        chave          TEXT NOT NULL,
        conversa_id    TEXT REFERENCES conversas(id) ON DELETE CASCADE,
        corpo          TEXT NOT NULL,
        situacao       TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'entregue', 'falhando', 'esgotado')),
        tentativas     INTEGER NOT NULL DEFAULT 0,
        proxima_em     TEXT NOT NULL,
        ultimo_status  INTEGER,
        ultimo_erro    TEXT,
        criado_em      TEXT NOT NULL,
        entregue_em    TEXT,
        UNIQUE (aplicacao_id, chave)
      );
      CREATE INDEX idx_webhook_eventos_fila ON webhook_eventos (situacao, proxima_em);
      CREATE INDEX idx_webhook_eventos_conversa ON webhook_eventos (aplicacao_id, conversa_id, criado_em);
    `,
  },

  {
    // Jaade F06.2 (16/12/2026, autorizado pelo responsável; local, desligado por padrão): cada pedido de
    // atendimento humano feito pela automação (POST /v1/conversas/:id/transferir). Guarda a chave de
    // idempotência e a impressão do pedido (repetição com conteúdo diferente → conflito), o consultor
    // pedido e o efetivo, aceite/recusa/expiração/cancelamento e os instantes (indicadores).
    // Prazo de aceite: distribuicao.transferencia_aceite_min do setor/política (0 = sem prazo, padrão).
    versao: 27,
    descricao: 'Jaade: controle das transferências pedidas pela automação',
    sql: `
      CREATE TABLE transferencias_automacao (
        id                       TEXT PRIMARY KEY,
        empresa_id               TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        aplicacao_id             TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        conversa_id              TEXT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
        chave                    TEXT NOT NULL,
        impressao                TEXT NOT NULL,
        versao_origem            INTEGER NOT NULL,
        versao_transferencia     INTEGER NOT NULL,
        setor_id                 TEXT NOT NULL REFERENCES setores(id),
        consultor_solicitado_id  TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        consultor_efetivo_id     TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        motivo                   TEXT NOT NULL,
        situacao                 TEXT NOT NULL DEFAULT 'aguardando'
                                   CHECK (situacao IN ('aguardando', 'aceita', 'recusada', 'expirada', 'cancelada')),
        prazo_em                 TEXT,
        reservada                INTEGER NOT NULL DEFAULT 0 CHECK (reservada IN (0, 1)),
        recusa_motivo            TEXT,
        recusada_por_id          TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
        cancelamento_motivo      TEXT,
        notificacao_situacao     TEXT,
        notificacao_motivo       TEXT,
        notificacao_mensagem_id  TEXT,
        criada_em                TEXT NOT NULL,
        decidida_em              TEXT,
        UNIQUE (aplicacao_id, chave)
      );
      -- No máximo uma transferência em aberto por conversa.
      CREATE UNIQUE INDEX idx_transferencias_automacao_aberta ON transferencias_automacao (conversa_id) WHERE situacao = 'aguardando';
      CREATE INDEX idx_transferencias_automacao_prazo ON transferencias_automacao (situacao, prazo_em);
      CREATE INDEX idx_transferencias_automacao_empresa ON transferencias_automacao (empresa_id, criada_em);
    `,
  },
  {
    // Fase 4 (áudio, decisão D-2): o Talk transcreve sozinho, sem depender do IA Command. Desligada por
    // padrão (sem linha = desligada). Chaves cifradas com seguranca/cifra.js, nunca devolvidas à tela.
    // A transcrição fica junto do áudio em midias (conversa_itens não muda) e aparece na Central.
    versao: 28,
    descricao: 'Áudio: configuração de transcrição por empresa e resultado guardado junto do áudio',
    sql: `
      CREATE TABLE transcricao_config (
        empresa_id           TEXT PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        ativa                INTEGER NOT NULL DEFAULT 0 CHECK (ativa IN (0, 1)),
        ordem                TEXT NOT NULL DEFAULT 'groq,openai,gemini',
        groq_chave_cifrada   TEXT,
        openai_chave_cifrada TEXT,
        gemini_chave_cifrada TEXT,
        idioma               TEXT NOT NULL DEFAULT 'pt',
        atualizado_em        TEXT NOT NULL,
        atualizado_por       TEXT REFERENCES usuarios(id) ON DELETE SET NULL
      );
      ALTER TABLE midias ADD COLUMN transcricao_status TEXT
        CHECK (transcricao_status IS NULL OR transcricao_status IN ('ok', 'falhou', 'desligada'));
      ALTER TABLE midias ADD COLUMN transcricao_texto TEXT;
    `,
  },

  {
    // N8 (CENTRAL-V5, J2A Consultoria): chaves de mensagens pendentes excluídas manualmente na grade
    // "Mensagens sem decisão", sem depender de limpeza_id (limpezas). Só acrescenta estrutura.
    versao: 200,
    descricao: 'N8: registro de pendências excluídas para evitar reentrega na reconexão',
    sql: `
      CREATE TABLE IF NOT EXISTS pendentes_apagadas (
        empresa_id  TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        chave       TEXT NOT NULL,
        apagada_em  TEXT NOT NULL,
        PRIMARY KEY (empresa_id, chave)
      );
    `,
  },
  {
    // CENTRAL-V5, F13/N5 (números da CENTRAL-V5 a partir de 200). Só tabelas novas. A versão anterior as ignora.
    // Arquivos já recebidos: valem os eventos ainda guardados (7 dias). Os sem conversa e sem evento (anexos do
    // consultor mais antigos) ficam liberados às aplicações com webhook do mesmo canal, que já os liam.
    versao: 201,
    descricao: 'Proteção: cada aplicação lê só as próprias mensagens e arquivos (desligada por padrão)',
    sql: `
      CREATE TABLE protecao_leitura (
        empresa_id     TEXT PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        estado         TEXT NOT NULL DEFAULT 'desligado' CHECK (estado IN ('desligado', 'observar', 'ligado')),
        atualizado_em  TEXT NOT NULL,
        atualizado_por TEXT REFERENCES usuarios(id) ON DELETE SET NULL
      );
      CREATE TABLE protecao_leitura_contagem (
        empresa_id   TEXT NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        aplicacao_id TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        operacao     TEXT NOT NULL,
        estado       TEXT NOT NULL,
        dia          TEXT NOT NULL,
        total        INTEGER NOT NULL DEFAULT 0,
        ultima_em    TEXT NOT NULL,
        PRIMARY KEY (empresa_id, aplicacao_id, operacao, estado, dia)
      );
      CREATE TABLE midia_entregas (
        midia_id     TEXT NOT NULL REFERENCES midias(id) ON DELETE CASCADE,
        aplicacao_id TEXT NOT NULL REFERENCES aplicacoes(id) ON DELETE CASCADE,
        PRIMARY KEY (midia_id, aplicacao_id)
      ) WITHOUT ROWID;
      INSERT OR IGNORE INTO midia_entregas (midia_id, aplicacao_id)
        SELECT md.id, e.aplicacao_id FROM webhook_eventos e
          JOIN midias md ON md.id = json_extract(CASE WHEN json_valid(e.corpo) THEN e.corpo ELSE '{}' END, '$.dados.mensagem.midia.id') AND md.empresa_id = e.empresa_id;
      INSERT OR IGNORE INTO midia_entregas (midia_id, aplicacao_id)
        SELECT md.id, a.id FROM midias md JOIN aplicacao_canais ac ON ac.canal_id = md.canal_id
          JOIN aplicacoes a ON a.id = ac.aplicacao_id AND a.empresa_id = md.empresa_id AND a.webhook_url IS NOT NULL
        WHERE md.direcao = 'entrada' AND md.conversa_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM conversa_itens i WHERE i.midia_id = md.id)
          AND NOT EXISTS (SELECT 1 FROM conversa_mensagens cm WHERE cm.midia_id = md.id)
          AND NOT EXISTS (SELECT 1 FROM midia_entregas me WHERE me.midia_id = md.id);
    `,
  },

  {
    versao: 202,
    descricao: 'Vínculo da pendência com a empresa de atendimento e referência pública sem remetente',
    sql: `
      ALTER TABLE atendimento_entradas_pendentes ADD COLUMN empresa_entrada TEXT;
      ALTER TABLE atendimento_entradas_pendentes ADD COLUMN referencia TEXT;
      -- Antes desta versão, só existe a empresa do canal no instante da migração.
      UPDATE atendimento_entradas_pendentes
        SET empresa_entrada = (SELECT atendimento_empresa_id FROM canais WHERE id = canal_id),
            referencia = lower(hex(randomblob(16)));
      CREATE UNIQUE INDEX idx_pendentes_referencia ON atendimento_entradas_pendentes(referencia);
      CREATE TRIGGER pendentes_identificar AFTER INSERT ON atendimento_entradas_pendentes
      BEGIN
        UPDATE atendimento_entradas_pendentes
           SET empresa_entrada = (SELECT atendimento_empresa_id FROM canais WHERE id = NEW.canal_id),
               referencia = lower(hex(randomblob(16)))
         WHERE canal_id = NEW.canal_id AND mensagem_id = NEW.mensagem_id;
      END;
      CREATE TRIGGER pendentes_proteger_canal BEFORE UPDATE OF atendimento_empresa_id, uso ON canais
      WHEN (NEW.atendimento_empresa_id IS NOT OLD.atendimento_empresa_id OR NEW.uso IS NOT OLD.uso)
        -- Pendência sem empresa (canal já em integração ao migrar) não aparece na grade: não pode travar o canal.
        AND EXISTS (SELECT 1 FROM atendimento_entradas_pendentes WHERE canal_id = OLD.id AND empresa_entrada IS NOT NULL)
      BEGIN
        SELECT RAISE(ABORT, 'Canal com mensagens pendentes de decisão ou gravação.');
      END;
    `,
  },
];
