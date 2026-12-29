# Auditoria Técnica Independente — IAHub Pessoas e Acessos (Fases 3.1, 3.2 e 3.3)

**Auditor:** Antigravity (Arquiteto de Software Sênior)  
**Data:** 28/12/2026  
**Projeto:** `C:\Apps\iahub`  
**HEAD avaliado:** `fd0d3ae9c3151d2d3c16f5f892b5ba340f533d16` (incluindo arquivos modificados e novos não versionados no working tree)

---

## 1. Resumo Executivo

As Fases **3.1 (Prévia)**, **3.2 (Simulador e Idempotência)** e **3.3 (Piloto em Arquivo Descartável e Serviço de Domínio)** evoluíram de forma consistente em laboratório isolado: os cadastros oficiais permanecem intactos, todas as 7 chaves Antigo/Novo continuam em `Antigo`, o bloqueio de homônimos foi calibrado para não travar contas exclusivas sem colisão de contato (`F3-004`), e os testes automatizados atingiram **57/57** na suíte principal + **1/1** no `shell.test.js` isolado.

Contudo, **a Fase 3.3 ainda NÃO está pronta para encerramento definitivo nem para iniciar gravações na base de testes oficial**, devido a bloqueadores concretos antes da Fase 3.4:
1. **Concorrência no escritor antigo (`N33-02`):** `apps/IAHUB/backend/crud/index.js` lê e grava `usuarios.json` com `fs.writeFileSync` direto, sem lock compartilhado, sem escrita atômica (`tmp + fsync + rename`) e sem OCC (`versao`), além de engolir erros de JSON truncado retornando `[]`.
2. **Segunda conexão SQLite sem timeout/WAL (`N33-01`):** `destino.js:134` abre `new sqlite(arquivo)` para `HUB_SimulacaoNome` sem `{ timeout: 2000 }` e sem `WAL`, podendo gerar `SQLITE_BUSY` imediato em concorrência com `confirmar`/`gravarLote`.
3. **Recuperação automática ausente no fluxo real (`N33-03`):** `piloto-arquivo.js` retoma processos apenas quando o supervisor guarda o `token` da pasta temporária; via API (`fase3.js:70-72`), `ensaiar()` apaga tudo no `finally` e não persiste `token` para retomada após queda real do servidor.

**Veredito para iniciar desenvolvimento da Fase 3.4 em ambiente descartável:** **APROVADO COM RESSALVAS** (condicionado à resolução prévia de `N33-01` e `N33-02` como primeiras tarefas obrigatórias antes de qualquer escrita em `usuarios.json`).  
**Veredito para gravação operacional em base de testes, produção, publicação ou SQL Server:** **REPROVADO**.

---

## 2. Identificação da Versão e da Árvore Auditada

- **HEAD:** `fd0d3ae9c3151d2d3c16f5f892b5ba340f533d16`
- **Working tree:** contém alterações não commitadas em `apps/IAHUB/backend/pessoas/{central,destino,fase2,fase3,fontes,previa,rotas}.js`, novos arquivos `piloto-arquivo.js`, `registro-simulacoes.js`, `simulador.js`, `apps/IAHUB/backend/usuarios/alterar-nome.js`, frontends `pessoas/*` e suítes `fase3*.test.js`, `fase33.test.js`, `medir-separados.js`, além de trabalhos paralelos em `IA Service` (`jaade-*`).

---

## 3. Arquivos e Dependências Analisados

- **Backend Pessoas:** `apps/IAHUB/backend/pessoas/{central,destino,fase2,fase3,fontes,previa,registro-simulacoes,simulador,piloto-arquivo,rotas}.js`.
- **Backend Usuários & Auth:** `apps/IAHUB/backend/usuarios/{alterar-nome,routes,database}.js`, `apps/IAHUB/backend/crud/index.js`, `apps/IAHUB/backend/auth.js`, `apps/IAHUB/backend/permissoes/{routes,database}.js`, `index.js`.
- **Frontend:** `apps/IAHUB/frontend/pessoas/{index.html,inicio.js,tela.js,fase2.js,tela.css}`.
- **Testes & Scripts:** `apps/IAHUB/tests/pessoas/{*.test.js,simular-base-local.js,medir-listagem.js,medir-separados.js}`.

---

## 4. Metodologia e Isolamento dos Testes

- Variáveis ativas em todos os comandos: `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`.
- `shell.test.js` executado em diretório temporário exclusivo em `%TEMP%`.
- Bancos originais (`pessoas-homologacao.db`, `ia-command.db`, `ia-service.db`, `ia-talk.db`, `iahub-platform.db`, `usuarios.json`) preservados intactos em modo somente leitura.
- Testes independentes e Playwright executados exclusivamente contra servidores locais `127.0.0.1` e diretórios descartáveis.

---

## 5. Matriz Individual dos Dez Apontamentos Anteriores (`F3-001` a `F3-010`)

| ID | Classificação | Evidência Técnica e Risco Residual |
| --- | --- | --- |
| **F3-001** | **PARCIALMENTE CORRIGIDO** | Criados `piloto-arquivo.js` e `fase33.test.js` com processos Node.js reais e `diario.db` em disco. Porém, via API (`fase3.js:70-72`), `simularArquivo()` roda `ensaiar()` efêmero que apaga a pasta no `finally` sem persistir `token` para retomada pós-queda do servidor (`N33-03`). |
| **F3-002** | **CORRIGIDO COM RISCO RESIDUAL** | `registro-simulacoes.js` persiste `HUB_SimulacaoNome` em `pessoas-homologacao.db` (`destino.js:134`) com cota por `(empresa, hash([empresa, autor]))`, TTL 10 min e zero dados pessoais. **Risco residual:** `destino.js:134` abre 2ª conexão sem `{ timeout }` e sem WAL (`N33-01`); limpeza só roda em `iniciar()`. |
| **F3-003** | **CORRIGIDO COM RISCO RESIDUAL** | `central.js:146-153` protege `'Prévia de alteração'` e `'Simular alteração'` com `emUso.add/delete` em `try/finally`. **Risco residual:** trava apenas em memória de processo único (insuficiente para múltiplas instâncias ou I/O `async`). |
| **F3-004** | **CORRIGIDO E VALIDADO** | `fase3.js:44-46` + `contatoEmConflito` (`fase2.js:311-321`) permitem homônimo exclusivo com aviso quando não há colisão de `telefone`/`e-mail` (inclusive em espelhos pré-edição), e bloqueiam contatos compartilhados, globais, multiempresa, inativas e sem vínculo comprovado. |
| **F3-005** | **CORRIGIDO COM RISCO RESIDUAL** | `usuarios/alterar-nome.js` altera exclusivamente `nome` preservando todos os campos existentes, desconhecidos e objetos aninhados. **Risco residual:** não atualiza `atualizado_em`, valida `.length > 120` antes do `.trim()`, e `crud/index.js` ainda grava `usuarios.json` sem lock (`N33-02`). |
| **F3-006** | **CORRIGIDO E VALIDADO** | Conflitos esperados retornam `409` (ou `429` em cota) via `rotas.js:70`; `503` fica restrito a falhas inesperadas sem `.status`. |
| **F3-007** | **PARCIALMENTE CORRIGIDO** | Persistem `better-sqlite3` síncrono, `ON CONFLICT`, `ROWID`, `LIMIT 1`, segunda conexão sem timeout (`destino.js:134`), statements não cacheados (`destino.js:35`), `reverter()` sem `atomico()` (`destino.js:126-132`), ausência de índice `HUB_Evento(empresa, seq)` e replay completo acima de 10k eventos. |
| **F3-008** | **CORRIGIDO E VALIDADO** | Apenas `Salvar ficha` usa `btn-primary`; `Gerar prévia` e `Simular na cópia` usam botões secundários (`fase3-tela.test.js:56-57` e Playwright `primarios: 1`). |
| **F3-009** | **CORRIGIDO COM RISCO RESIDUAL** | Mensagens em pt-BR, `role="alert"` em erros, classes `.pa-imp-aviso-ok`/`.pa-imp-aviso-erro`, sem stack trace. **Risco residual:** `estado === 'igual'` exibe borda verde `'ok'` e `inicio.js:32` faz `resp.json()` sem `try/catch` em respostas não-JSON (ex.: 502 HTML). |
| **F3-010** | **PARCIALMENTE CORRIGIDO** | Protegido via `podeSair` em `← Voltar`, troca de abas internas, edição de nome em Identificação/IAHub e simulação. **Desprotegido:** F5, fechar aba, trocar empresa/sistema no shell pai e atalhos externos (ausência de `beforeunload`). |

---

## 6. Auditoria Detalhada da Fase 3.3 (`piloto-arquivo.js` e `alterar-nome.js`)

- **5.1 Fidelidade ao `usuarios.json`:** `usuarios.json` real possui `id` (`number`), `empresas` (`'all'` ou `number[]`), `senha_hash`, `role`, `ativo`, `criado_em`, `atualizado_em` opcional, `trocar_senha` opcional e `erp_*` opcionais. `simularArquivo()` (`piloto-arquivo.js:106-110`) usa `senha: 'fictícia'` e `id`/`empresas` como strings, mas `preparar()` normaliza com `String(...)` e tolera bem (validado em teste próprio com **500 contas** contendo schema real + campos aninhados + Unicode `🚀`).
- **5.2 Integridade dos dados:** `alterar-nome.js:9` (`{...conta, nome: alteracao.nome.trim()}`) preserva integralmente todos os outros campos, objetos aninhados e contas de outras empresas (`preparar` e `executar` validam hash SHA-256 integral do arquivo `antes` e `depois`).
- **5.3 Diário de operações (`diario.db`):** Máquina de estados `preparada -> aplicando -> aplicada -> desfazendo -> revertida` bloqueia reaplicação após reversão (`409`), garante idempotência na repetição e detecta edição de terceiros por hash integral. Porém, ausência/corrupção de `diario.db` ou `usuarios.json` lança `SQLITE_CANTOPEN`/`ENOENT`/`SyntaxError` sem `{ status: 409 }` (`N33-06`).
- **5.4 Interrupção real de processos (12 pontos):** Interrupções antes e depois de `renameSync` (`marco('antes')` e `marco('depois')`) recuperam corretamente na retomada sem duplicar ou perder dados (validado em `fase33.test.js` e em teste próprio com 500 contas). **Riscos reais no Windows/NTFS:** (a) queda entre `mkdtempSync` e `descartar` deixa pasta órfã com `usuarios.json` completo em `os.tmpdir()`; (b) `renameSync` no Windows pode falhar com `EPERM`/`EBUSY` se leitor/antivírus mantiver handle aberto; (c) há janela TOCTOU entre checagem de hash (`piloto-arquivo.js:84`) e `renameSync` (`:85`).

---

## 7. Novos Problemas Encontrados (`N33-01` a `N33-07`)

| ID | Gravidade | Arquivo e Linha | Evidência Técnica e Reprodução | Resultado Esperado vs. Encontrado | Impacto Real | Correção Recomendada & Teste | Bloqueia 3.4 / Gravação / Publicação |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **N33-01** | **ALTA** | `apps/IAHUB/backend/pessoas/destino.js:134` | `registroSimulacoes(new sqlite(arquivo))` abre 2ª conexão no mesmo `pessoas-homologacao.db` sem `{ timeout: 2000 }` e sem WAL. | **Esperado:** timeout/WAL compartilhado evitando `SQLITE_BUSY`. **Encontrado:** timeout 0 ms em journal `DELETE`. | Erro `SQLITE_BUSY` imediato sob concorrência entre `confirmar`/`gravarLote` e `HUB_SimulacaoNome`. | Reutilizar conexão `db` ou passar `{ timeout: 2000 }` + `PRAGMA journal_mode = WAL`. **Teste:** concorrência simultânea entre `Confirmar` e `Prévia`. | **3.4: Sim** \| **Gravação: Sim** \| **Publicação: Sim** |
| **N33-02** | **ALTA** | `apps/IAHUB/backend/crud/index.js:14, 17-19, 57-66` | `_salvar` grava `usuarios.json` com `fs.writeFileSync` direto sem lock, sem escrita atômica (`tmp + rename`) e sem OCC; `_ler` engole erro retornando `[]`. | **Esperado:** escrita atômica com lock compartilhado e versão OCC para todos os escritores. **Encontrado:** gravação direta desprotegida. | *Lost update* e risco de leitura truncada/corrupção se cadastro antigo e Fase 3.4 gravarem no mesmo `usuarios.json`. | Unificar escrita de `usuarios.json` em camada única com lock, `tmp + fsync + renameSync` e OCC. **Teste:** gravação concorrente `crud.atualizar` vs `alterarNome`. | **3.4: Sim** \| **Gravação: Sim** \| **Publicação: Sim** |
| **N33-03** | **ALTA** | `apps/IAHUB/backend/pessoas/fase3.js:70-72`, `piloto-arquivo.js:95-105` | No fluxo da API (`cenario === 'arquivo'`), `ensaiar()` cria pasta temporária nova e apaga no `finally`, sem persistir `token` em `HUB_SimulacaoNome` para retomada após queda real do servidor. | **Esperado:** recuperação independente da memória do processo supervisor. **Encontrado:** retomada só funciona se supervisor guardar `token` em RAM. | Após queda real do processo, o servidor não localiza operações interrompidas em andamento. | Persistir `token`/estado da operação na tabela de operações/diário durável. **Teste:** matar processo servidor no meio e retomar via novo processo sem `token` em RAM. | **3.4: Não (tratar na 3.4)** \| **Gravação: Sim** \| **Publicação: Sim** |
| **N33-04** | **MÉDIA** | `apps/IAHUB/backend/pessoas/destino.js:31-32, 35, 126-132` | `HUB_Evento` sem índice `(empresa, seq)` (Full Table Scan em `SELECT ... WHERE empresa=? AND seq>?`); `sql(s)` não cacheia `PreparedStatement`; `reverter()` não usa `atomico()`. | **Esperado:** índice composto, cache de statements e `reverter()` atômico. **Encontrado:** recompilação de >100k SQLs em lotes de 20k e scan global. | Degradação severa com 50–100 empresas e risco de atomicidade se `reverter()` for chamado diretamente. | Criar índice `HUB_Evento(empresa, seq)`, cache `Map` em `sql(s)` e envolver `reverter()` em `atomico()`. **Teste:** benchmark com 50 empresas e 10k eventos. | **3.4: Recomendado antes** \| **Gravação: Sim** \| **Publicação: Sim** |
| **N33-05** | **MÉDIA** | `apps/IAHUB/backend/pessoas/piloto-arquivo.js:19-26, 36-40` | Queda abrupta (`SIGKILL`) deixa pasta `os.tmpdir()/hub-nome-*` contendo cópia integral de `usuarios.json` em claro; `mode: 0o600` não cria ACL restritiva no Windows NTFS; sem limpeza no boot. | **Esperado:** limpeza de órfãos no boot e minimização de dados no disco temporário. **Encontrado:** arquivos residuais permanecem indefinidamente. | Exposição residual de dados pessoais em `os.tmpdir()` após crash. | Implementar expurgo de pastas `hub-nome-*` expiradas no boot e evitar copiar cadastro inteiro em texto claro quando possível. **Teste:** simular pasta órfã e validar limpeza no boot. | **3.4: Não** \| **Gravação: Sim** \| **Publicação: Sim** |
| **N33-06** | **MÉDIA** | `apps/IAHUB/backend/pessoas/piloto-arquivo.js:51, 58, 61` | Ausência ou corrupção de `diario.db`/`usuarios.json` lança erro nativo sem `{ status: 409 }`, retornando HTTP `503` em vez de conflito/erro de estado tratado. | **Esperado:** erro de integridade tratado de forma controlada (`409`). **Encontrado:** exceção crua `ENOENT`/`SQLITE_CORRUPT`. | Diagnóstico confuso e tratamento inconsistente de erro. | Capturar falhas de leitura/JSON do diário e lançar erro controlado. **Teste:** corromper `diario.db` ou `usuarios.json` temporário e validar status controlado. | **3.4: Não** \| **Gravação: Sim** \| **Publicação: Não** |
| **N33-07** | **BAIXA** | `apps/IAHUB/frontend/pessoas/fase2.js:106, 355`, `inicio.js:32` | Sem `beforeunload` ao fechar aba/F5/trocar empresa no shell pai; `estado === 'igual'` usa borda verde `'ok'`; `inicio.js:32` faz `resp.json()` sem `try/catch`. | **Esperado:** aviso de saída no navegador e tratamento seguro de resposta não-JSON. **Encontrado:** descarte em F5 e possível `SyntaxError` em 502 HTML. | Perda acidental no F5 e mensagem técnica em falha de proxy. | Adicionar `beforeunload` quando `alterada === true` e `try/catch` em `resp.json()`. **Teste:** simular 502 HTML no `POST /api/iahub/pessoas`. | **3.4: Não** \| **Gravação: Não** \| **Publicação: Não** |

---

## 8. Integridade dos Dados e Recuperação

- Validado por leitura e teste independente (500 contas com estrutura real + campos desconhecidos + Unicode): `alterarNome()` preserva 100% dos demais campos e contas.
- `piloto-arquivo.js` recupera com segurança quedas antes e depois de `renameSync` quando o `token` é preservado, mas não cobre `SIGKILL` sem persistência externa do `token` (`N33-03`) nem concorrência com `crud/index.js` (`N33-02`).

---

## 9. Segurança e Isolamento Multiempresa

- `rotas.js` garante loopback, `Host` local, rejeição de headers de proxy, `Origin`, `X-IAHub-Pessoas: 1`, `requireAuth`, `requireAdmin`, `!trocar_senha` e `validarAdmin` a cada requisição (bloqueando com `403` se a permissão cair mesmo após simulação concluída).
- `central.js` isola cota em `HUB_SimulacaoNome` por `(empresa, hash([empresa, autor]))`, e `exclusivas` (`fontes.js:40`) bloqueia contas globais, multiempresa e admins.
- Zero exposição de senhas, `senha_hash`, tokens ou dados pessoais em `HUB_SimulacaoNome` e logs.

---

## 10. Concorrência e Coexistência com Cadastros Antigos

- **Bloqueador principal (`N33-02`):** `usuarios/routes.js` grava via `crud/index.js` usando `fs.writeFileSync` direto no `usuarios.json`. Qualquer coexistência entre cadastro antigo (edição de senha, perfil, empresas, celular) e Fase 3.4 sem uma trava compartilhada + escrita atômica + OCC resultará em perda silenciosa de alterações (*lost update*) ou leitura de JSON truncado.

---

## 11. Resultados dos Testes

Todas as execuções ocorreram com `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` e `bloqueio-rede.js`:

| Execução | Resultado | Duração | Observações |
| --- | --- | --- | --- |
| `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`) | **57/57 aprovados** | 82,1 s | 0 falhas, 0 ignorados |
| `apps/IAHUB/tests/pessoas/shell.test.js` (dir `%TEMP%`) | **1/1 aprovado** | 19,0 s | Desktop OK e Celular OK |
| `simular-base-local.js --simular` | **OK** | ~3 s | `5` empresas, `108` origens, `10` prévias, `1` ensaio em arquivo (`1` conta elegível), `31` combinações de chaves, `5` retornos, `2` unificações |
| `medir-listagem.js` | **OK** | ~2 s | `1.000` (`69 ms` mediana, `confirmacaoMs: 490`); `2.000` (`184 ms` mediana, `confirmacaoMs: 504`) |
| `medir-listagem.js --stress` | **OK** | ~15 s | `10.000` (`593 ms` mediana, `confirmacaoMs: 8.748`); `1.000` denso (`144 ms` mediana, `confirmacaoMs: 421`) |
| `medir-separados.js` | **OK** | ~2 s | `499.500` decisões: `726 ms` (`pendente: false`), `712 ms` (`pendente: true`) |
| Teste independente `piloto-arquivo.js` (500 contas reais sintéticas + crash antes/depois) | **OK** | < 1 s | `prepararMs: 44`, `cicloCompletoMs: 164`, reaplicação pós-reversão bloqueada (`409`) |

---

## 12. Auditoria Visual (Playwright Isolado)

Executado em `1440×900` e `390×844` × temas `light` e `dark`, testando `'Aplicar e desfazer em arquivo'`:
- **0 erros JavaScript** e **0 overflow horizontal** (`overflowX: 0`).
- **Apenas 1 botão primário visível** (`primarios: 1` → `Salvar ficha`), confirmando resolução de `F3-008`.
- **Feedback visual correto:** `avisoOk: 1` (`.pa-imp-aviso-ok`), etapas exibidas claramente (`"Nome alterado no arquivo temporário. Demais campos e contas preservados."` e `"Pedido repetido sem duplicação. Arquivo original da cópia restaurado e conferido."`), diferenciando claramente da gravação oficial (`"Retorno confirmado. Nenhuma gravação oficial."`).

---

## 13. Desempenho e Escalabilidade (50–100 Empresas / 1k–20k Pessoas)

- Para **10.000 pessoas** em uma empresa, `Listar` ficou em `593 ms` e `Confirmar` levou `8,7 s` síncronos no event loop.
- **Gargalos para 50–100 empresas:**
  1. `cacheEventos` (`destino.js:39-48`) tem capacidade para apenas **8 empresas** e desativa o cache acima de **10.000 eventos**, gerando *thrashing* e leitura integral do disco com 50–100 empresas.
  2. Falta índice `HUB_Evento(empresa, seq)` (`destino.js:31-32`), causando Full Table Scan por empresa.
  3. `destino.js:35` recompila SQLs a cada chamada (`>100k` compilações em lotes de 20k).
  4. `medir-separados.js` mostra que `499.500` decisões levam ~`726 ms` por requisição apenas na projeção em memória (`JSON.parse` de todos os pares), exigindo indexação/paginação antes de grandes volumes homônimos.

---

## 14. Preparação para SQL Server

- **Resolver agora (antes da 3.4):** corrigir segunda conexão sem timeout em `destino.js:134` (`N33-01`), criar índice `HUB_Evento(empresa, seq)`, cachear statements em `destino.js:35`, envolver `reverter()` em `atomico()`, e não zerar `cacheEventos` >10k.
- **Pode aguardar a migração para SQL Server:** conversão síncrono → `async/await` em toda a pilha, tradução de DDL/DML (`ON CONFLICT` → `MERGE`, `INTEGER PRIMARY KEY`/`NULL` → `IDENTITY`, `LIMIT 1` → `TOP 1`, `TEXT` → `NVARCHAR`), substituição de `emUso` em memória por lock distribuído (`sp_getapplock`) / `ROWVERSION`, e materialização persistida de projeções.

---

## 15. Preparação para IA Talk, IA Service e IA Command

- **Regressão:** **Zero regressões** nas 7 chaves, cadastro antigo, menus, abas, troca de empresa, Padrão/Órbita, reconciliação e múltiplos vínculos.
- **Obstáculos futuros identificados:**
  - **IA Talk:** processo/SQLite separados (`ia-talk.db`), ausência de OCC numérico (`atualizado_em`), verificação transacional de atendimentos em andamento na inativação (`contarEmAndamento`).
  - **IA Service:** *split-brain* entre `iahub-platform.db` e `ia-service.db` (`consultores` e grupos fora da transação da Platform) + unicidade 1:1 de `usuarioIdIahub` por empresa.
  - **IA Command (3 empresas em produção):** múltiplas tabelas sem FK/OCC (`whatsapp_allowed_numbers`, `whatsapp_numero_modulos`, `protheus_web_user_permissions` ligado por celular), espelhamento obrigatório de colunas legadas para agendamentos, preservação de `numero_id` e `wa_lid`, e distinção rigorosa entre `TRADICIONAL` e `LOBO_GUARA`.

---

## 16. Requisitos Mínimos para a Fase 3.4

Classificação dos 20 requisitos avaliados:
- **A. Correções obrigatórias antes de iniciar o desenvolvimento da 3.4:**
  1. Corrigir `N33-01` (conexão única ou timeout+WAL em `destino.js:134`).
  2. Corrigir `N33-02` (camada única de escrita em `usuarios.json` com lock compartilhado, `tmp + fsync + renameSync` e OCC para que cadastro antigo e 3.4 não se sobrescrevam).
- **B. Requisitos que podem ser implementados durante a 3.4:**
  - Chave independente de gravação operacional (separada das 7 chaves de navegação), ativação por empresa/sistema/campo, permissão específica (além de `role === 'admin'`), prévia + confirmação explícita, OCC por `versao`, idempotência durável + diário persistido com recuperação automática independente da RAM (`N33-03`), auditoria operacional e reversão segura preservando alterações posteriores.
- **C. Requisitos obrigatórios antes de habilitar gravações na base de testes:**
  - Kill switch dinâmico específico de gravação, limpeza de pastas órfãs (`N33-05`), tratamento `409` para falhas do diário (`N33-06`) e testes de concorrência entre `crud` antigo e 3.4.
- **D. Requisitos obrigatórios antes de qualquer publicação em produção:**
  - Monitoramento administrativo (conflitos 409, operações presas em `aplicando`/`desfazendo`), retenção/expurgo definidos, e aprovação explícita de persistência/segurança.
- **E. Melhorias que podem aguardar o SQL Server:**
  - Camada `async/await`, tradução T-SQL, lock distribuído (`sp_getapplock`) e materialização persistida de projeções.

---

## 17. Plano Recomendado de Correções

1. **Imediato (pré-3.4):** Corrigir `N33-01` (`destino.js:134`) e `N33-02` (`crud/index.js` com lock + escrita atômica + OCC).
2. **Curto prazo (durante 3.4):** Persistir `token` de recuperação (`N33-03`), adicionar índice `HUB_Evento(empresa, seq)` e cache de statements (`N33-04`), envolver `reverter()` em `atomico()`, limpar pastas órfãs no boot (`N33-05`) e tratar erros de diário como `409` (`N33-06`).
3. **Melhorias UX (`N33-07`):** Adicionar `beforeunload` quando ficha alterada e `try/catch` em `resp.json()`.

---

## 18. Veredito Final e Questionário Executivo Obrigatório

| # | Pergunta | Resposta |
| --- | --- | --- |
| 1 | Os dez apontamentos anteriores foram efetivamente resolvidos? | **Parcial** (`F3-004`, `F3-006`, `F3-008` validados; `F3-002`, `F3-003`, `F3-005`, `F3-009` com risco residual; `F3-001`, `F3-007`, `F3-010` parciais) |
| 2 | A Fase 3.3 está corretamente implementada? | **Sim (no escopo de piloto em cópia descartável)**, com ressalva de recuperação dependente de `token` em RAM (`N33-03`). |
| 3 | Os testes representam adequadamente os riscos reais? | **Não** — cobrem bem interrupções em pasta temporária, mas não cobrem concorrência real com `crud/index.js` em `usuarios.json` (`N33-02`) nem queda real de energia/handle travado no Windows. |
| 4 | O piloto preserva integralmente os demais dados do usuário? | **Sim** (validado em `alterar-nome.js` e teste independente com 500 contas). |
| 5 | Existe risco de alteração da pessoa errada? | **Não** (no piloto atual: exige exclusividade, `id` único, bloqueia colisão de telefone/e-mail e não grava em base oficial). |
| 6 | Existe risco de perda de dados por concorrência? | **Sim** (na futura 3.4, se `crud/index.js` continuar gravando `usuarios.json` sem lock/OCC — `N33-02`). |
| 7 | Existe risco de duplicação de operações? | **Não** no fluxo síncrono atual (`HUB_SimulacaoNome` + `diario.db`), mas **Sim** se evoluir para `async` sem lock distribuído. |
| 8 | A recuperação após reinício é realmente confiável? | **Parcial** — confiável para `HUB_SimulacaoNome`, mas **não** para `piloto-arquivo.js` via API (`N33-03`, pois o `token` não é persistido entre processos). |
| 9 | Existe risco de vazamento de dados temporários? | **Sim (baixo/médio)** — `SIGKILL` pode deixar cópia de `usuarios.json` em `os.tmpdir()/hub-nome-*` sem ACL NTFS restritiva e sem limpeza no boot (`N33-05`). |
| 10 | Os cadastros antigos continuam funcionando normalmente? | **Sim** (100% preservados). |
| 11 | As sete chaves permanecem independentes e seguras? | **Sim**. |
| 12 | O IAHub permanece seguro com todas as chaves em Antigo? | **Sim**. |
| 13 | Existe alguma regressão no IA Talk, IA Service ou IA Command? | **Não**. |
| 14 | A arquitetura atual deve ser mantida? | **Parcial** — manter prévia, `referencia`, `HUB_SimulacaoNome`, `alterarNome` e `diario.db`; corrigir `crud/index.js` (`N33-02`), `destino.js:134` (`N33-01`) e criar camada de repositório `async` antes do SQL Server. |
| 15 | Conseguiremos evoluir para SQL Server sem retrabalho excessivo? | **Parcial** — regras de negócio são reaproveitáveis, mas `destino.js`, `fase2.js`, `central.js` e `registro-simulacoes.js` precisarão de refatoração `async` e tradução de SQL/DDL. |
| 16 | Podemos considerar encerrada a Fase 3.3? | **Sim (com ressalvas)** como piloto descartável, registrando `N33-01`..`N33-07` para a etapa seguinte. |
| 17 | Podemos iniciar o desenvolvimento da Fase 3.4? | **Sim (com ressalvas)** — iniciando obrigatoriamente pela correção de `N33-01` e `N33-02` em ambiente descartável antes de qualquer escrita em `usuarios.json`. |
| 18 | Quais são os bloqueadores obrigatórios antes de avançar? | `N33-01` (2ª conexão SQLite sem timeout/WAL), `N33-02` (`crud/index.js` sem lock/atomicidade/OCC em `usuarios.json`) e `N33-03` (persistência de `token` de recuperação antes de habilitar gravação real). |
| 19 | Podemos realizar gravações operacionais na base de testes? | **Não**. |
| 20 | Podemos publicar alguma dessas alterações em produção? | **Não**. |

### Decisões Separadas

| Decisão | Veredito |
| --- | --- |
| **Manutenção da homologação local** | **APROVADO** |
| **Encerramento da Fase 3.3** | **APROVADO COM RESSALVAS** |
| **Início do desenvolvimento da Fase 3.4 (em ambiente descartável, corrigindo `N33-01` e `N33-02` primeiro)** | **APROVADO COM RESSALVAS** |
| **Gravação operacional em base de testes** | **REPROVADO** |
| **Gravação operacional em produção** | **REPROVADO** |
| **Publicação** | **REPROVADO** |
| **Migração para SQL Server** | **REPROVADO** |
