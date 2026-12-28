# AUDITORIA TÉCNICA INDEPENDENTE — IA SERVICE / JAADE
**Assunto:** Classificação inteligente de serviços na abertura de chamados pelo WhatsApp  
**Auditor:** Antigravity (Auditoria Técnica Independente)  
**Data:** 28/12/2026  
**Veredito Geral:** **APROVADO COM RESSALVAS**

---

## 1. Resumo Executivo

A reauditoria independente do **IA Service** confirma que os **14 apontamentos anteriores** foram tratados na implementação atual: o serviço na abertura via WhatsApp passou a ser classificado por IA a partir do relato do solicitante utilizando o catálogo válido de cada produto (incluindo `FSW` para Protheus quando em triagem WhatsApp), com fallback exclusivo para os serviços padrão configuráveis (`aberturaServicoPadrao` e `aberturaServicoPadraoSe`), sem fallback provisório hardcoded e mantendo o fluxo de **Error.log por e-mail** completamente isolado e funcional.

**Não foram encontrados bloqueadores críticos** que impeçam a publicação. Todas as suítes executadas passaram integralmente (**193/193** nas 9 suítes obrigatórias, **210/210** nas 9 suítes complementares Jaade/PA/SoftExpert e **4/4** nos testes independentes + Playwright).

Entretanto, há **ressalvas importantes** que devem ser observadas na implantação e priorizadas na próxima rodada de melhorias:
1. **[ALTO — Operacional na publicação]** Empresas com `abertura_whatsapp = 1` legado (antes da `v134`) terão a fila automática de WhatsApp pausada (`intervalo()` retorna `null`) e a abertura manual bloqueada até que um administrador configure `aberturaServicoPadrao` e `aberturaServicoPadraoSe` na tela.
2. **[MÉDIO — Frontend]** Em falha HTTP (`500`/`503`) de `/catalogo-protheus` ou `/catalogo-softexpert`, `_carregarModulosAbertura` engole o erro e desbloqueia `#btn-jade-salvar` (os 4 selects permanecem `disabled` preservando os valores salvos via `undefined`, mas o salvamento de outros campos ocorre sem bloquear). Além disso, `carregarGruposAvisoJade`, `carregarUsuariosTalkAvisoJade`, `carregarSetoresTalkJade` e `carregarParametrosWhatsappJaade` não possuem guarda pós-`await` contra troca rápida de fonte/empresa (`A → B → A`).
3. **[MÉDIO — Cache e retentativa]** `_classificarServicoPorIA`, `_classificarModuloPorIA` e `gerarAssuntoCurto` capturam falhas de IA internamente e retornam fallback sem rejeitar a `Promise`, fazendo com que `_lembrarIA` armazene o fallback em cache por **30 minutos** após falhas transitórias de provedor.
4. **[MÉDIO — Contrato / Fluxo]** Em `executar()`, se `anterior` for `null` e a primeira chamada `se.abrir` retornar `recusada` sem protocolo, `se.abrir` é chamado uma segunda vez na mesma execução; e em `montarCampos()`, `textoIso()` remove caracteres fora de ISO-8859-1 após a validação de campos obrigatórios.

---

## 2. Identificação da Versão Auditada

- **Commit HEAD:** `fd0d3ae9` (`feat(jaade): conversa livre com IA na abertura de chamado`)
- **Arquivos modificados na árvore de trabalho (não commitados) considerados:**
  - `apps/IA Service/backend/database/migrations.js`
  - `apps/IA Service/backend/repositories/jade-pa-repository.js`
  - `apps/IA Service/backend/routes/index.js`
  - `apps/IA Service/backend/services/jaade-whatsapp-se.js`
  - `apps/IA Service/backend/services/jade-pa-service.js`
  - `apps/IA Service/backend/services/radar-clientes-service.js`
  - `apps/IA Service/frontend/base-historica.html`
  - `apps/IA Service/frontend/js/tab-manager.js`, `apps/IA Service/frontend/shell.html`, `apps/IA Service/frontend/js/pessoas-service.js`
  - `apps/IA Service/tests/*.test.js` (`jaade-agendas-ui`, `jaade-agendas`, `jaade-consultor-whatsapp`, `jaade-empresa-config`, `jaade-fase1-anexo`, `jaade-whatsapp-se`, `softexpert-abertura`)

---

## 3. Arquivos e Funções Analisados

| Arquivo | Escopo Auditado |
|---|---|
| `backend/database/migrations.js` | Migrações `v134` (linhas 2414–2422) e `v135` (linhas 2423–2430), helper `adicionarColuna` (6–9) |
| `backend/database/index.js` | Executor de migrações `schema_migrations` (75–95) |
| `backend/repositories/jade-pa-repository.js` | `_servicoPadrao` (19–24), `_config`, `salvarConfig`, `_salvarConfig` (101–215) |
| `backend/routes/index.js` | `PUT /api/ia-service/base-historica/fontes/:id/jade-pa` (821–844), middlewares de contexto/rotina (80–85) |
| `backend/routes/radar-email-routes.js` | Guard admin (38–49), `/catalogo-protheus` (116), `/catalogo-softexpert` (117) |
| `backend/services/jaade-empresa-config.js` | `salvarComChave` (62–85), preservação da chave legada |
| `backend/services/radar-clientes-service.js` | `catalogoProtheus` (230–252), `modulosSoftexpert` (255–274), `servicoPorOid` (276–290) |
| `backend/services/jaade-whatsapp-se.js` | `servicoValido` (7–11), `intervalo` (23–28), `_classificarModuloPorIA`, `_classificarServicoPorIA` (125–150), `_lembrarIA` (172–201), `preparar` (204–285), `executar` (433–491) |
| `backend/services/softexpert-abertura-service.js` | `montarCampos` (70–104), `reservar` (286–315), `_prosseguir` (499–615), `retomar` (697–710), `reconciliarPendentes` (755–790) |
| `backend/services/softexpert-classificacao.js` | `SERVICOS`, `classificarProtheus` (71–91), `textoIso` (99–103) |
| `backend/services/radar-incidentes-service.js` | Abertura por e-mail / `Error.log` (87–96, 174–230, 501–540) |
| `backend/services/jaade-protecao.js` | `protegerTexto` (20–51) |
| `backend/services/ai-provider-client.js` | `candidatosElegiveis` (593–595), `chamarIA`, timeout e limites Groq (17, 34–52, 204–261, 498–499) |
| `frontend/base-historica.html` | UI dos selects (983–1005), `_carregarModulosAbertura` (1795–1865), carregamentos paralelos (1889–2181, 2788–2828), `salvarJadePa` (3646–3723) |

---

## 4. Matriz Individual dos 14 Apontamentos

| ID | Apontamento | Classificação | Evidência Principal |
|---|---|---|---|
| **ACH-01** | Serviço fixo para customizações | **CORRIGIDO E VALIDADO** | `jaade-whatsapp-se.js:204,212-213` envia `U_*(` para `_classificarServicoPorIA`; `radar-clientes-service.js:224-232` inclui `FSW` com `{triagemWhatsapp: true}`. |
| **ACH-02** | Migração v134 | **CORRIGIDO E VALIDADO** | `migrations.js:2414-2430` usa `adicionarColuna` idempotente; `jade-pa-repository.js:141-149` trata `legadoPendente`; `jaade-whatsapp-se.js:25` bloqueia fila até configurar. Testado em SQLite legado. |
| **ACH-03** | Permissões administrativas | **CORRIGIDO E VALIDADO** | `routes/index.js:828-831` barra não-admin (`403`) para qualquer campo de abertura (`!== undefined`, inclusive `null`/`false`); `jaade-empresa-config.js:63-68` protege `aberturaSoftexpert`. Testado via script independente. |
| **ACH-04** | Cache da IA | **CORRIGIDO COM RISCO RESIDUAL** | `jaade-whatsapp-se.js:206-216` inclui `hash(cat.modulos)` e `hash(cat.servicos||[])` na chave; serviço padrão consulta `servicoPorOid` sem cache. Risco residual: fallback em falha transitória é cacheado por 30 min. |
| **ACH-05** | Concorrência e assinatura | **CORRIGIDO COM RISCO RESIDUAL** | `_lembrarIA` (`L193-201`) compartilha `Promise` em andamento (validado com 2 prévias simultâneas = 1 chamada IA); `assinatura` cobre `campos` + `r.versao`; trava SQLite `integracao='abrindo'`. Risco residual: cache local não compartilhado entre processos distintos (site vs. jobs). |
| **ACH-06** | Retomada de abertura | **CORRIGIDO COM RISCO RESIDUAL** | `preparar` (`L213-223`) e `_prosseguir` (`L499,526`) usam `reserva.dados_json` sem recalcular; estados `reservada..recusada` consistentes. Risco residual: dupla chamada `se.abrir` em `executar()` (`L460-465`) quando `anterior === null` e 1ª tentativa retorna `recusada` sem protocolo; e descarte imediato em `indeterminada` sem correlação. |
| **ACH-07** | Contrato de validação dos serviços | **CORRIGIDO COM RISCO RESIDUAL** | `servicoValido` (`L7-11`) valida `oid`, `nome`, `nivel`, `sla`, `Number.isFinite(horas) && horas > 0` e unicidade no catálogo (`L214-215`). Risco residual: `textoIso` (`softexpert-abertura-service.js:97`) roda após validação de `obrigatorios`. |
| **ACH-08** | Perda de parâmetros durante carregamento | **PARCIALMENTE CORRIGIDO** | `ctx.pronto` trava `#btn-jade-salvar` enquanto carrega e selects com falha ficam `disabled` (`undefined` no PUT preserva banco). Porém, erro HTTP em `/catalogo-*` é engolido (`L1819-1823`) e desbloqueia `#btn-jade-salvar`; `_waParamsCarregados` e `jadeSetoresTalk.carregado` não resetam na troca de fonte/empresa. |
| **ACH-09** | Troca rápida de fontes e empresas | **PARCIALMENTE CORRIGIDO** | `carregarJadePa` (`consultaJaade`) e `_carregarModulosAbertura` (`formularioAtualJade`) têm guarda pós-`await`. Porém, `carregarGruposAvisoJade`, `carregarUsuariosTalkAvisoJade`, `carregarSetoresTalkJade` e `carregarParametrosWhatsappJaade` não têm guarda pós-`await`, permitindo sobrescrita em `A → B → A`. |
| **ACH-10** | Regressão no Error.log por e-mail | **CORRIGIDO E VALIDADO** | `radar-incidentes-service.js` não referencia `aberturaServicoPadrao`/`Se`; usa `classificarProtheus` e `aberturaModuloPadrao`. Validado em todos os cenários pelas suítes `softexpert-abertura.test.js` e `radar-email.test.js`. |
| **ACH-11** | Proteção da classificação por IA | **CORRIGIDO COM RISCO RESIDUAL** | `_classificarServicoPorIA` usa `protegerTexto`, instrução anti-injection no `systemPrompt`, JSON serializado no `userPrompt`, validação estrita de índice e timeouts. Risco residual: `_classificarModuloPorIA` (`L100-115`) não possui a mesma instrução anti-injection nem regex ancorada. |
| **ACH-12** | Respostas malformadas da IA | **CORRIGIDO E VALIDADO** | Regex ancorada `/^\{\s*"indice"\s*:\s*(?:null|0|[1-9]\d*)\s*\}$/` + `Number.isSafeInteger` (`L141-146`). Todos os 10 casos malformados testados caíram corretamente no serviço padrão. |
| **ACH-13** | Observação de triagem N1 | **CORRIGIDO E VALIDADO** | `jaade-whatsapp-se.js:220-228` concatena `notaServico` (`ia` vs `padrao`) a todas as origens de módulo (`ia`, `inferido`, `informado`, `padrao`) de forma clara e precisa. |
| **ACH-14** | Qualidade dos testes | **PARCIALMENTE CORRIGIDO** | Suítes reais (`softexpert-abertura.test.js`, `radar-email.test.js`) têm alta qualidade com Express + SQLite `:memory:`. Porém `jaade-consultor-whatsapp.test.js` mantém mock obsoleto de `iaservice.abertura.softexpert`, `jaade-fase1-anexo.test.js` omite campos no stub, e faltam testes automatizados para falha de `/catalogo-*` e troca `A → B → A` na UI. |

---

## 5. Novos Problemas Encontrados (com Evidências, Reprodução e Correção)

### NOVO-01 [MÉDIO] — Falha de catálogo desbloqueia botão Salvar e não sinaliza erro ao usuário
- **Evidência:** `apps/IA Service/frontend/base-historica.html:1819-1823` e `1856-1860`.
- **Cenário de reprodução:** Simular HTTP 503 em `/catalogo-protheus` e `/catalogo-softexpert` ao abrir a aba Jaade.
- **Esperado vs. Encontrado:** Esperava-se manter aviso explícito de falha de catálogo; embora os selects fiquem `disabled` (preservando os valores gravados no PUT), o `try/catch` engole o erro, `ctx.pronto` vira `true` e `#btn-jade-salvar` é desbloqueado normalmente.
- **Bloqueia publicação?** Não.
- **Correção recomendada:** Sinalizar visualmente a falha de carregamento do catálogo na seção de abertura e oferecer botão de recarregar catálogo antes de habilitar alterações nessa seção.

### NOVO-02 [MÉDIO] — Race condition em carregamentos paralelos na troca rápida Fonte/Empresa (`A → B → A`)
- **Evidência:** `apps/IA Service/frontend/base-historica.html:1889-1920` (`carregarParametrosWhatsappJaade`), `2011-2024` (`carregarUsuariosTalkAvisoJade`), `2060-2073` (`carregarGruposAvisoJade`), `2788-2828` (`carregarSetoresTalkJade`).
- **Cenário de reprodução:** Alternar rapidamente Fonte A → Fonte B com resposta lenta da Fonte A; ou alterar `window._iahubEmpresa` durante `carregarParametrosWhatsappJaade`.
- **Esperado vs. Encontrado:** Respostas tardias da fonte/empresa anterior sobrescrevem variáveis globais (`jadeGruposAviso`, `jadeSetoresTalk`, `_waParamsCarregados`) e elementos DOM da seleção atual.
- **Bloqueia publicação?** Não.
- **Correção recomendada:** Passar `ctx` / `seq` / `fonteId` / `empresaId` e validar `formularioAtualJade(ctx)` após cada `await` nas 4 funções, além de resetar `_waParamsCarregados` e `jadeSetoresTalk.carregado` no início da troca.

### NOVO-03 [MÉDIO] — Cache de fallback por 30 min após falha transitória da IA e ausência de teto no `_memoIA`
- **Evidência:** `apps/IA Service/backend/services/jaade-whatsapp-se.js:115, 152, 172-201`.
- **Cenário de reprodução:** Timeout momentâneo do provedor de IA durante `previa()` faz `_classificarServicoPorIA` retornar `null` sem rejeitar; `_lembrarIA` grava `null` por 30 min.
- **Esperado vs. Encontrado:** Em falha transitória de rede/timeout, chamadas subsequentes nos próximos 30 min não tentam a IA novamente; além disso, `_memoIA` não possui limite máximo de chaves.
- **Bloqueia publicação?** Não.
- **Correção recomendada:** Distinguir falha transitória (não cachear) de classificação legítima `null`, e impor limite máximo (ex.: 1.000 entradas FIFO/LRU) em `_memoIA`.

### NOVO-04 [MÉDIO] — Dupla chamada potencial a `se.abrir()` em `executar()` quando `anterior === null`
- **Evidência:** `apps/IA Service/backend/services/jaade-whatsapp-se.js:460-465`.
- **Cenário de reprodução:** `executar()` roda sem reserva prévia (`anterior === null`); `se.abrir()` retorna `{ estado: 'recusada', protocolo: null }` na linha 461; como `reserva` é `undefined`, `if (reserva)` (linha 463) é falso e a linha 464 chama `se.abrir()` novamente.
- **Esperado vs. Encontrado:** Deveria encerrar na primeira recusa ou reavaliar com `a?.estado === 'recusada'`, em vez de tentar abrir duas vezes na mesma execução.
- **Bloqueia publicação?** Não (na prática o SoftExpert recusa ou reserva atomicamente, mas gera tentativa duplicada desnecessária).
- **Correção recomendada:** Verificar `a` antes da segunda chamada em `L463-464`.

### NOVO-05 [MÉDIO] — Validação de `obrigatorios` antes de `textoIso()` em `montarCampos()`
- **Evidência:** `apps/IA Service/backend/services/softexpert-abertura-service.js:80, 97`.
- **Cenário de reprodução:** Serviço ou título contendo apenas caracteres fora de ISO-8859-1 (ex.: emojis).
- **Esperado vs. Encontrado:** Passa em `obrigatorios` e `servicoValido`, mas `textoIso()` remove todos os caracteres na linha 97, enviando string vazia ao XML do SoftExpert.
- **Bloqueia publicação?** Não.
- **Correção recomendada:** Aplicar `classificacao.textoIso()` antes da validação de `obrigatorios` em `montarCampos()`.

### NOVO-06 [BAIXO] — `_classificarModuloPorIA` sem guarda anti-injection e regex ancorada
- **Evidência:** `apps/IA Service/backend/services/jaade-whatsapp-se.js:100-115`.
- **Esperado vs. Encontrado:** Enquanto `_classificarServicoPorIA` usa JSON serializado + instrução anti-injection + regex ancorada `^...$`, `_classificarModuloPorIA` usa interpolação `"""` e `bruto.match(/\{[\s\S]*\}/)`.
- **Bloqueia publicação?** Não.
- **Correção recomendada:** Alinhar `_classificarModuloPorIA` ao mesmo padrão defensivo de `_classificarServicoPorIA`.

---

## 6. Resultados das Suítes Executadas

Todas as execuções ocorreram localmente com SQLite `:memory:`, `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` e chamadas externas bloqueadas/mockadas:

| Execução | Suítes | Testes | Aprovados | Falhas | Duração | Código Saída |
|---|---|---|---|---|---|---|
| **Obrigatórias (9 suítes)** | `jaade-whatsapp-se`, `jaade-consultor-whatsapp`, `jaade-fase1-anexo`, `jaade-empresa-config`, `jaade-agendas`, `jaade-agendas-ui`, `jaade-auxiliares`, `softexpert-abertura`, `radar-email` | **193** | **193** | **0** | 16,03 s | `0` |
| **Complementares (9 suítes)** | `jade-pa`, `jade-pa-origem-canal`, `softexpert-contrato`, `jaade-piloto-integrado`, `jaade-fase0-etapas`, `jaade-fase2-maquina`, `jaade-fase3-dialogo`, `jaade-fase5-consulta`, `jaade-chaves-talk-ponta-a-ponta` | **210** | **210** | **0** | 35,46 s | `0` |
| **Testes Independentes + Playwright (scratch)** | `audit-independent.test.js` (ACH-02, ACH-03, ACH-05, ACH-12) + `audit-playwright.test.js` | **4** | **4** | **0** | 5,48 s | `0` |

**Limitações:** chamadas reais ao SoftExpert, IA Talk, provedores de IA (Gemini/Groq) e IMAP foram simuladas/mockadas, conforme restrição da auditoria.

---

## 7. Auditoria Visual e Funcional (Playwright)

Executada de forma independente em `apps/IA Service/frontend/base-historica.html` nas resoluções **1440×900** e **390×844**, nos temas **Claro** (`light`) e **Escuro** (`dark`):
- **Apresentação dos novos campos:** `Serviço padrão do Protheus` (`#jade-abertura-servico-protheus`) e `Serviço padrão do SoftExpert` (`#jade-abertura-servico-se`) renderizados logo abaixo dos respectivos módulos padrão, visíveis e alinhados em ambas as resoluções e temas.
- **Nomes longos, seleção, salvamento e reabertura:** seleção, envio no `PUT /jade-pa`, gravação no SQLite e recarregamento validados com sucesso.
- **Falha de catálogo (HTTP 503):** selects permanecem desabilitados (`disabled = true`) exibindo o item previamente salvo com sufixo `(salvo)`.
- **Responsividade e erros:** `scrollWidth <= clientWidth` confirmado em `1440×900` e `390×844` (claro e escuro), sem overflow horizontal e **0 erros JS** (`pageerror`).

---

## 8. Auditoria de Banco de Dados e Impacto em Produção

- **Migrações `v134` e `v135`:** idempotentes via `schema_migrations` + `adicionarColuna` (`PRAGMA table_info`). Apenas adicionam colunas `TEXT DEFAULT NULL` (`abertura_servico_padrao`, `abertura_servico_padrao_se`, `grupos_aviso_whatsapp`).
- **Query `INSERT INTO jade_pa_config` / `ON CONFLICT DO UPDATE`:** exatamente **35 colunas**, **35 placeholders `?`** e **35 argumentos** em ordem posicional idêntica; `DO UPDATE SET` atualiza as 33 colunas não-chave sem sobrescrever contadores ou travas de execução; campos `undefined` preservam `atual.*`; transação `BEGIN IMMEDIATE`.
- **Compatibilidade com rollback:** 100% compatível com retorno para versão anterior (colunas novas possuem `DEFAULT NULL` e não alteram colunas antigas).
- **Impacto nas bases em produção (3 empresas / fontes ativas):**
  - Fluxo de **Error.log por e-mail** continua rodando normalmente sem alteração.
  - Fontes com `abertura_whatsapp = 1` antes da `v134` ficarão em estado `legadoPendente`: a fila automática de WhatsApp não abrirá chamados (`intervalo()` retorna `null`) e a tela exibirá aviso até que o administrador escolha e salve os dois novos serviços padrão.

---

## 9. Desempenho, Escalabilidade (50–100 Empresas) e Preparação para SQL Server

- **Latência de IA:** até **3 chamadas sequenciais** por solicitação nova (módulo, serviço, título) com timeout de 8s/10s cada (até 30s acumulados no pior caso), processando até 5 solicitações sequenciais por ciclo. Para 50–100 empresas, recomenda-se futuramente paralelizar módulo + serviço + título com `Promise.all` (reduzindo a latência por solicitação em ~60%) e limitar o tamanho de `_memoIA`.
- **Tokens (Groq):** `MIN_TOKENS_RACIOCINIO = 300` eleva solicitações pequenas no Groq frente ao orçamento de `4300` TPM estimado; catálogos extensos devem ser monitorados.
- **Isolamento entre empresas e fontes:** garantido por `req.svcEmpresaId`, `empresa_id` + `fonte_id` nas chaves primárias e na composição da chave `memo` (`hash([e, f, ...])`).
- **Preparação para SQL Server (futuro):**
  - As queries de leitura do SoftExpert (`DYNSERVICOS`, `GNSLALEVEL`, `DYNITSM01`) já usam sintaxe T-SQL (`TOP 501`, parâmetros `@oid`, `@produto`).
  - Na migração futura do banco interno do IA Service (hoje SQLite) para SQL Server, será necessário adaptar `INSERT ... ON CONFLICT DO UPDATE` para `MERGE` (ou `UPDATE`/`INSERT` em transação), `PRAGMA table_info` para `INFORMATION_SCHEMA.COLUMNS`, e `TEXT` JSON para `NVARCHAR(MAX)`.

---

## 10. Plano Recomendado de Implantação e Retorno

1. **Pré-implantação:** concluir commit das alterações revisadas, gerar pacote único via `deploy\0-gerar-pacote.ps1` e validar backup do banco antes da extração.
2. **Implantação:** executar `deploy\3-atualizar.ps1` no servidor.
3. **Pós-implantação imediato (obrigatório antes de reativar fluxo WhatsApp):** acessar **Jaade › Configurações › Coleta e abertura automática de chamados** em cada empresa com WhatsApp ativo, selecionar **Serviço padrão do Protheus** e **Serviço padrão do SoftExpert** e salvar.
4. **Plano de retorno (rollback):** caso necessário reverter para o pacote anterior, o banco atualizado pelas migrações `v134`/`v135` permanece compatível com a versão anterior sem perda de dados.

---

## 11. Decisões Finais Obrigatórias

| Pergunta | Resposta Objetiva |
|---|---|
| Os 14 problemas anteriores foram efetivamente corrigidos? | **Sim, na essência todos os 14 foram corrigidos**, restando 3 classificados como *Parcialmente Corrigido* (ACH-08, ACH-09, ACH-14) e 5 com *Risco Residual* não bloqueador. |
| O Error.log por e-mail permanece funcionando integralmente? | **Sim.** Totalmente isolado dos novos campos de serviço padrão do WhatsApp. |
| O WhatsApp utiliza corretamente a classificação por IA? | **Sim.** Usa `_classificarServicoPorIA` com catálogo válido do produto (incluindo `FSW` no Protheus) e validação estrita da resposta. |
| Existe algum serviço hardcoded residual? | **Não no WhatsApp.** A constante `SERVICOS` permanece usada apenas no fluxo de `Error.log` por e-mail (`classificarProtheus`). |
| A prévia corresponde ao chamado efetivamente aberto? | **Sim.** Garantido por `assinatura = hash([e, f, chave, campos, r.versao])` e pela leitura de `reserva.dados_json`. |
| A migração é segura para bases existentes? | **Sim.** `v134` e `v135` são idempotentes, aditivas (`TEXT DEFAULT NULL`) e preservam integralmente os dados legados. |
| Existe risco de perda de configuração? | **Não no backend** (campos omitidos preservam `atual.*`). Na UI, há risco residual apenas em troca rápida `A → B → A` para grupos/setores/parâmetros paralelos (NOVO-02). |
| Existe risco de abertura duplicada? | **Baixo/controlado.** Protegido por chave única em `softexpert_aberturas` e trava `integracao='abrindo'`; permanece apenas o risco residual já documentado em `indeterminada` sem correlação no SoftExpert e a dupla chamada em `recusada` sem reserva (NOVO-04). |
| Existe risco de classificação em empresa ou fonte incorreta? | **Não no backend** (isolado por `empresa_id`, `fonte_id` e `memo`). Na UI, há risco de mistura visual em troca rápida `A → B → A` nos painéis auxiliares (NOVO-02). |
| Existe risco de paralisação silenciosa da fila? | **Sim, se não configurar após o deploy.** Bases legadas com `abertura_whatsapp = 1` terão `intervalo()` retornando `null` até que os dois serviços padrão sejam salvos na tela. |
| Os controles administrativos estão protegidos no servidor? | **Sim.** `PUT /jade-pa` bloqueia com HTTP `403` qualquer usuário não-admin que envie campos de abertura (inclusive `null` ou `false`). |
| Os testes são suficientes para recomendar publicação? | **Sim, para o fluxo principal** (407 testes aprovados no total), recomendando-se adicionar cobertura para falha de catálogo e troca `A → B → A` na UI. |
| Precisamos configurar os serviços antes ou depois da atualização? | **Imediatamente depois da atualização** (as colunas nascem com a `v134` na subida da nova versão, e a tela passa a exibir os dois campos para seleção). |
| Podemos publicar essa alteração com segurança? | **Sim (APROVADO COM RESSALVAS)**, desde que o administrador configure os dois serviços padrão logo após a publicação. |
