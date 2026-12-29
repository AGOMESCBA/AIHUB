# Auditoria Final Independente — Cadastro Unificado de Pessoas e Acessos (Liberação Gradual em SQLite)

- **Data:** 29/12/2026
- **Repositório:** `C:\Apps\iahub` (`HEAD`: `99bcf66dd971d198549d61c72ecf431ec25fcd13`, com alterações e arquivos novos na árvore de trabalho)
- **Escopo:** Reauditoria conclusiva sobre SQLite, publicação com tudo desligado, `CONCLUSAO-01` a `CONCLUSAO-08`, `AUD-01` a `AUD-18`, integridade/recuperação, auditoria individual dos 4 sistemas, interface Playwright, diagnóstico do conflito de ID SoftExpert e preparação do commit.
- **Condições de execução:** Nenhum código-fonte, `.env`, chave ou banco original alterado; `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`; testes executados em memória ou cópias descartáveis.

---

## 1. Resumo Executivo

O desenvolvimento do **Cadastro Unificado de Pessoas e Acessos** em SQLite atingiu maturidade técnica para **encerramento da entrega atual e publicação com todas as funcionalidades desligadas por padrão**, sem risco funcional comprovado aos cadastros atuais.

- **Publicação desligada (`GRUPO A`):** Não existe nenhum defeito funcional impeditivo. A única pendência para empacotar (`deploy/0-gerar-pacote.ps1`) é **versionar no Git** os arquivos modificados e novos do módulo (`FINAL-01`).
- **IAHub, IA Talk e IA Command:** Prontos para iniciar **homologação gradual controlada** (após o commit), respeitando os pré-requisitos de ambiente e retorno imediato para `Antigo`/`Desligada`. Os **46/46** ciclos reais de gravação e reversão do **IA Command** foram reproduzidos com sucesso em cópia descartável das 5 empresas.
- **IA Service:** Reprovado apenas por **1 impedimento pontual (`FINAL-02` / `GRUPO B`)** — `gravacao-service.js` aplica validação de unicidade de `id_softexpert` (`conferirSoftExpert`) incompatível com a **migration v53** do IA Service, que permite o compartilhamento de `id_softexpert` entre analistas da mesma empresa (motivo do 1 registro bloqueado nos ensaios).

---

## 2. Ambiente e Arquivos Auditados

- **Documentação obrigatória:** `AGENTS.md`, `docs/padrao-pessoas-acessos.md`, `docs/codex/ia-command.md`, `docs/PESSOAS-CORRECOES-POS-AUDITORIA-2912.md`, `docs/AUDITORIA-INDEPENDENTE-PESSOAS-CONCLUSAO-SQLITE.md`.
- **Backend Pessoas & Suporte:** `index.js`, `apps/IAHUB/backend/pessoas/{central,destino,fase2,fase3,fontes,gravacao-command,gravacao-hub,gravacao-nome,gravacao-service,gravacao-talk,piloto-arquivo,previa,registro-simulacoes,rotas,simulador,transacao-sistema}.js`, `apps/IAHUB/backend/crud/{index,usuarios-json}.js`, `apps/IAHUB/backend/usuarios/{alterar-nome,atualizar-parcial,database,routes}.js`, `apps/IAHUB/backend/{platform-numeros-ia-service,platform-store,platform-schema}.js`.
- **Frontend & Shells:** `apps/IAHUB/frontend/pessoas/{index.html,inicio.js,fase2.js,tela.js,tela.css}`, `packages/ui/frontend/js/{inicio-sistemas,pessoas-navegacao}.js`, `apps/IA Administracao/frontend/administracao.html`, `apps/IA Command/frontend/js/pessoas-command.js`, `apps/IA Service/frontend/js/pessoas-service.js`, `apps/IA Talk/frontend/js/talk-abas.js`, `scripts/iahub-rotas-locais.cjs`.
- **Sistemas integrados e schemas reais:** `apps/IA Service/backend/database/migrations.js`, `apps/IA Service/backend/repositories/consultor-repository.js`, `apps/IA Talk/backend/{rotas/admin,acesso/sessoes,atuacao/index,atendimento/transferencia-lote}.js`, `apps/IA Command/modules/database/migrations.js`, `deploy/0-gerar-pacote.ps1`.

---

## 3. Evidências dos Testes

| Suíte / Ensaio | Escopo | Resultado | Métricas / Observações |
| --- | --- | --- | --- |
| `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`) | Suíte completa de Pessoas | **78/78 aprovados** (`0` falhas) | `79409.6854 ms` |
| `apps/IAHUB/tests/pessoas/shell.test.js` (pasta temporária) | Shell desktop (`1440x900`) e celular (`390x844`) | **1/1 aprovado** (`Desktop OK`, `Celular OK`) | `18597.1652 ms` (total 78+1 = **79/79** aprovados) |
| `apps/IAHUB/tests/pessoas/etapa4-command.test.js` | Reauditoria isolada Command | **1/1 aprovado** | UUID `TEXT` na empresa 1 e proteção multiempresa |
| `simular-base-local.js --simular` | Cópia descartável da base local | **Aprovado** | 5 empresas, 108 origens, 46 números Command, 8 contas Talk, 31 chaves |
| `medir-listagem.js` & `--stress` | 1.000, 2.000 e 10.000 pessoas | **Aprovado** | Medianas: `44 ms` (1k), `146 ms` (2k), `686 ms` (10k), `129 ms` (1k denso) |
| `medir-separados.js` | ~500 mil decisões de separação | **Aprovado** | `1519 ms` (`pendente: false`), `879 ms` (`pendente: true`) |
| IA Talk (`empresa-aba`, `c12-menu-setores`, `x1-menu-setores`) | Regressão IA Talk | **27/27 aprovados** | `1732.9786 ms` |
| IA Service (`jaade-consultor-whatsapp.test.js`) | Regressão IA Service | **28/28 aprovados** | `5042.1757 ms` |
| Playwright visual (`1440x900` e `390x844`, claro/escuro) | Overflow e erros JS | **4/4 aprovados** | `overflow: false`, `overflowChaves: false`, `errs: []` |
| Ensaio independente em cópia de `ia-command.db` real | 5 empresas reais | **46/46 ciclos aprovados** (`cmdOk: 46, cmdFail: 0`) | Prévia, confirmação, leitura e reversão em UUIDs reais |
| Ensaio independente em cópia de `iahub-platform.db` + `ia-service.db` | 10 registros reais | **9 aprovados, 1 bloqueado (`409`)** | Bloqueio reproduzido: `'ID SoftExpert já associado a outro consultor.'` |

---

## 4. Matriz `CONCLUSAO-01` a `CONCLUSAO-08`

| ID | Descrição anterior | Situação atual | Evidência |
| --- | --- | --- | --- |
| `CONCLUSAO-01` | Arquivos não versionados no `HEAD` | **Pendente de commit** | `git status` mantém `27` arquivos `M` e arquivos `??` fora de `99bcf66d`; pendência operacional de publicação (`GRUPO A`). |
| `CONCLUSAO-02` | `Number(numeroId)` em `gravacao-command.js:129` | **Corrigido e validado** | `gravacao-command.js:140-146` usa `String(numeroId)`; `46/46` ciclos reais em UUIDs `TEXT` aprovados. |
| `CONCLUSAO-03` | `exibir()` mostrando `"Bloqueado"` no Command | **Corrigido e validado** | `apps/IAHUB/frontend/pessoas/fase2.js:307-314` formata strings e objetos Protheus corretamente; `"Bloqueado"` só ocorre em itens `modulo`. |
| `CONCLUSAO-04` | IA Service: telefone, `origem_sistema`, UI e `UNIQUE` | **Parcialmente corrigido** | Telefone normalizado (`digitos`), `origem_sistema`/`origem_id` limpos e restaurados, UI com `preAnaliseAutomatica`, `estiloResposta` e catálogo; **remanesce** `conferirSoftExpert` bloqueando ID compartilhado permitido na v53 (`FINAL-02`). |
| `CONCLUSAO-05` | IAHub reimportação/unificação pós-criação (`AUD-04`) | **Corrigido e validado** | `gravacao-hub.js:71-95, 239` usa `p.membros` e `p.criadaHub` para preservar vínculo após reimportação e unificação. |
| `CONCLUSAO-06` | IA Talk `canal_autorizacoes.revogada_em` (`AUD-10`) | **Corrigido e validado** | `gravacao-talk.js:269-270, 290` chama `atuacao.revogarDoUsuario(tDb, ...)` na mesma transação `IMMEDIATE`; validado em `etapa3-talk.test.js:158-165`. |
| `CONCLUSAO-07` | UI: select duplicado, `.pa-erro` e timeout | **Corrigido (ressalva visual menor)** | `campo()` usa `new Set` (`fase2.js:36`), validações locais aplicam `.pa-erro` + `role="alert"`, `inicio.js:21-34` aplica `AbortController` de `30 s`. (`.pa-erro` em `tela.css:96` aplica apenas cor sem borda/fundo.) |
| `CONCLUSAO-08` | Viabilidade definitiva em SQLite | **Confirmado viável** | WAL, `IMMEDIATE`, `HUB_OperacaoSistema` e cache incremental atendem ao porte atual; recomendações de expurgo para 50–100 empresas permanecem no `GRUPO C`. |

---

## 5. Validação das Correções `AUD-01` a `AUD-18`

- **`AUD-01`, `AUD-02`:** Corrigidos e validados (`AbortController` `1500 ms` em `/disponivel`, cache limpo em `.finally()`, suporte a domínio/IP/portas/proxy via `IAHUB_PESSOAS_HABILITADO=1`).
- **`AUD-03`:** Pendente de commit prévio ao empacotamento (`FINAL-01`).
- **`AUD-04`, `AUD-05`:** Corrigidos e validados (`p.criadaHub` por `membros`/`contaId`; `ausentes` deletados na reversão e `atualizado_em` restaurado).
- **`AUD-06`, `AUD-07`, `AUD-08`:** Corrigidos e validados (`resolverIdentityId` para `platform_identity_roles`, remoção segura de registros criados na reversão, unicidade de `usuarioIdIahub` na prévia e transação).
- **`AUD-09`, `AUD-10`, `AUD-11`, `AUD-12`:** Todos corrigidos e validados (`DIR_DADOS/ia-talk.db`, `conversas` abertas, `atuacao.revogarDoUsuario`, bloqueio de reversão global em compartilhados, `sessoes.revogarDoUsuario` na mesma transação).
- **`AUD-13`, `AUD-14`, `AUD-15`, `AUD-16`, `AUD-17`, `AUD-18`:** Todos corrigidos e validados em `gravacao-command.js`, `transacao-sistema.js` e `fase2.js` (`boolean` estrito, `antes_hash` + `IMMEDIATE` em UUIDs reais, `recuperar()`, `limitarEscopo` fail-closed, envio exclusivo de delta e prévia obrigatória).

---

## 6. Segurança da Publicação Desligada

1. **Padrão inicial seguro:** Em `apps/IAHUB/backend/pessoas/fase2.js:5-13, 138, 156-167`, todas as 7 chaves nascem em `antigo` e todos os 5 gravadores nascem `false` (`Desligada`).
2. **Produção sem `IAHUB_PESSOAS_HABILITADO=1`:** `rotas.js:8-17, 42-48, 70-77` retorna `404` em `/api/iahub/pessoas` e `/iahub/pessoas*`, e `200 { habilitado: false }` em `/api/iahub/pessoas/disponivel`. Os 4 frontends (`administracao.html`, `inicio-sistemas.js`, `pessoas-navegacao.js`, `talk-abas.js`) verificam `/disponivel` antes de qualquer chamada à API principal.
3. **Boot sem efeito colateral:** `index.js:650` apenas registra rotas; `abrirDestino(true)` e `getTalkDb()` só executam dentro de `POST /api/iahub/pessoas` (`rotas.js:88`), não havendo abertura ou migração de SQLite/JSON no boot.
4. **Independência das 6 variáveis de ambiente:** `IAHUB_PESSOAS_HABILITADO` (acesso geral em produção) e as cinco `IAHUB_PESSOAS_GRAVACAO_{NOME,HUB,SERVICE,TALK,COMMAND}` (`rotas.js:91-104`) são totalmente isoladas entre si.
5. **Retorno para `Antigo`:** `fase2.js:359-363` desliga automaticamente os gravadores ligados ao voltar para `antigo`; retornar para `novo` exige novo evento `Alterar gravação*` com `seq > troca.seq`.

---

## 7. Integridade e Recuperação

- **`HUB_OperacaoNome` e `HUB_OperacaoSistema` (`destino.js:41-56`):** Índices únicos parciais garantem exclusividade por alvo em `estado='aplicando'`; `ordem_aplicacao` garante ordenação determinística na reversão.
- **`transacao-sistema.js:5-23`:** `comDestinos` abre transações `IMMEDIATE` nos bancos de destino envolvendo `db.atomico` para gravar `depois_hash` antes de finalizar `registrar(op, 'aplicada')`. Quedas antes do commit reconciliam para `'interrompida'`, após o commit reconciliam para `'aplicada'`, e divergências viram `'conflito'` sem reaplicação automática.
- **`usuarios-json.js:20-42`:** Lock via `.lock.sqlite` `.immediate()`, escrita em `.tmp` com `fsyncSync`, conferência do texto contra escrita externa concorrente e `renameSync`.

---

## 8. Resultado Individual dos Sistemas

- **IAHub:** Criação vinculada à ficha, bloqueio de duplicidade, preservação em reimportação/unificação, atualização parcial preservando `senha_hash`, nulos/ausentes e campos legados, proteção de admins e contas multiempresa. **Pronto para homologação.**
- **IA Talk:** Separação `usuarios`/`membros`, bloqueio de inativação com conversa aberta em `conversas`, revogação de `canal_autorizacoes` e `sessoes` na mesma transação `IMMEDIATE`, bloqueio de alteração/reversão global em compartilhados, preservação de `Setores e respostas`. **Pronto para homologação.**
- **IA Command:** UUIDs `TEXT` suportados, **46/46** números gravados e revertidos em cópias reais das 5 empresas, preservação de `numero_id`, `wa_lid`, `scheduled_question_recipients`, `usuario_id` e `ultimo_sync_em`, espelho `modulo_*`, `limitarEscopo` fail-closed contra wildcards e isolamento `TRADICIONAL`/`LOBO_GUARA`. **Pronto para homologação.** *(Nota: mock de `protheus_web_user_permissions` e `scheduled_question_recipients` em `etapa4-command.test.js` ainda usa `INTEGER` no lugar de `TEXT`, sem afetar o código de produção.)*
- **IA Service:** Normalização de telefones, preservação de `consultores.id`, `pre_analise_pessoal` e papéis de outros sistemas, limpeza/restauração de `origem_sistema`/`origem_id` e `atualizado_em`, catálogo de usuários e campos na UI alinhados a `platform-numeros-ia-service.js` (`analista`/`gestor` no chat web, `Consultor` separado). **Bloqueado para homologação** pelo `FINAL-02` (`conferirSoftExpert`).

---

## 9. Resultado da Auditoria Visual

Playwright validado em `1440x900` e `390x844`, temas claro e escuro:
- Sem overflow horizontal (`overflow: false`, `overflowChaves: false`) e zero erros JS (`errs: []`).
- Abertura dentro do sistema de origem sem redirecionar ao IA Gestão, preservação de abas, `Padrão` e `Órbita`, agrupamento/expansão, comparação `Atual → Proposto`, envio exclusivo de delta, catálogo IAHub, pré-análise, estilo de resposta, empresas/filiais do Command, proteção contra saída com alterações pendentes (`beforeunload` + `podeSair`) e timeout de `30 s` em `inicio.js`.

---

## 10. Diagnóstico do Conflito de ID SoftExpert

- **Fato observado na base local:** Em `iahub-platform.db` (`empresa_id = 1`), dos 10 registros `ia-service/chat-web`, 9 coincidem com `consultores.id_softexpert` e **1 registro** possui `idSoftexpert = '957'` na Platform enquanto `consultores` ainda tem `id_softexpert = '4'`, havendo **outro** consultor já com `id_softexpert = '957'` (além de 3 consultores compartilhando `'0'`).
- **Diagnóstico:** A **migration v53** (`apps/IA Service/backend/database/migrations.js:1316-1322`) e `consultor-repository.js:141-148` **permitem explicitamente** que dois analistas da mesma empresa compartilhem o mesmo `id_softexpert` (substituindo o índice único pelo índice não-único `idx_svc_consultores_empresa_softexpert`). `platform-numeros-ia-service.js` segue essa regra e não bloqueia.
- **Conclusão:** O bloqueio ocorre porque `gravacao-service.js:188-191` implementou `conferirSoftExpert` com uma restrição de unicidade já removida do IA Service (e `etapa2-service.test.js:28` recriou o índice único antigo).
- **Correção segura:** Remover `conferirSoftExpert` e suas chamadas em `gravacao-service.js:188-191, 234, 328, 382` e atualizar `etapa2-service.test.js:28` para o índice não-único real.

---

## 11. Preparação do Futuro Commit

O script `deploy/0-gerar-pacote.ps1` empacota **exclusivamente o `HEAD`**. No estado atual (`99bcf66d`):
- **Não há alterações de outros projetos** fora de `tmp/` (que já é excluído pelo script).
- **Arquivos que precisam integrar o futuro commit único:**
  - `27` arquivos modificados (`M`) em `apps/IAHUB/`, `apps/IA Administracao/`, `apps/IA Command/`, `apps/IA Service/`, `apps/IA Talk/`, `packages/ui/`, `scripts/iahub-rotas-locais.cjs` e `docs/`.
  - Todos os arquivos novos (`??`) de código de produção (`apps/IAHUB/backend/pessoas/*.js`, `apps/IAHUB/backend/crud/usuarios-json.js`, `apps/IAHUB/backend/usuarios/{alterar-nome,atualizar-parcial}.js`, `apps/IAHUB/frontend/pessoas/fase2.js`, `packages/ui/frontend/js/pessoas-navegacao.js`, `apps/IA Command/frontend/js/pessoas-command.js`, `apps/IA Service/frontend/js/pessoas-service.js`), além dos testes em `apps/IAHUB/tests/pessoas/` e documentação em `docs/`.
- **Risco de publicação parcial:** Commitar arquivos `M` sem os `??` de backend quebrará o `require()` no boot (`crud/index.js` -> `usuarios-json.js`; `rotas.js` -> `central.js` -> `fase2.js`).

---

## 12. Pendências Obrigatórias (Classificação em 4 Grupos)

### GRUPO A — Defeitos que impedem publicar com tudo desligado
- **Nenhum defeito funcional.**
- **`FINAL-01` (Pendência operacional de preparação):** Versionar no Git todos os arquivos `M` e `??` do Cadastro Unificado antes de rodar `deploy/0-gerar-pacote.ps1` (não é defeito de código).
  - *Critério de aceite:* `git status` sem arquivos de código pendentes de Pessoas e boot limpo em `NODE_ENV=production`.

### GRUPO B — Defeitos que impedem habilitar determinado sistema ou rotina
- **`FINAL-02` (Alta — IA Service):**
  - *Arquivo e linha:* `apps/IAHUB/backend/pessoas/gravacao-service.js:188-191, 234, 328, 382` e `apps/IAHUB/tests/pessoas/etapa2-service.test.js:28`.
  - *Evidência e reprodução:* Ensaio em cópia descartável de `iahub-platform.db` + `ia-service.db` bloqueou 1 dos 10 registros reais (`409 ID SoftExpert já associado a outro consultor`).
  - *Impacto real:* Impede editar/sincronizar analistas que compartilham `id_softexpert` (permitido pela migration v53 do IA Service).
  - *Correção mínima:* Remover `conferirSoftExpert` e suas chamadas em `gravacao-service.js`; usar índice não-único em `etapa2-service.test.js:28`.
  - *Critério de aceite:* 10/10 registros reais do IA Service gravados e revertidos em cópia descartável, mais caso de teste com `id_softexpert` compartilhado.
  - *Sistema afetado / Ocorre desligado:* **IA Service** / **Não**.

### GRUPO C — Melhorias recomendadas após implantação
- **`FINAL-03` (Baixa — `etapa4-command.test.js`):** Alinhar `protheus_web_user_permissions.id` e `scheduled_question_recipients.{id,job_id}` de `INTEGER` para `TEXT` (UUID) e incluir índices reais no mock de teste.
- **`FINAL-04` (Baixa — UI CSS):** Adicionar borda/fundo de destaque em `.pa-erro` (`apps/IAHUB/frontend/pessoas/tela.css:96`).
- **`FINAL-05` (Média — Escala SQLite 50–100 empresas):** Expurgar lotes `anterior`/`revertido`/`descartado` antigos em `destino.js` e ampliar `cacheEventos` (atualmente 8 empresas).

### GRUPO D — Melhorias futuras para SQL Server
- **`FINAL-06` (Evolutiva):** Abstração assíncrona de repositório para substituir `better-sqlite3` e `usuarios.json` na futura migração para SQL Server.

---

## 13. Melhorias Futuras
Manter o foco pós-implantação exclusivamente nos itens do **GRUPO C** (`FINAL-03` a `FINAL-05`) e, quando o projeto SQL Server for iniciado, tratar o **GRUPO D** (`FINAL-06`).

---

## 14. Plano de Homologação Gradual

1. **Publicação desligada:** Commitar integralmente os arquivos do módulo (`FINAL-01`), gerar pacote único (`deploy/0-gerar-pacote.ps1`) e publicar com `IAHUB_PESSOAS_HABILITADO` ausente.
2. **IAHub (1ª onda):** Ativar `IAHUB_PESSOAS_HABILITADO=1`, `IAHUB_PESSOAS_GRAVACAO_NOME=1`, `IAHUB_PESSOAS_GRAVACAO_HUB=1` e habilitar `hub-contas` em uma empresa piloto.
3. **IA Talk (2ª onda):** Ativar `IAHUB_PESSOAS_GRAVACAO_TALK=1` e habilitar `talk-usuarios` na empresa piloto (mantendo Setores e respostas no Talk).
4. **IA Command (3ª onda):** Ativar `IAHUB_PESSOAS_GRAVACAO_COMMAND=1` e habilitar `command-numeros` gradualmente por empresa (`TRADICIONAL` e `LOBO_GUARA`), mantendo retorno imediato a `Antigo`/`Desligada`.
5. **IA Service (4ª onda — após `FINAL-02`):** Aplicar a correção `FINAL-02`, validar 10/10 em cópia descartável e só então ativar `IAHUB_PESSOAS_GRAVACAO_SERVICE=1`.

---

## 15. Matriz de Decisão Obrigatória

| Pergunta | Resposta |
| --- | --- |
| Podemos encerrar o desenvolvimento da entrega atual? | **APROVADO COM RESSALVAS** *(falta apenas `FINAL-02` para o IA Service)* |
| Podemos preparar o commit de publicação? | **SIM** |
| Podemos publicar com todas as funcionalidades desligadas? | **SIM** *(após o commit único de `FINAL-01`)* |
| Os cadastros antigos permanecerão funcionando normalmente? | **SIM** |
| Podemos habilitar o IAHub em homologação? | **SIM** |
| Podemos habilitar o IA Service em homologação? | **NÃO** *(aguarda `FINAL-02`)* |
| Podemos habilitar o IA Talk em homologação? | **SIM** |
| Podemos habilitar o IA Command em homologação? | **SIM** |
| Existe risco comprovado de perda de dados? | **NÃO** |
| Existe risco comprovado de ampliação indevida de permissões? | **NÃO** |
| Existe risco comprovado de vazamento entre empresas? | **NÃO** |
| A solução é adequada para continuidade em SQLite? | **SIM** |
| Podemos iniciar a implantação gradual? | **SIM** *(publicação desligada + IAHub, IA Talk e IA Command; IA Service após `FINAL-02`)* |

---

### Lista Finita de Pendências Obrigatórias para Avançar
1. **Para publicar com tudo desligado (`GRUPO A`):** Realizar o commit único dos arquivos `M` e `??` do Cadastro Unificado (`FINAL-01`). **Não há bloqueadores funcionais no código.**
2. **Para habilitar o IA Service (`GRUPO B`):** Remover `conferirSoftExpert` em `apps/IAHUB/backend/pessoas/gravacao-service.js` e ajustar o índice em `etapa2-service.test.js:28` (`FINAL-02`). **IAHub, IA Talk e IA Command já estão tecnicamente liberados para homologação gradual.**
