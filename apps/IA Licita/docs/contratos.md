# IA Licita — Contratos Congelados (L1)

Fonte única de API REST, Socket.IO, schema PostgreSQL, enums e formatos do módulo **IA Licita**.
Qualquer alteração de contrato deve ser registrada neste documento antes de alterar backend ou frontend.

---

## 1. Convenções Gerais

| Item | Regra |
| :--- | :--- |
| **Base URL** | Tudo sob `/app/ia-licita/`. API principal `/app/ia-licita/api`, saúde `/app/ia-licita/api/saude`, Socket.IO path `/app/ia-licita/socket.io`, namespace `/licita`. |
| **Serviço e Porta** | Serviço Windows `IAHub-Licita` rodando em `127.0.0.1:3060` (configurável via `IA_LICITA_PORT`). |
| **Idioma** | Campos, códigos de erro, enums e mensagens em **pt-BR**. |
| **JSON** | `snake_case`. Datas em ISO 8601 UTC (`2026-12-01T17:30:00.000Z`). |
| **Prefixos de ID** | `fnt_` fonte, `log_` execução, `edt_` edital, `anx_` anexo, `prf_` perfil de captação, `mtc_` match, `qa_` pergunta/resposta, `op_` oportunidade Kanban, `ntf_` notificação, `aud_` auditoria, `job_` fila. |

### 1.1 Autenticação e Contexto de Empresa
* Autenticação integrada ao **IAHub** (`packages/auth` + `requireSystemAccess('ia-licita')`).
* `empresa_id` é obtido **exclusivamente da sessão/token autenticado**. Nenhuma rota aceita `empresa_id` no corpo ou query string para trocar contexto.
* Acesso a registro pertencente a outra empresa retorna sempre **`404 nao_encontrado`** (nunca `403`, para não vazar existência do registro).

### 1.2 Padrão de Erros

```json
{
  "erro": {
    "codigo": "requisicao_invalida",
    "mensagem": "Confira os campos destacados.",
    "campos": { "nome": "Informe um nome com 3 a 100 caracteres." }
  }
}
```

| HTTP | `codigo` | Quando |
| :--- | :--- | :--- |
| `400` | `requisicao_invalida` | Campo obrigatório ausente, formato inválido ou filtro malformado |
| `401` | `nao_autenticado` | Sessão ausente ou expirada |
| `403` | `sem_permissao` | Usuário sem acesso ao sistema `ia-licita` ou ao papel exigido |
| `404` | `nao_encontrado` | Recurso inexistente ou pertencente a outra empresa |
| `409` | `conflito` | Edição concorrente (`versao`) ou duplicidade |
| `422` | `recurso_nao_suportado` | Operação indisponível para o conector/anexo |
| `429` | `limite_excedido` | Limite de requisições ou quota mensal de IA atingida |
| `500` | `erro_interno` | Falha interna não prevista (sem detalhes sensíveis) |

---

## 2. Modelagem de Dados (PostgreSQL Dedicado)

Todas as tabelas possuem `criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()` e `atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

1. **`sources` (Fontes e Conectores)**
   * `id` (PK), `codigo` (UNIQUE: `pncp`, `dou`, `querido_diario`, etc.), `nome`, `tipo` (`api` | `scraper`), `ativo` (BOOLEAN, padrão `false`), `config` (JSONB), `checkpoint` (JSONB), `ultimo_status` (`ok` | `erro` | `pausado`), `ultima_execucao_em`.
2. **`source_execution_logs` (Logs de Execução)**
   * `id` (PK), `source_id` (FK), `inicio_em`, `fim_em`, `status`, `lidos`, `novos`, `retificados`, `erro_resumo`.
3. **`tenders` (Editais Normalizados — Base Nacional)**
   * `id` (PK), `source_id` (FK), `canonical_hash` (CHAR(64) UNIQUE), `cnpj_orgao`, `razao_social_orgao`, `esfera`, `poder`, `uf` (CHAR(2)), `municipio_ibge`, `municipio_nome`, `numero_processo`, `ano`, `modalidade`, `objeto` (TEXT), `objeto_normalizado` (TEXT + índice `pg_trgm`), `valor_estimado` (NUMERIC(15,2)), `valor_sigiloso` (BOOLEAN), `data_publicacao`, `data_abertura`, `url_oficial`, `is_retificado` (BOOLEAN DEFAULT false), `versao_edital` (INT DEFAULT 1), `raw_payload` (JSONB).
4. **`tender_attachments` (Anexos de Editais)**
   * `id` (PK), `tender_id` (FK), `nome_arquivo`, `tipo_documento` (`edital` | `tr` | `minuta` | `planilha` | `outro`), `url_origem`, `storage_path`, `sha256`, `tamanho_bytes`, `texto_extraido` (TEXT), `total_paginas` (INT), `ocr_aplicado` (BOOLEAN), `status_download` (`pendente` | `baixado` | `erro`).
5. **`capture_profiles` (Perfis de Captação por Empresa)**
   * `id` (PK), `empresa_id` (INDEX), `nome`, `descricao`, `ativo` (BOOLEAN DEFAULT true), `prioridade` (INT), `abrangencia_nacional` (BOOLEAN DEFAULT true), `ufs` (JSONB), `municipios_ibge` (JSONB), `modalidades` (JSONB), `valor_minimo` (NUMERIC), `valor_maximo` (NUMERIC), `aceitar_valor_sigiloso` (BOOLEAN), `prazo_minimo_horas` (INT), `regras_lexicas` (JSONB: `obrigatorios`, `desejaveis`, `exclusoes`, `score_minimo_ia`), `criterio_ia` (JSONB: `escopo_tecnico`, `atestados`, `eliminatorias`, `nota_corte_ia`), `notificacoes` (JSONB: `canais`, `frequencia`, `horario_resumo`), `versao` (INT DEFAULT 1).
6. **`profile_matches` (Triagem e Parecer por Empresa/Perfil)**
   * `id` (PK), `empresa_id` (INDEX), `tender_id` (FK), `profile_id` (FK), `lexical_score` (INT), `matched_terms` (JSONB), `ai_score` (INT), `ai_analysis` (JSONB), `status` (`pendente_ia` | `descartado_regras` | `qualificado` | `aprovado_kanban` | `descartado_usuario` | `favorito`), `motivo_descarte`, `usuario_decisao_id`, `decisao_em`, UNIQUE(`tender_id`, `profile_id`).
7. **`tender_qa_history` ("Pergunte ao Edital")**
   * `id` (PK), `empresa_id`, `tender_id` (FK), `usuario_id`, `pergunta` (TEXT), `resposta` (TEXT), `citacoes` (JSONB: `[{ attachment_id, arquivo, pagina, trecho }]`).
8. **`crm_opportunities` (Kanban Comercial)**
   * `id` (PK), `empresa_id`, `match_id` (FK), `tender_id` (FK), `estagio` (`nova` | `analise` | `esclarecimento` | `proposta` | `disputa` | `ganho` | `perdido`), `responsavel_id`, `valor_proposto`, `valor_vencedor`, `concorrente_vencedor`, `motivo_perda`, `checklist` (JSONB), `notas` (JSONB).
9. **`notification_logs` (Envios)**
   * `id` (PK), `empresa_id`, `profile_id`, `match_id`, `canal` (`whatsapp` | `email` | `webhook`), `destino`, `status` (`enviado` | `erro`), `detalhe_erro`.
10. **`audit_logs` (Auditoria)**
    * `id` (PK), `empresa_id`, `usuario_id`, `acao`, `entidade`, `entidade_id`, `dados` (JSONB).
11. **`job_queue` (Fila Assíncrona em PostgreSQL)**
    * `id` (PK), `tipo` (`coleta` | `download_anexo` | `analise_ia` | `notificacao`), `payload` (JSONB), `status` (`pendente` | `processando` | `concluido` | `erro`), `tentativas` (INT), `executar_apos` (TIMESTAMPTZ), `erro_ultimo`.

---

## 3. Endpoints da API (`/app/ia-licita/api`)

### Saúde & Fontes
* `GET /saude` → `{ status: "ok", servico: "IAHub-Licita", versao, banco: "ok" }`
* `GET /fontes` → lista conectores e status da última execução
* `PATCH /fontes/:id` → ativa/desativa fonte ou ajusta parâmetros (`Admin`)
* `POST /fontes/:id/executar` → dispara coleta manual imediata (`Admin`)

### Perfis de Captação
* `GET /perfis` → lista perfis da empresa ativa
* `POST /perfis` → cria novo perfil configurável
* `PUT /perfis/:id` → atualiza perfil (com verificação de `versao`)
* `PATCH /perfis/:id/status` → ativa/pausa perfil
* `POST /perfis/:id/testar` → simula o motor léxico contra os últimos editais capturados

### Triagem & Checagem de Editais (Split-View + Lado a Lado)
* `GET /matches` → lista paginada para a grade Tabulator (filtros: `perfil_id`, `uf`, `status`, `score_min`, `busca`, `somente_retificados`)
* `GET /matches/:id` → detalhes completos do edital, termos destacados, `ai_analysis`, lista de anexos e histórico de retificações
* `PATCH /matches/:id/decisao` → ação de 1 clique (`aprovar_kanban`, `descartar` com `motivo_descarte`, `favoritar`)
* `GET /anexos/:id/download` → stream seguro do PDF armazenado localmente
* `POST /editais/:id/perguntar` → "Pergunte ao Edital" retornando resposta + `citacoes` (`arquivo`, `pagina`, `trecho`)

### Kanban Comercial
* `GET /kanban` → lista oportunidades agrupadas por estágio da empresa ativa
* `PATCH /kanban/:id/mover` → muda estágio e registra histórico
* `PUT /kanban/:id` → atualiza checklist, responsável, valor proposto, concorrente/motivo de perda

---

## 4. Eventos Socket.IO (Namespace `/licita`)

Salas isoladas por empresa (`empresa:<empresa_id>`):
* `edital:novo` → novo match qualificado chegou na caixa de entrada
* `edital:retificado` → edital monitorado sofreu alteração/adiamento
* `ia:concluida` → parecer da IA finalizado para um `match_id`
* `conector:status` → atualização de progresso/erro de coleta (Admin)
