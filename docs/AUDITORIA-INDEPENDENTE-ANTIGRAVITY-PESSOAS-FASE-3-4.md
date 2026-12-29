# Auditoria Independente — IAHub Pessoas e Acessos (Etapas 3.4.1 a 3.4.5)

**Auditor:** Antigravity (Arquiteto de Software Sênior)  
**Data:** 28/12/2026  
**Projeto:** `C:\Apps\iahub`  
**HEAD avaliado:** `fd0d3ae9c3151d2d3c16f5f892b5ba340f533d16` (incluindo mudanças fora do HEAD e arquivos novos no working tree)  
**Isolamento mantido:** `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`. `IAHUB_PESSOAS_GRAVACAO_NOME` **não** foi habilitada no ambiente corrente (usada apenas em instâncias isoladas com `usuarios.json` temporário em `os.tmpdir()`).

---

## 1. Resumo Executivo e Decisões Separadas

A implementação da **Fase 3.4 (3.4.1 a 3.4.5)** resolveu os principais bloqueadores arquiteturais apontados na auditoria da Fase 3.3 (`N33-01` a `N33-04` e `N33-06`):
- Todos os escritores reais de `usuarios.json` passaram a cooperar pelo mesmo gravador atômico com lock SQLite (`apps/IAHUB/backend/crud/usuarios-json.js`).
- `destino.js` agora usa conexão com `{ timeout: 2000 }`, `PRAGMA journal_mode = WAL`, índice `HUB_EventoEmpresaSeq`, cache de `PreparedStatement` e `reverter()` atômico.
- O piloto de gravação (`gravacao-nome.js`) implementa diário durável `HUB_OperacaoNome` com reconciliação `recuperar()`, trava por `chave.geracao`, revalidação do operador dentro da escrita e isolamento estrito por empresa/sistema (`ia-admin` + `hub-contas` em `Novo` + `gravacao === true` + `IAHUB_PESSOAS_GRAVACAO_NOME === '1'`).

| Decisão | Veredito | Justificativa e Bloqueadores |
| --- | --- | --- |
| **Desenvolvimento da Fase 3.4** | **APROVADO** | Base arquitetural sólida em laboratório isolado (`70/70` + `1/1` shell + testes independentes). |
| **Liberação controlada na base local (homologação)** | **APROVADO COM RESSALVAS** | Depende de autorização explícita de persistência e correção prévia dos achados médios `F34-01` (TOCTOU do formulário antigo aberto `GET -> PUT/DELETE`), `F34-02` (`ORDER BY rowid` em `apresentar()`), `F34-03` (simulação da aba `IAHub` marcando ficha local como pendente) e `F34-04` (usuário preso se `atualizar()` falhar ao sair de `editarNome`). |
| **Produção / Publicação** | **REPROVADO / BLOQUEADO** | Funcionalidade exclusiva de laboratório local (`rotas.js:8-13`), arquivos novos ainda *untracked* fora do `HEAD`, ausência de limpeza de `.tmp` órfãos/retenção de `HUB_OperacaoNome` e dependência de SQLite síncrono. |
| **Migração para SQL Server** | **REPROVADO / BLOQUEADO** | Camada síncrona (`better-sqlite3`, `usuarios-json.js`), DDL/DML SQLite (`ON CONFLICT`, `ROWID`, `LIMIT 1`, `PRAGMA`) e ausência de repositório `async` e paginação. |

---

## 2. Reavaliação dos Achados Prévios (`N33-01` a `N33-07`)

| ID | Classificação | Evidência Técnica |
| --- | --- | --- |
| **N33-01** | **CORRIGIDO E VALIDADO** | `destino.js:12-19, 169` usa `conectar()` com `{ timeout: 2000 }`, `PRAGMA journal_mode = WAL` e `foreign_keys = ON` também na conexão de `registroSimulacoes`. |
| **N33-02** | **CORRIGIDO COM RISCO RESIDUAL** | Todos os escritores (`crud/index.js`, `usuarios/database.js`, `auth/database.js`, `gravacao-nome.js`) usam `crud/usuarios-json.js` (lock `.lock.sqlite` + `tmp` + `fsyncSync` + `renameSync` + checagem de texto). **Risco residual (`F34-01`):** o formulário legado (`PUT /api/usuarios/:id` em `usuarios/routes.js:72-111`) não envia versão do `GET`, podendo sobrescrever alterações feitas após sua abertura. |
| **N33-03** | **CORRIGIDO COM RISCO RESIDUAL** | `gravacao-nome.js:30-40, 149` implementa `recuperar()` sobre `HUB_OperacaoNome` (`estado = 'aplicando'`) no início do `piloto()`, e `fase3-reinicio.test.js` / `fase34.test.js` validam reinício real sem `token` em RAM. **Risco residual:** em `rotas.js:66-71`, `central()` (e `recuperar()`) só é instanciado na primeira requisição `POST /api/iahub/pessoas` (lazy), não no boot do servidor. |
| **N33-04** | **CORRIGIDO E VALIDADO** | `destino.js:44` cria índice `HUB_EventoEmpresaSeq(empresa, seq)`; `destino.js:47-53` cacheia até 128 `PreparedStatement`; `destino.js:161-170` envolve `reverter()` em `atomico()`. |
| **N33-05** | **PARCIALMENTE CORRIGIDO** | `usuarios-json.js:27-35` usa `randomUUID()` + `finally { unlinkSync(tmp) }`, mas não há limpeza de `.tmp` órfãos em `data/` após `SIGKILL`, `0o600` não cria ACL NTFS no Windows e `HUB_OperacaoNome` não expurga registros antigos (`aplicada`/`interrompida`/`conflito`). |
| **N33-06** | **CORRIGIDO E VALIDADO** | Testado em `revisao33.test.js` (`Diário ausente ou corrompido exige conferência`) e `rotas.js:70`. |
| **N33-07** | **PARCIALMENTE CORRIGIDO** | `frontend/pessoas/fase2.js:2-6, 173-177` implementa `beforeunload` e `podeSair()` via `data-ficha-pendente`. **Permanecem:** `inicio.js:30` faz `await resp.json()` sem `try/catch` para respostas não-JSON, e `F34-03`/`F34-04`. |

---

## 3. Novos Problemas Encontrados na Fase 3.4 (`F34-01` a `F34-06`)

| ID | Gravidade | Arquivo e Linha | Descrição e Evidência | Cenário de Reprodução | Resultado Esperado vs. Encontrado | Impacto | Correção Recomendada & Teste |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **F34-01** | **Média** | `apps/IAHUB/backend/usuarios/routes.js:72-111, 187-194`, `usuarios/database.js:31` | **TOCTOU no formulário legado aberto (`GET -> PUT/DELETE`):** `PUT /api/usuarios/:id` lê `anterior` apenas no início da requisição `PUT`, não recebendo versão/hash de quando o formulário foi aberto no navegador. | 1. Admin A abre formulário antigo (`GET`). 2. Admin B altera o nome via Fase 3.4. 3. Admin A clica Salvar no formulário aberto. | **Esperado:** `409` por edição desatualizada. **Encontrado:** `PUT` sobrescreve o nome alterado pela 3.4 (*lost update*). | Perda silenciosa da alteração feita na 3.4 caso o formulário legado esteja aberto antes. | Enviar `atualizado_em`/hash no `GET` do formulário antigo e validar `anterior` no `PUT`/`DELETE`. **Teste:** `PUT` com versão anterior deve retornar `409`. |
| **F34-02** | **Média** | `apps/IAHUB/backend/pessoas/gravacao-nome.js:46-47` | **`apresentar()` ordena por `rowid` de criação da prévia, não por ordem de aplicação:** `ORDER BY rowid` faz uma prévia antiga (ainda válida em 10 min) aplicada *depois* de uma reversão ser ocultada por ela. | 1. Gerar Prévia A (`rowid=1`). 2. Gerar/Confirmar/Reverter B (`rowid=2,3`). 3. Confirmar A (`rowid=1`). | **Esperado:** `p.reverterNome = A.id`. **Encontrado:** `Reversão B` (`rowid=3`) sobrescreve o `Map` com `null`, ocultando botão de reversão de A. | Impede reverter a gravação mais recente na UI. | Ordenar por timestamp/sequência de confirmação (ex.: `aplicada_em` ou `rowid` de evento `Gravação`/`Reversão` em `HUB_Evento`). **Teste:** confirmar prévia mais antiga após reversão mais nova. |
| **F34-03** | **Média** | `apps/IAHUB/frontend/pessoas/fase2.js:103-107, 367-369` | **Simulação marca ficha local como pendente:** Digitar em `'Nome proposto na ficha'` na simulação dispara `input` em `nome` (aba `Identificação`, fora de `[data-simulacao]`), ativando `data-ficha-pendente="1"` e alterando o campo da ficha local. | Abrir ficha, ir em `IAHub`, digitar em `'Nome proposto na ficha'` da simulação e clicar `← Voltar`. | **Esperado:** simulação isolada sem sujar a ficha local. **Encontrado:** altera `Identificação` e dispara alerta de alterações não salvas. | Confunde operador entre simulação isolada e edição da ficha local. | Desacoplar campo de simulação do `nome` da ficha ou ler `nome.value` sem mutar/disparar `marcarAlterada()`. **Teste:** Playwright digitando na simulação e voltando sem prompt de descarte. |
| **F34-04** | **Baixa** | `apps/IAHUB/frontend/pessoas/fase2.js:161` | **Usuário preso em `editarNome` se `atualizar()` falhar ao sair:** `caixa.podeSair` retorna `false` se `await atualizar()` lançar erro ao clicar `← Voltar` pós-confirmação, e exibe erro sem `role="alert"`. | Confirmar gravação, desligar servidor (ou retornar 500 no `Listar`) e clicar `← Voltar`. | **Esperado:** permitir sair ou tentar novamente com alerta visível. **Encontrado:** botão `← Voltar` fica travado (`podeSair` sempre `false`). | Usuário precisa fechar a aba inteira do navegador para sair da tela. | Se `atualizar()` falhar, permitir saída após aviso ou oferecer botão de saída forçada + `role="alert"`. **Teste:** simular erro no `Listar` ao voltar de `editarNome`. |
| **F34-05** | **Baixa** | `apps/IAHUB/frontend/pessoas/fase2.js:468`, `apps/IAHUB/backend/pessoas/gravacao-nome.js:107` | **UX ao voltar para `Antigo` e crescimento de `HUB_OperacaoNome`:** A confirmação de voltar para `Antigo` não avisa que a `Gravação` será desligada; `HUB_OperacaoNome` não expurga operações `'aplicada'`/`'interrompida'`/`'conflito'`. | Ligar gravação e clicar `Antigo` em `hub-contas`. | **Esperado:** aviso claro de desligamento da gravação + política de retenção. **Encontrado:** aviso omite o desligamento e tabela cresce indefinidamente. | Surpresa operacional ao religar `Novo` e crescimento contínuo do SQLite. | Atualizar texto de confirmação em `fase2.js:468` e definir expurgo periódico de histórico antigo. |
| **F34-06** | **Baixa** | `apps/IAHUB/frontend/pessoas/inicio.js:30`, `fase2.js:138` | **`resp.json()` sem `try/catch` e `role` não restaurado:** Proxy retornando HTML 502 gera `SyntaxError` bruto; `editarNome` não restaura `role="status"` ao limpar erro anterior. | Retornar HTML 502 em `POST /api/iahub/pessoas`. | **Esperado:** `'Falha na homologação.'`. **Encontrado:** `Unexpected token '<'`. | Mensagem técnica exposta ao usuário. | Envolver `resp.json()` em `try/catch` e resetar `role="status"` no início de `enviar()`. |

---

## 4. Verificações dos Itens 1, 2 e 3 (Chaves, Autoridade, Concorrência e Recuperação)

1. **Sete chaves e isolamento (`fase2.js`, `gravacao-nome.js`, `central.js`):**
   - Todas as 7 chaves iniciam em `Antigo` e `Desligada`.
   - `Alterar gravação` aceita apenas `hub-contas` com `modo === 'novo'`, `sistema === 'ia-admin'` e `arquivoUsuarios` injetado (`IAHUB_PESSOAS_GRAVACAO_NOME === '1'`).
   - Recusa `Antigo + Ligada` (`403`), desativa automaticamente a gravação ao voltar para `Antigo`, não religa ao voltar para `Novo`, invalida prévias antigas via `chave.geracao`, e mantém outra empresa intacta (`Antigo` + `Desligada`).
   - Navegação, simulação e `Salvar ficha` gravam apenas em `pessoas-homologacao.db` (ou `:memory:`/pasta temporária), nunca em `usuarios.json`.
2. **Autoridade no servidor (`rotas.js`, `central.js`, `gravacao-nome.js`):**
   - Validados: `local`, `requireAuth`, `requireAdmin`, `contexto` (`!trocar_senha`, `system_code`, `empresa_id`), `validarAdmin` em cada requisição, revalidação de `admin && ativo` dentro de `json.editar` (`gravacao-nome.js:118-119`), bloqueio de troca de operador (`409`), conta inativa/global/compartilhada (`409`), homônimo sem conflito permitido com aviso, campos extras (`422`), TTL 10 min (`409`), limite 100 prévias (`429`), idempotência (`repetida: true`) e bloqueio de reversão após edição posterior (`409`).
3. **Concorrência e recuperação (`usuarios-json.js`, `gravacao-nome.js`, `fase34.test.js`):**
   - Todos os escritores reais de `usuarios.json` cooperam via `usuarios-json.js` (`usuarios.json.lock.sqlite`).
   - Testes em `fase34.test.js` e testes próprios confirmam preservação integral de campos desconhecidos, objetos aninhados e demais contas, além de reconciliação pós-reinício antes e depois de `renameSync` sem duplicar gravações.

---

## 5. Resultados dos Testes e Auditoria Visual

Todos os comandos foram executados com `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` e `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`:

| Execução | Resultado | Duração | Observações |
| --- | --- | --- | --- |
| `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`) | **70/70 aprovados** | 54,4 s | 0 falhas, 0 ignorados |
| `apps/IAHUB/tests/pessoas/shell.test.js` (dir `%TEMP%`) | **1/1 aprovado** | 14,9 s | Desktop OK e Celular OK |
| `simular-base-local.js --simular` | **OK** | ~3 s | `5` empresas, `108` origens, `10` prévias, `1` ensaio em arquivo, `1` gravação + reversão (`gravacoesRevertidas: 1`), `31` chaves testadas |
| Teste independente descartável Fase 3.4 | **OK** | < 1 s | Validadas 7 chaves, `Antigo+Ligada` (`403`), isolamento entre empresas, gravação + repetição idempotente + preservação de campos (`extra`, `erp_id`) + desativação em `Antigo` + invalidação de prévias antigas + reversão |
| Auditoria Visual Playwright (`1440×900` e `390×844`, `light` e `dark`, `Chaves` + ficha `IAHub`) | **0 erros / 0 overflow** | ~6 s | Capturas sintéticas salvas em scratch; coluna `Gravação` e botões `Alterar nome do IAHub` legíveis |

---

## 6. Conclusão Final

- **Desenvolvimento 3.4:** **APROVADO**.
- **Liberação em base local (homologação controlada):** **APROVADO COM RESSALVAS** — corrigir antes `F34-01` (TOCTOU `GET -> PUT/DELETE` no formulário antigo), `F34-02` (`ORDER BY rowid` em `apresentar()`), `F34-03` (simulação marcando ficha local como pendente) e `F34-04` (saída presa em `editarNome` se `atualizar()` falhar), além de obter autorização explícita para ligar `IAHUB_PESSOAS_GRAVACAO_NOME=1`.
- **Produção / Publicação:** **REPROVADO**.
- **Migração para SQL Server:** **REPROVADO**.
