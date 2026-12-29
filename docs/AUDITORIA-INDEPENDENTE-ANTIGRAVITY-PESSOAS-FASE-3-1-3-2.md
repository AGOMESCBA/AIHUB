# Auditoria Independente — IAHub Pessoas e Acessos (Fases 3.1 e 3.2)

**Auditor:** Antigravity (Arquiteto de Software Sênior / Auditor Técnico Independente)  
**Data:** 28/12/2026  
**Repositório:** `c:\Apps\iahub`  
**HEAD avaliado:** `fd0d3ae9c3151d2d3c16f5f892b5ba340f533d16` (incluindo arquivos modificados e novos não versionados no working tree)  
**Isolamento utilizado:** `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`, loopback exclusivo e bancos/cópias descartáveis.

---

## 1. Resumo Executivo

As Fases **3.1 (Prévia de alterações)** e **3.2 (Simulador de gravação, recuperação e reversão)** funcionam adequadamente como **laboratório local de demonstração e validação de contrato em memória**, preservando integralmente os cadastros oficiais (`gravacoesOficiais: 0`), mantendo todas as 7 chaves em `Antigo` e isolando empresas e operadores.

Contudo, **a arquitetura atual da Fase 3.1/3.2 NÃO oferece uma base confiável para iniciar gravações operacionais nem está pronta para a Fase 3.3 sem ajustes prévios**, pelos seguintes motivos principais:
1. **Falsa sensação de segurança no simulador (`F3-001`):** `simulador.js` usa SQLite `:memory:` com `db.serialize()`, mantendo `pedidos = new Map()` intacto no processo Node.js e sem simular falhas entre múltiplos arquivos/bancos (`usuarios.json` não possui transação ACID, `ia-service.db` + `iahub-platform.db` são dois bancos distintos).
2. **Idempotência volátil e lock ausente na Fase 3 (`F3-002`, `F3-003`):** `pedidos` fica em RAM (limite global de 500 com evicção cruzada entre empresas e perda em reinício) e `central.js:130-134` executa `ensaiar()` **fora** do lock `emUso`.
3. **Bloqueio desproporcional de homônimos (`F3-004`):** `fase3.js:43` bloqueia a alteração exclusiva de `Nome` apenas por existir outro registro com o mesmo nome na empresa (`n:`), mesmo quando a conta já tem ID estável (`usuarios.id`), o que bloqueou a única conta exclusiva da base local.
4. **Rota oficial `PUT /api/usuarios/:id` destrutiva para patch parcial (`F3-005`):** `apps/IAHUB/backend/usuarios/routes.js:65-106` apaga `celular`, `email`, `erp_*`, rebaixa `admin` e zera `empresas` se omitidos, além de não registrar auditoria. A Fase 3.3 exige extração de serviço de domínio específico.

**Veredito Final:** **APROVADO COM RESSALVAS** para manter a homologação local isolada das Fases 3.1 e 3.2; **REPROVADO / BLOQUEADO** para iniciar gravações em bases oficiais, publicar ou migrar para SQL Server.

---

## 2. Matriz Consolidada dos Achados (`F3-001` a `F3-010`)

| ID | Gravidade | Arquivo e Linha | Descrição | Evidência / Reprodução | Resultado Esperado vs. Encontrado | Impacto | Correção Recomendada & Teste | Bloqueia |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **F3-001** | **Alta** | `apps/IAHUB/backend/pessoas/simulador.js:7, 12-17, 26-31` | **Falsa sensação de segurança no simulador:** `reiniciar()` usa `db.serialize()` em `:memory:` sem reiniciar o processo Node.js (mantendo `pedidos` em RAM) e sem modelar arquivo JSON (`usuarios.json` sem ACID) ou múltiplos bancos. | Leitura de `simulador.js` e `fontes.js:10-14`. | **Esperado:** representar riscos reais de crash/reinício e gravação em JSON/multi-DB. **Encontrado:** valida apenas transação síncrona em 1 SQLite `:memory:`. | Pode induzir confiança excessiva antes de gravar em `usuarios.json` e múltiplos SQLites. | Criar testes de crash/reinício real de processo e persistência em arquivo descartável na Fase 3.3. **Teste:** reiniciar processo entre prévia e confirmação/retentativa. | **Gravação operacional** |
| **F3-002** | **Alta** | `apps/IAHUB/backend/pessoas/fase3.js:49, 64-67, 71-78` | **Prévias e idempotência voláteis em RAM com evicção cruzada:** `pedidos = new Map()` perde estado em reinício/multi-instância e `pedidos.size >= 500` remove a prévia mais antiga globalmente. | Teste próprio com 502 prévias confirmou descarte FIFO da 1ª (`Prévia indisponível`). | **Esperado:** idempotência persistida e isolamento de cota por empresa/operador. **Encontrado:** evicção global entre empresas e perda total ao reiniciar. | Quebra retentativas pós-timeout/restart e permite que uma empresa invalide prévias de outra. | Persistir prévias/operações no banco (`empresa`, `operador`, `operacao`, `resumo`, `resultado`, `expira_em`) antes da 3.3. **Teste:** reiniciar serviço e repetir `operacao` idempotente. | **Fase 3.3 / Gravação operacional** |
| **F3-003** | **Alta** | `apps/IAHUB/backend/pessoas/central.js:130-134`, `fase3.js:74` | **Ausência de lock `emUso` e estado "em andamento" em `ensaiar()`:** `Prévia de alteração` e `Simular alteração` rodam fora de `emUso.add(empresa)`. | Leitura de `central.js:130-134` vs `176-177`. | **Esperado:** exclusão mútua e trava de processamento durante confirmação. **Encontrado:** hoje só não duplica porque `simular()` é síncrono. | Em operações assíncronas (Fase 3.3+ / SQL Server), requisições paralelas passam por `if (pedido.resultado)` e executam em dobro. | Mover `Simular alteração` / gravação operacional para dentro de trava transacional/estado `processando`. **Teste:** disparar 2 `POST` simultâneos com mesma `operacao`. | **Fase 3.3 / Gravação operacional** |
| **F3-004** | **Média** | `apps/IAHUB/backend/pessoas/fase3.js:43`, `fase2.js:297-298` | **Bloqueio de homônimos por sinal fraco (`n:`):** `fase3.js:43` bloqueia alteração de nome quando há qualquer homônimo não separado na empresa (`n:nome`), bloqueando inclusive a única conta exclusiva da base local. | Teste próprio: `Conta Homonimo` bloqueada em `6_Homonimo`, liberada apenas após `Manter separados` (`7_HomonimoPosSeparacao`). | **Esperado:** conta com `id` estável e exclusiva sem conflito de telefone/e-mail não deveria ser bloqueada apenas por homônimo ao corrigir o próprio nome. **Encontrado:** exige triagem manual de homônimos antes. | Explosão de falsos positivos em empresas grandes e paradoxo de impedir renomear um homônimo. | Diferenciar peso do indício: manter bloqueio automático para colisão de `telefone`/`e-mail` ou revisão pendente, e apenas alertar (ou permitir com confirmação) quando a colisão for exclusivamente de `nome` com `id` único. **Teste:** alterar nome de conta exclusiva com homônimo sem telefone coincidente. | **Não (recomendado antes da 3.3)** |
| **F3-005** | **Alta** | `apps/IAHUB/backend/usuarios/routes.js:65-106` | **Rota oficial `PUT /api/usuarios/:id` incompatível com atualização parcial:** exige `usuario` obrigatório e preenche campos omitidos (`celular`, `email`, `erp_*`) com `''`, rebaixa `admin` e zera `empresas`, sem auditoria. | Inspeção de `usuarios/routes.js:68-90, 100`. | **Esperado:** atualização cirúrgica apenas de `nome` preservando todos os demais campos e auditando. **Encontrado:** sobrescrita destrutiva em patch parcial. | Perda de dados cadastrais e permissões se reutilizada diretamente na Fase 3.3. | Extrair serviço compartilhado de domínio em `usuarios/` para alteração parcial explícita com auditoria e controle de versão. **Teste:** alterar apenas `nome` e validar preservação de senha, login, perfil, empresas, sistemas, ERP e auditoria. | **Fase 3.3** |
| **F3-006** | **Média** | `apps/IAHUB/backend/pessoas/simulador.js:28`, `rotas.js:68` | **`AssertionError` vira HTTP `503` em escrita concorrente pré-aplicação:** `assert.equal(salvar(proposto, original.versao), 1)` lança `AssertionError` se a origem mudar antes de `aplicar`. | Inspeção de `simulador.js:28` e `rotas.js:68`. | **Esperado:** retorno controlado `409` informando conflito de versão. **Encontrado:** exceção não tipada retorna `503` genérico. | Mensagem enganosa ao operador em cenário de concorrência real pré-commit. | Tratar `changes === 0` retornando objeto de conflito controlado (`409`). **Teste:** simular alteração concorrente antes de `aplicar(false)`. | **Não** |
| **F3-007** | **Média** | `apps/IAHUB/backend/pessoas/destino.js:14-66, 120-133`, `fase2.js:134, 159` | **Acoplamento a SQLite síncrono e TOCTOU em `gravarLote`:** `better-sqlite3`, `ON CONFLICT`, `ROWID`, `LIMIT 1`, cache desabilitado >10k eventos (`destino.js:49`) e `gravarLote` sem revalidar `versao` dentro da transação. | Inspeção arquitetural e benchmarks. | **Esperado:** repositório assíncrono portável e OCC dentro da transação. **Encontrado:** SQLite síncrono misturado ao domínio. | Retrabalho alto na migração para SQL Server e risco em chamadas assíncronas. | Criar camada de repositório `async` e validar `versao` no `UPDATE` antes do SQL Server. | **SQL Server** |
| **F3-008** | **Média** | `apps/IAHUB/frontend/pessoas/fase2.js:61-120` | **UX e hierarquia visual do simulador:** dois botões `btn-primary` simultâneos (`Simular na cópia` e `Salvar ficha`), jargão técnico (`Conta do ensaio`, `Imagem do ensaio`, `Transação desfeita`) e campo de nome oculto na aba `IAHub` para conta real (exige ir à aba `Identificação`). | Auditoria visual Playwright (`primarios: ["Simular na cópia", "Salvar ficha"]`). | **Esperado:** hierarquia clara e linguagem administrativa acessível. **Encontrado:** competição visual e termos de engenharia de banco de dados. | Usuário comum pode confundir `Salvar ficha` com `Simular na cópia` ou não entender mensagens de erro/concorrência. | Diferenciar estilo de `Simular na cópia`, simplificar rótulos/etapas para linguagem de negócio e exibir o nome proposto na própria aba. **Teste:** revisão visual e teste de acessibilidade. | **Não** |
| **F3-009** | **Baixa** | `apps/IAHUB/frontend/pessoas/fase2.js:63, 99`, `tela.css:15, 93` | **Feedback visual de erro discreto e `aria-label` estático:** `aviso` do simulador usa `<p class="pa-dica">` (`role="status"`) para erros e sucessos sem cor semântica; `campo()` não atualiza `aria-label` quando campos viram obrigatórios (`*`). | Inspeção de `fase2.js:34, 63, 185` e `tela.css:15`. | **Esperado:** `role="alert"` e estilo distinto de erro/sucesso; `aria-label` sincronizado. **Encontrado:** texto cinza discreto para bloqueios e erros. | Dificulta percepção imediata de bloqueios e leitura por tecnologias assistivas. | Aplicar classes `.pa-imp-aviso-ok`/`.pa-imp-aviso-erro` e `role="alert"` em falhas. | **Não** |
| **F3-010** | **Baixa** | `apps/IAHUB/frontend/pessoas/tela.js:18-30`, `fase2.js:132-135` | **Saída sem confirmação de alterações não salvas:** `'← Voltar'` e botões de recuperação de revisão descartam edições digitadas na ficha sem aviso. | Inspeção de `tela.js:18-30` e `fase2.js:132-135`. | **Esperado:** confirmar descarte se `dirty`. **Encontrado:** descarte silencioso. | Perda acidental de dados digitados pelo operador. | Adicionar sinalizador `dirty` simples ao voltar/reconstruir ficha. | **Não** |

---

## 3. Resultados dos Testes, Simulações e Benchmarks

### 3.1. Suítes Executadas (com `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `bloqueio-rede.js`)
- **`apps/IAHUB/tests/pessoas/*.test.js` (sem `shell.test.js`):** **47/47 aprovados** (62,1 s), 0 falhas, 0 ignorados.
- **`apps/IAHUB/tests/pessoas/shell.test.js` (diretório temporário `%TEMP%`):** **1/1 aprovado** (18,9 s), Desktop OK e Celular OK.
- **`simular-base-local.js --simular` (cópia descartável):** **OK** — reproduzidos exatamente os indicadores: `empresas: 5`, `origens: 108`, `previasNome: 10`, `ensaiosNome: 0` (todas bloqueadas na base local porque a única conta exclusiva possui homônimo em IA Command), `numerosCommand: 46`, `perfisCommand: 5`, `importadasAntes: 15`, `contasTalk: 8`, `chavesTestadas: 31`, `retornos: 5`, `unificacoes: 2`, `fichas: 5`.
- **Limitações dos testes existentes:** `fase3.test.js` e `fase3-tela.test.js` validam apenas a lógica sobre `cenario.js` e `:memory:`, sem testar reinício real de processo Node.js, evicção de 500 prévias, nem contraste/hierarquia visual do simulador no tema escuro em `390×844`.

### 3.2. Testes Independentes Construídos e Executados (Fase 3.1 e 3.2)
Executados com sucesso sobre `central.js` + `fase3.js` + `simulador.js` em banco descartável:
- `1_Exclusiva`: **`pronta`**
- `2_Global`: **`bloqueada`** (`Conta global, compartilhada ou sem exclusividade comprovada`)
- `3_AdminExclusivo`: **`pronta`** *(nota: `fontes.js:43` bloqueia `role === 'admin'`, então um `admin` só entrou em `exclusivas` no mock explícito; na origem real `hub()`, `admin` nunca entra em `exclusivas`)*
- `4_Inativa`: **`bloqueada`**
- `5_NomeIgual`: **`igual`**
- `6_Homonimo`: **`bloqueada`** (`Resolva as pendências de importação ou de titularidade em Conferência`)
- `7_HomonimoPosSeparacao`: **`pronta`** (após `Manter separados`, a prévia é liberada)
- `8_Limite500_FIFO_Eviction`: **OK** (ao gerar 502 prévias, a 1ª foi descartada com `Prévia indisponível` e a 502ª executou)
- `9_ReusoOutroCenarioBloqueado`: **OK** (tentar reusar `operacao` em cenário distinto bloqueou com `outro cenário`)

### 3.3. Benchmarks Sintéticos Independentes
Medições reais obtidas no ambiente local:
- **Pessoas distintas (`Prévia` + `Simular normal`):**
  - `1.000` pessoas: `previaMs: 93 ms`, `simMs: 48 ms`, `Heap: 27 MB`
  - `5.000` pessoas: `previaMs: 382 ms`, `simMs: 340 ms`, `Heap: 93 MB`
  - `10.000` pessoas: `previaMs: 698 ms`, `simMs: 699 ms`, `Heap: 222 MB`
  - `20.000` pessoas: `previaMs: 1.702 ms`, `simMs: 1.721 ms`, `Heap: 181 MB`
- **Homônimos (`Prévia` bloqueada):** `100` (`13 ms`, `203 MB`), `1.000` (`65 ms`, `215 MB`).
- **Prévias armazenadas em `pedidos`:** `100` (`145 ms`, `222 MB`), `500` (`630 ms`, `221 MB`), `1.000` (`1.395 ms`, `246 MB` — com evicção FIFO acima de 500).
- **Operadores sequenciais (`1`, `5`, `10`, `20`):** `6 ms`, `33 ms`, `78 ms`, `114 ms`.

### 3.4. Auditoria Visual Playwright (`1440×900` e `390×844`, Claro e Escuro)
- **0 erros JS** e **0 overflow horizontal** (`overflowX: 0`) em todas as combinações.
- Confirmada a presença simultânea de **dois botões primários** (`"Simular na cópia"` e `"Salvar ficha"`) na aba `IAHub`, além do recuo mínimo do `<ol>` (`olLeft: 27 px`).

---

## 4. Evidências de Preservação dos Dados e Controles de Segurança

- **Cadastros oficiais intactos:** `usuarios.json`, `permissoes.json`, `user_systems.json`, `ia-service.db`, `ia-talk.db`, `ia-command.db` e `iahub-platform.db` foram abertos estritamente em `readonly: true` / `query_only=ON`. Todas as 7 chaves permanecem em `Antigo`.
- **Controles validados:** `rotas.js` garante loopback, `Host` local, rejeição de proxy headers, `Origin`, `X-IAHub-Pessoas: 1`, `requireAuth`, `requireAdmin`, `trocar_senha === false`, `validarAdmin` por empresa/sistema, e `central.js` garante isolamento estrito por `empresa` da sessão.

---

## 5. Preparação para Fase 3.3 (IAHub) e Demais Sistemas

### 5.1. Recomendação para Fase 3.3 (IAHub)
- **Não reutilizar `PUT /api/usuarios/:id`** (`apps/IAHUB/backend/usuarios/routes.js:65-106`): ele exige `usuario`, apaga campos omitidos (`celular`, `email`, `erp_*`), rebaixa `admin` e zera `empresas`.
- **Alternativa recomendada (Alternativa 4 — Serviço compartilhado de domínio):** extrair um método cirúrgico em `apps/IAHUB/backend/usuarios/` (com whitelist exclusiva de `nome`, verificação de versão/hash contra concorrência, preservação integral de `usuario`, `senha_hash`, `role`, `empresas`, `ativo`, `trocar_senha`, `celular`, `email`, `erp_*`, `permissoes` e `user_systems`, escrita atômica de `usuarios.json` e registro em `registrarAuditoria`), exposto tanto internamente quanto por endpoint dedicado.

### 5.2. Pontos Críticos para 3.4 (IA Service), 3.5 (IA Talk) e 3.6 (IA Command)
- **IA Service:** escrita distribuída entre `iahub-platform.db`, `ia-service.db` (`consultores.id`) e grupos sem transação única entre bancos; vínculo 1:1 de `usuarioIdIahub` por empresa.
- **IA Talk:** `PUT /usuarios/:id` já é parcial/transacional; preservar `usuarios.id` e `membros.id`, respeitar bloqueio de inativação com atendimentos em andamento e manter `Setores e respostas` fora.
- **IA Command:** preservar `whatsapp_allowed_numbers.id` (`numero_id`), `wa_lid` (nunca vazio/nulo autorizando), espelhamento das 5 colunas legadas para agendamentos, separação `Gestor` vs restrito e validação explícita de `TRADICIONAL` vs `LOBO_GUARA` nas 3 empresas em produção.

---

## 6. Veredito Executivo Obrigatório

| Pergunta | Resposta | Justificativa com Evidência |
| --- | --- | --- |
| **A Fase 3.1 está corretamente implementada?** | **Parcial** | A lógica de comparação e bloqueio funciona (`fase3.js:22-45`), mas o bloqueio genérico por homônimo (`fase3.js:43`) é excessivo e inviabilizou todas as contas da base local (`F3-004`). |
| **A Fase 3.2 está corretamente implementada?** | **Parcial** | Os 4 cenários rodam bem em `:memory:` (`simulador.js`), mas não simulam reinício real do processo, durabilidade em disco, `usuarios.json` ou múltiplos bancos (`F3-001`, `F3-002`, `F3-003`). |
| **As sete chaves continuam seguras em Antigo?** | **Sim** | Confirmado em `fase2.js`, `rotas.js` e leitura de base local (`0` chaves em `Novo`). |
| **Os cadastros oficiais permanecem preservados?** | **Sim** | Todos os adaptadores operam em `readonly` e `simular()` retorna `gravacoesOficiais: 0`. |
| **O isolamento entre empresas está adequado?** | **Sim** | `rotas.js`, `central.js` e `exclusivas` (`fontes.js:43`) impedem alteração de contas globais/compartilhadas e isolam contexto por `req.session.empresa_id`. |
| **O simulador representa adequadamente uma gravação real?** | **Não** | Banco único SQLite `:memory:` não representa escrita sem ACID em `usuarios.json` nem falhas parciais entre múltiplos SQLites (`F3-001`). |
| **A recuperação após falhas está suficientemente demonstrada?** | **Não** | `reiniciar()` usa `db.serialize()` em RAM e mantém `pedidos = new Map()` vivo; um reinício real do servidor perderia todas as prévias e estados de idempotência (`F3-001`, `F3-002`). |
| **O bloqueio de homônimos está adequado?** | **Não** | Equipara nome coincidente (`n:`) a conflito de identidade, bloqueando alteração do próprio nome de contas com `id` único (`F3-004`). |
| **A arquitetura atual deve ser mantida?** | **Parcial** | Manter separação por chaves, `referencia` e `exclusivas`; refatorar persistência de prévias/idempotência, lock `emUso` em `ensaiar` e extrair serviço de domínio + camada de repositório assíncrona. |
| **Existem bloqueadores para a Fase 3.3?** | **Sim** | `F3-002` (prévias em RAM), `F3-003` (lock em `ensaiar`) e `F3-005` (`PUT /api/usuarios/:id` destrutivo). |
| **Podemos desenvolver a Fase 3.3 em ambiente descartável?** | **Sim** | Desde que se resolvam `F3-002`, `F3-003` e `F3-005` (extraindo o serviço parcial dedicado em `usuarios/`). |
| **Podemos iniciar gravações em bases oficiais?** | **Não** | Bloqueado por `F3-001`, `F3-002`, `F3-003`, `F3-005` e ausência de trilha de auditoria operacional persistente. |
| **Podemos publicar em produção?** | **Não** | Funcionalidade exclusiva de laboratório local (`pessoas-homologacao.local`) e há arquivos novos *untracked* fora do `HEAD`. |
| **Estamos preparados para SQL Server?** | **Não** | Bloqueado por `F3-007` (`better-sqlite3` síncrono, DDL/DML SQLite, ausência de repositório `async` e replay de eventos >10k sem cache). |

---

## 7. Plano Recomendado para a Fase 3.3

1. **Correções imediatas / antes da Fase 3.3:**
   - Persistir `pedidos` (prévias e resultados idempotentes) em tabela isolada com chave `(empresa, operacao)` (`F3-002`) e mover `Simular alteração` / gravação para dentro de lock transacional (`F3-003`).
   - Extrair serviço de domínio parcial em `apps/IAHUB/backend/usuarios/` exclusivamente para atualização de `nome` com preservação integral dos demais campos, controle de versão e `registrarAuditoria` (`F3-005`).
   - Ajustar `fase3.js:43` para não bloquear alteração de nome apenas por homônimo sem colisão de contato (`F3-004`), e tratar `changes === 0` no simulador como `409` (`F3-006`).
2. **Melhorias de UX (`F3-008`, `F3-009`, `F3-010`):** diferenciar botão primário da simulação, simplificar textos para linguagem administrativa e adicionar confirmação ao sair com dados não salvos.
3. **Antes da gravação operacional definitiva e SQL Server:** implementar camada de repositório `async` (`F3-007`) e validar em cópias descartáveis com reinício real de processo.
