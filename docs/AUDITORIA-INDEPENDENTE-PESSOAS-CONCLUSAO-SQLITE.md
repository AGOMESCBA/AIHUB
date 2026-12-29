# Auditoria Técnica Independente — Conclusão do Cadastro Unificado de Pessoas e Acessos (SQLite)

- **Data:** 29/12/2026
- **Repositório:** `C:\Apps\iahub` (`HEAD`: `a6f602b5593cfd77fe0fca93227f2ea6cd63818b`, com arquivos modificados e não versionados na árvore de trabalho)
- **Escopo:** Frentes 1 a 6, reauditoria de `AUD-01` a `AUD-18`, comparação de schemas reais vs testes, testes obrigatórios e independentes (com bloqueio de rede `bloqueio-rede.js`, `IA_SERVICE_BLOQUEAR_TDN=1` e `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`).
- **Premissa estratégica:** Conclusão definitiva sobre a infraestrutura atual em **SQLite**; migração para SQL Server permanece fora do caminho crítico desta entrega.

---

## 1. Matriz Conclusiva (12 Perguntas Obrigatórias)

| # | Pergunta | Resposta | Justificativa objetiva |
| --- | --- | --- | --- |
| 1 | Podemos publicar com tudo desligado? | **APROVADO COM RESSALVAS** | O código **não** possui bloqueador funcional com tudo desligado (`NODE_ENV=production` sem `IAHUB_PESSOAS_HABILITADO=1` retorna `404` na API principal e `{ habilitado: false }` em `/disponivel`), porém **exige commit prévio dos arquivos não versionados** (`AUD-03`), pois `deploy/0-gerar-pacote.ps1` empacota exclusivamente o `HEAD`. |
| 2 | O funcionamento atual permanecerá preservado? | **SIM** | Com `IAHUB_PESSOAS_HABILITADO` ausente/desligada, nenhuma rota de `pessoas` abre SQLite ou JSON no boot, não há chamadas à API principal, menus e sessões preservam o fluxo legado e as suítes de IA Talk (`27/27`) e IA Service (`28/28`) passaram integralmente. |
| 3 | Podemos homologar o IAHub? | **APROVADO COM RESSALVAS** | O fluxo principal (`gravacao-hub.js`, `atualizar-parcial.js`, `gravacao-nome.js`) está validado, mas exige resolver a ressalva residual de `AUD-04` (reimportação/unificação após criação de conta) antes de liberar uso contínuo. |
| 4 | Podemos homologar o IA Service? | **NÃO** | Há lacuna na UI (`preAnaliseAutomatica` e `estiloResposta` ocultos, `<select>` de `papel` sem opção `consultor`, `usuarioIdIahub` sem catálogo) e divergência de limpeza de `origem_sistema`/`origem_id` + comparação de telefone não normalizado em `consultores`. |
| 5 | Podemos homologar o IA Talk? | **APROVADO COM RESSALVAS** | O núcleo (`gravacao-talk.js`, separação `usuarios`/`membros`, bloqueio de conversas abertas em `conversas`, revogação de sessões) está compatível com o schema real; recomenda-se apenas preencher `revogada_em` em `canal_autorizacoes` na inativação (`atuacao.revogarDoUsuario`). |
| 6 | Podemos homologar o IA Command? | **NÃO** | **Bloqueador confirmado em reprodução independente (`GRUPO B`):** `gravacao-command.js:129` usa `Number(numeroId)`, convertendo UUIDs `TEXT` reais em `NaN` (`409 Número não encontrado`), além de bug na prévia da UI (`fase2.js:237-240`) exibindo `"Bloqueado"` para `empresas_permitidas`/`filiais_permitidas`. |
| 7 | A arquitetura atual é viável em SQLite? | **APROVADO COM RESSALVAS** | Suporta o porte atual e benchmarks até 10.000 pessoas (`413 ms` mediana), mas para 50–100 empresas contínuas em produção exige ajustes pontuais de retenção de lotes, `cacheEventos` e desacoplamento de transações aninhadas (`GRUPO C`). |
| 8 | O cadastro poderá atender a todos os sistemas? | **SIM** | O modelo de `HUB_Pessoa` + `HUB_Origem` + `HUB_OperacaoSistema` + abas/validadores próprios por sistema suporta vínculos múltiplos preservando regras de cada produto. |
| 9 | Existe algum risco comprovado de perda de dados? | **NÃO** (com tudo desligado ou no fluxo validado) | Há proteção por `antes_hash`/`depois_hash`, lock de arquivo em `usuarios-json.js` e transações `IMMEDIATE`. O único risco residual está na ressalva de falha parcial entre os 2 bancos independentes do IA Service (tratada como `conflito` sem sobrescrita automática). |
| 10 | Existe algum risco comprovado de ampliação de permissões? | **NÃO** | Criação no IAHub força `role='usuario'` e empresa única; `gravacao-command.js` é fail-closed (bloqueia `*`/`all` e limita escopo ao já sincronizado pelo Protheus); `rotas.js` revalida `requireAuth`, `requireAdmin`, empresa e `system_code` no servidor. |
| 11 | Existe algum risco comprovado de vazamento entre empresas? | **NÃO** | Contas compartilhadas entre empresas têm edição global bloqueada no IAHub e no IA Talk; no IA Command todas as consultas filtram por `empresa_id` e `limitarEscopo` recusa escopos ambíguos. |
| 12 | Podemos avançar para a implantação gradual? | **SIM** (publicação desligada após commit; habilitação sistema a sistema conforme plano) | Publicar com tudo desligado após versionar o código é seguro; a ativação individual deve seguir a ordem **IAHub → IA Service → IA Talk → IA Command**, cumprindo os critérios de aceite do Grupo B de cada sistema. |

---

## 2. Frente 1 — Publicação com Tudo Desligado (Prioridade Máxima)

- **Chaves e gravações iniciais:** Todas as 7 rotinas em `apps/IAHUB/backend/pessoas/fase2.js:5-13` iniciam em `antigo` (`modoAtual` linha `147`). Todas as 5 flags de gravação (`gravacao`, `gravacaoHub`, `gravacaoService`, `gravacaoTalk`, `gravacaoCommand`, linhas `166-175`) iniciam `false` (`Desligada`).
- **Variáveis de ambiente:** Em `apps/IAHUB/backend/pessoas/rotas.js:8-16, 91-104`, `IAHUB_PESSOAS_HABILITADO` e todas as `IAHUB_PESSOAS_GRAVACAO_*` nascem ausentes/desligadas. Em `NODE_ENV=production` sem `IAHUB_PESSOAS_HABILITADO=1`, `GET/POST /api/iahub/pessoas` e `/iahub/pessoas*` retornam `404` (`rotas.js:45`), e `GET /api/iahub/pessoas/disponivel` retorna `200 { habilitado: false }` (`rotas.js:70-74`).
- **Frontend sem ruído:** `pessoas-navegacao.js:24-29`, `inicio-sistemas.js:55-63`, `talk-abas.js:196-235` e `administracao.html:1841-1845, 4018-4019` consultam `/disponivel` com timeout de `1500 ms` e abortam silenciosamente sem chamar `/api/iahub/pessoas`.
- **Pendência de preparação da publicação (`AUD-03`):** `deploy/0-gerar-pacote.ps1:70-73, 115` empacota apenas o `HEAD`. Os arquivos novos (`??`) e modificados (`M`) de `Pessoas e acessos` precisam ser commitados antes de gerar o pacote.

---

## 3. Frente 2 — Reauditoria dos 18 Achados (`AUD-01` a `AUD-18`)

| ID | Descrição | Classificação | Evidência resumida |
| --- | --- | --- | --- |
| `AUD-01` | Timeout na consulta de disponibilidade | **Corrigido e validado** | `AbortController` + `1500 ms` + limpeza de cache em `.finally()` nos 4 frontends; validado em `disponibilidade.test.js`. |
| `AUD-02` | Comportamento diferente em localhost | **Corrigido com risco residual aceitável** | Frontend sem trava de `hostname`; `rotas.js:46-48, 79` libera proxy/TLS com `IAHUB_PESSOAS_HABILITADO=1`. (Em homologação local sem a flag, `/disponivel` não passa por `local()`.) |
| `AUD-03` | Arquivos essenciais não versionados | **Não corrigido (pendência de publicação)** | ~29 arquivos `M` e dezenas `??` fora do `HEAD`; bloqueia empacotamento até commit. |
| `AUD-04` | Criação de conta IAHub sem associação à ficha | **Corrigido com risco residual aceitável** | `gravacao-hub.js:75-95` associa `contaId`/`aplicado_em`; ressalva se reimportar e unificar depois (`gravacao-hub.js:87`). |
| `AUD-05` | Reversão de campos nulos ou ausentes | **Corrigido e validado** | `gravacao-hub.js:205-209, 245-249` preserva `ausentes` via `delete` e `atualizado_em` original. |
| `AUD-06` | Identificador incorreto da identidade do IA Service | **Corrigido e validado** | `gravacao-service.js:70-77` resolve `identity_id` quando `entidade === 'platform_identity_roles'`. |
| `AUD-07` | Reversão de registros criados no IA Service | **Corrigido e validado** | `gravacao-service.js:351-356` remove papel/consultor criados na operação preservando outros sistemas. |
| `AUD-08` | Unicidade e transferência indevida de vínculos | **Corrigido e validado** | `gravacao-service.js:58-67, 145-167, 342-344` valida unicidade na prévia, confirmação e transação. |
| `AUD-09` | Dependência inexistente do banco do IA Talk | **Corrigido e validado** | `rotas.js:32-39` abre `ia-talk.db` via `config.DIR_DADOS` sem disparar migrações. |
| `AUD-10` | Inativação com conversas abertas | **Corrigido com risco residual aceitável** | `gravacao-talk.js:79-81` consulta `conversas` (`situacao='aberta'`) em `IMMEDIATE`; não preenche `canal_autorizacoes.revogada_em` (acesso já bloqueado via `JOIN membros`). |
| `AUD-11` | Reversão de usuário compartilhado | **Corrigido e validado** | `gravacao-talk.js:75, 199-200, 291-294` bloqueia reversão global se usuário passou a ser compartilhado. |
| `AUD-12` | Falha de revogação de sessões | **Corrigido e validado** | `gravacao-talk.js:83-85, 301, 320-322` chama `sessoes.revogarDoUsuario` na mesma transação `IMMEDIATE`. |
| `AUD-13` | Valores textuais falsos habilitando módulos | **Corrigido e validado** | `gravacao-command.js:57, 79` exige `boolean` estrito (`422`); legado `admin-routes.js:767, 1077` mantém truthiness JS. |
| `AUD-14` | Perda de atualização concorrente | **Parcialmente corrigido** | Lógica de `antes_hash` + `IMMEDIATE` correta, mas **inoperante em IDs reais UUID** por causa de `Number(numeroId)` em `gravacao-command.js:129`. |
| `AUD-15` | Recuperação após interrupção | **Parcialmente corrigido** | `transacao-sistema.js` + `recuperar()` validados em inteiros, mas `recuperar()` marca conflito em UUIDs reais por causa de `Number(numeroId)`. |
| `AUD-16` | Escopo autorizado do Protheus | **Corrigido e validado** | `gravacao-command.js:33-42, 93-121` (`normalizarListaSegura` + `limitarEscopo`) é fail-closed contra `*`, `all` e ampliações. |
| `AUD-17` | Sobrescrita por valores padrão dos formulários | **Corrigido e validado** | `gravacao-command.js:53-90, 401-428` e `fase2.js:256` enviam/atualizam apenas campos alterados. |
| `AUD-18` | Prévia das alterações de acesso | **Corrigido e validado** | Fluxo obrigatório em 2 etapas (`Prévia` → `Confirmar`), salvo bug visual na exibição de listas do Command (`GRUPO B`). |

---

## 4. Frentes 3, 4, 5 e 6 — Síntese Técnica e Schemas Reais

- **Integridade e Recuperação (Frente 3):** `HUB_OperacaoSistema` + `transacao-sistema.js` garantem `antes_hash`/`depois_hash`, lock único parcial `WHERE estado='aplicando'`, idempotência e recuperação não destrutiva (`aplicada` / `interrompida` / `conflito`). Em `usuarios-json.js`, a escrita atômica com `.lock.sqlite` protege contra o gravador legado.
- **Schemas Reais vs Testes (Frente 4):**
  - **IA Command (`ia-command.db`):** `whatsapp_allowed_numbers.id`, `whatsapp_numero_modulos.numero_id`, `protheus_web_user_permissions.id` e `scheduled_question_recipients.*` são **`TEXT` (UUID)** no schema real (`apps/IA Command/modules/database/migrations.js:245, 819, 1245, 1663`), enquanto `etapa4-command.test.js` usou `INTEGER PRIMARY KEY`. Em reprodução direta contra cópia descartável do `ia-command.db` real, `gravacao-command.js:129` (`Number(numeroId)`) produziu `NaN` e `409 Número não encontrado no IA Command.`.
  - **IA Service (`ia-service.db` / `iahub-platform.db`):** `etapa2-service.test.js` omitiu os índices únicos reais (`idx_svc_consultores_empresa_telefone`, `idx_svc_consultores_usuario_empresa`). Além disso, `gravacao-service.js:63` compara `consultores.telefone` com `identity.numero` (sem normalização) e `:196` não limpa `origem_sistema`/`origem_id` como faz `platform-numeros-ia-service.js:158`.
- **UI/UX (Frente 5):** Playwright em `1440x900` e `390x844` (claro e escuro) passou com `overflow: false` e zero erros JS. Porém, em `apps/IAHUB/frontend/pessoas/fase2.js`:
  - `exibir()` (`:237-240`) exibe `'Bloqueado'` ao formatar arrays de strings (`empresas_permitidas`/`filiais_permitidas`) na prévia do Command;
  - `campo()` (`:34`) duplica `'Selecione'` quando `erp_tipo` passa `['', 'usuario', 'gestor']` (`:377`);
  - IA Service oculta `preAnaliseAutomatica` e `estiloResposta` e o `<select>` de `papel` não contempla `'consultor'`;
  - Validações locais em `abrirGravacaoSistema` (`:199-222`) não aplicam classe `.pa-erro`, e `inicio.js:21, 28` não tem `AbortController`/timeout nos `POST` da tela principal.
- **Viabilidade em SQLite (Frente 6):** Totalmente viável para o horizonte atual. Para escalar para 50–100 empresas sem degradação, recomenda-se futuramente compactar/expurgar lotes antigos (`HUB_Lote`/`HUB_Origem`), ampliar `cacheEventos` (atualmente limitado a 8 empresas) e evitar manter transações `BEGIN IMMEDIATE` aninhadas entre múltiplos arquivos SQLite de processos distintos.

---

## 5. Resultados dos Testes Executados

| Suíte / Script | Escopo | Resultado | Duração / Métricas |
| --- | --- | --- | --- |
| `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`) | 78 testes (Fases 1–3.4 + Etapas 1–4 + UI + Disponibilidade) | **78/78 aprovados** (`0` falhas) | `75451.7289 ms` |
| `apps/IAHUB/tests/pessoas/shell.test.js` (pasta temporária isolada) | Shell desktop (`1440x900`) e celular (`390x844`) | **1/1 aprovado** (`Desktop OK`, `Celular OK`) | `16235.3811 ms` |
| `simular-base-local.js --simular` | Base local restaurada em cópia descartável | **Aprovado** | 5 empresas, 108 origens, 31 chaves, 46 números Command, 8 contas Talk |
| `medir-listagem.js` & `--stress` | 1.000, 2.000 e 10.000 pessoas | **Aprovado** | Mediana `71 ms` (1k), `107 ms` (2k), `413 ms` (10k), `65 ms` (1k denso) |
| `medir-separados.js` | ~500 mil decisões de separação | **Aprovado** | `538 ms` (sem pendência), `213 ms` (com pendência) |
| `apps/IA Talk/tests/{empresa-aba,c12-menu-setores,x1-menu-setores}.test.js` | Regressão IA Talk | **27/27 aprovados** | `2194.09 ms` |
| `apps/IA Service/tests/jaade-consultor-whatsapp.test.js` | Regressão IA Service | **28/28 aprovados** | `10196.68 ms` |
| Playwright visual (`1440x900` e `390x844`, claro/escuro) | Overflow e erros JS | **4/4 cenários aprovados** | `overflow: false`, `overflowChaves: false`, `errs: []` |
| Reprodução independente em cópia de `ia-command.db` real | UUID `TEXT` em `whatsapp_allowed_numbers.id` | **Falha reproduzida** | `REAL_ID_TYPE: string`, `PREVIA_ERRO: 409 Número não encontrado` |

---

## 6. Classificação dos Achados

### GRUPO A — Bloqueadores de publicação com tudo desligado
- **`CONCLUSAO-01` (Crítico — Preparação de publicação / `AUD-03`)**
  - **Arquivo e linha:** `deploy/0-gerar-pacote.ps1:70-73, 115` e árvore Git atual (`HEAD a6f602b5`).
  - **Evidência:** Existem ~29 arquivos modificados (`M`) e dezenas de arquivos novos (`??`) essenciais ao runtime fora do `HEAD`.
  - **Passos de reprodução:** Executar `0-gerar-pacote.ps1` sem commitar; o script empacota apenas o `HEAD` e omite os gravadores e `pessoas-navegacao.js`.
  - **Impacto real:** Código novo incompleto no `.zip` se empacotado antes do commit. (Não afeta o funcionamento com tudo desligado **se** os arquivos não estiverem no pacote; afeta se apenas parte for commitada.)
  - **Correção mínima recomendada:** Realizar commit único e conferido de todos os arquivos de `Pessoas e acessos` antes de gerar o pacote.
  - **Afeta tudo desligado / Sistema impedido:** Não afeta código em execução se tudo estiver desligado; impede gerar pacote completo.

### GRUPO B — Bloqueadores de habilitação individual
- **`CONCLUSAO-02` (Crítico — IA Command)**
  - **Arquivo e linha:** `apps/IAHUB/backend/pessoas/gravacao-command.js:129` e `apps/IAHUB/tests/pessoas/etapa4-command.test.js:11, 32`.
  - **Evidência:** `estadoAtualNumero()` executa `.get(eid, Number(numeroId))`. No banco real (`apps/IA Command/modules/database/migrations.js:245`), `whatsapp_allowed_numbers.id` é `TEXT` (UUID).
  - **Passos de reprodução:** Reproduzido em cópia descartável de `ia-command.db`: `Number(sample.id)` resulta `NaN` e toda prévia retorna `409 Número não encontrado no IA Command.`.
  - **Impacto real:** Impossibilita completamente o uso do gravador do IA Command em base real e provoca falsos conflitos em `recuperar()`.
  - **Correção mínima recomendada:** Usar `String(numeroId)` (sem `Number()`) em `gravacao-command.js:129` e ajustar `etapa4-command.test.js` para usar schema `TEXT` com UUIDs reais.
  - **Afeta tudo desligado / Sistema impedido:** Não afeta com tudo desligado; impede habilitar **IA Command**.

- **`CONCLUSAO-03` (Alta — UI Prévia do IA Command)**
  - **Arquivo e linha:** `apps/IAHUB/frontend/pessoas/fase2.js:237-240`.
  - **Evidência:** `exibir(v)` trata arrays esperando objetos `{ codigoProtheus }` ou `{ erp, modulo, liberado }`; ao receber arrays de strings de `pre.depois` (`empresas_permitidas` / `filiais_permitidas`), renderiza `'Bloqueado'`.
  - **Passos de reprodução:** Editar `empresas_permitidas` ou `filiais_permitidas` na UI do IA Command e clicar em `Conferir alteração`.
  - **Impacto real:** Operador visualiza `"Bloqueado"` na prévia ao alterar escopo Protheus válido, induzindo erro operacional.
  - **Correção mínima recomendada:** Em `exibir(v)`, tratar arrays de strings (`typeof x === 'string'`) retornando `v.join(', ')`.
  - **Afeta tudo desligado / Sistema impedido:** Não afeta com tudo desligado; impede habilitar **IA Command**.

- **`CONCLUSAO-04` (Alta — IA Service UI e alinhamento com contrato real)**
  - **Arquivo e linha:** `apps/IAHUB/frontend/pessoas/fase2.js:349`, `apps/IAHUB/backend/pessoas/gravacao-service.js:63, 196` e `apps/IAHUB/tests/pessoas/etapa2-service.test.js:21-26`.
  - **Evidência:** (1) UI oculta `preAnaliseAutomatica` e `estiloResposta`, e `<select>` de `papel` não trata `consultor`; (2) `gravacao-service.js:63` compara `consultores.telefone` sem normalização e `:196` não limpa `origem_sistema`/`origem_id`; (3) `etapa2-service.test.js` não cria os `UNIQUE INDEX` reais de `consultores`.
  - **Impacto real:** Risco de falha `SQLITE_CONSTRAINT_UNIQUE` no casamento de consultores por telefone com máscara diferente e edição parcial incompleta na UI do Service.
  - **Correção mínima recomendada:** Normalizar dígitos ao comparar `consultores.telefone`, limpar `origem_sistema = NULL, origem_id = NULL` em `gravacao-service.js`, completar os campos/opções na UI do Service e replicar os índices únicos reais em `etapa2-service.test.js`.
  - **Afeta tudo desligado / Sistema impedido:** Não afeta com tudo desligado; impede habilitar **IA Service**.

### GRUPO C — Melhorias recomendadas após implantação
- **`CONCLUSAO-05` (Média — IAHub reimportação após criação / `AUD-04`)**: Tratar em `gravacao-hub.js:87` o caso em que uma ficha com conta recém-criada é reimportada e unificada (`p.criadaHub`), evitando bloqueio de edição por `chaves.length > 1`.
- **`CONCLUSAO-06` (Média — IA Talk `canal_autorizacoes` / `AUD-10`)**: Chamar `atuacao.revogarDoUsuario(tDb, ...)` em `gravacao-talk.js` ao inativar membro, mantendo `revogada_em` consistente com `admin.js:256`.
- **`CONCLUSAO-07` (Baixa — UI polimento em `fase2.js` e `inicio.js`)**: Remover opção vazia duplicada em `erp_tipo` (`fase2.js:34, 377`), aplicar classe `.pa-erro` nas validações locais (`fase2.js:199-222`) e adicionar `AbortController` nas requisições `POST` em `inicio.js:21, 28`.
- **`CONCLUSAO-08` (Média — Sustentabilidade SQLite 50–100 empresas)**: Adicionar expurgo/arquivamento de lotes `anterior`/`revertido`/`descartado` em `destino.js`, ampliar `cacheEventos` (atualmente 8 empresas) e evitar retenção prolongada de `BEGIN IMMEDIATE` aninhados entre bancos.

### GRUPO D — Melhorias futuras para SQL Server
- **`CONCLUSAO-09` (Evolutiva — Portabilidade futura)**: Substituir `better-sqlite3` síncrono e `usuarios.json` por camada de repositório assíncrona com controle de concorrência otimista nativo em SQL Server (fora do escopo atual).

---

## 7. Lista Finita e Priorizada de Correções para Concluir o Projeto

| Ordem | Alvo | Correção objetiva | Critério de aceite | Teste comprobatório |
| --- | --- | --- | --- | --- |
| 1 | `GRUPO A` (`AUD-03`) | Commitar todos os arquivos novos e modificados de `Pessoas e acessos` após revisão do `git status`. | `git status` limpo para o conjunto de Pessoas e ZIP gerado contendo todos os módulos. | Conferência da lista de arquivos em `deploy/0-gerar-pacote.ps1` + teste de boot em `NODE_ENV=production`. |
| 2 | `GRUPO B` — IA Command (`CONCLUSAO-02`, `03`) | Trocar `Number(numeroId)` por `String(numeroId)` em `gravacao-command.js:129`; corrigir `exibir()` para strings em `fase2.js:237-240`; usar UUIDs `TEXT` no teste. | Prévia, confirmação, recuperação e reversão funcionando contra cópia real de `ia-command.db` e prévia legível na UI. | `etapa4-command.test.js` com schema UUID real + teste Playwright de prévia de escopo Protheus. |
| 3 | `GRUPO B` — IA Service (`CONCLUSAO-04`) | Normalizar dígitos na busca de `consultores`, limpar `origem_sistema`/`origem_id` na edição, expor `preAnaliseAutomatica`/`estiloResposta` na UI e adicionar índices únicos no teste. | Zero colisão de índice único em telefones formatados e todos os campos editáveis na UI. | `etapa2-service.test.js` com `UNIQUE INDEX` reais + teste Playwright na aba IA Service. |
| 4 | `GRUPO C` — IAHub & IA Talk (`CONCLUSAO-05`, `06`, `07`) | Ajustar `p.criadaHub` pós-unificação, chamar `atuacao.revogarDoUsuario` na inativação do Talk e corrigir select/CSS/timeout na UI. | Reimportação após criação editável sem bloqueio; `revogada_em` preenchido no Talk. | Casos adicionados em `etapa1-hub.test.js` e `etapa3-talk.test.js`. |

---

## 8. Plano de Homologação Individual

Pré-requisito comum: publicar com **`IAHUB_PESSOAS_HABILITADO` ausente** (tudo desligado), validar funcionamento normal de todos os sistemas e só então habilitar `IAHUB_PESSOAS_HABILITADO=1` em ambiente controlado com todas as 7 chaves em `Antigo` e gravações `Desligada`.

1. **Etapa 1 — IAHub (empresa piloto única)**
   - Habilitar `IAHUB_PESSOAS_GRAVACAO_NOME=1` e `IAHUB_PESSOAS_GRAVACAO_HUB=1`; ligar `hub-contas` → `Novo` → `Gravação` na empresa piloto.
   - Homologar criação de conta, atualização parcial (preservando `senha_hash`) e reversão.
2. **Etapa 2 — IA Service** *(após item 3 da seção 7)*
   - Habilitar `IAHUB_PESSOAS_GRAVACAO_SERVICE=1`; ligar `service-numeros` → `Novo` → `Gravação` na empresa piloto.
   - Homologar edição de analista/gestor, unicidade de `usuarioIdIahub`, preservação de `consultores.id` e `pre_analise_pessoal`, e reversão.
3. **Etapa 3 — IA Talk**
   - Habilitar `IAHUB_PESSOAS_GRAVACAO_TALK=1`; ligar `talk-usuarios` → `Novo` → `Gravação` na empresa piloto (mantendo **Setores e respostas** no Talk).
   - Homologar alteração de papel, bloqueio de inativação com conversa aberta, revogação de sessão e retorno a `Antigo`.
4. **Etapa 4 — IA Command** *(após item 2 da seção 7)*
   - Habilitar `IAHUB_PESSOAS_GRAVACAO_COMMAND=1`; testar primeiro em cópia descartável das **3 empresas em produção** (`TRADICIONAL` e `LOBO_GUARA`) validando `wa_lid`, `numero_id`, agendamentos, `modulo_*` e `protheus_web_user_permissions`.
   - Ligar `command-numeros` → `Novo` → `Gravação` em uma empresa por vez, mantendo retorno imediato para `Antigo`/`Desligada` em caso de qualquer divergência.
