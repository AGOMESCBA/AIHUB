# Auditoria Independente — Cadastro Unificado de Pessoas e Acessos (IAHub)

**Auditor:** Antigravity (Arquiteto de Software Sênior / Auditor Técnico Independente)  
**Data:** 27/12/2026  
**Repositório:** `c:\Apps\iahub`  
**HEAD avaliado:** `1eb327c7f7f043739581806ef8fc9114cba4a03973` (incluindo arquivos modificados e novos não versionados no working tree)  
**Banco de homologação local verificado (somente leitura):** `apps/IAHUB/data/pessoas-homologacao.db` (262.144 bytes, `27/12/2026 11:43:38`, preservado intacto)

---

## 1. Veredito executivo

**Veredito geral:** **APROVADO COM RESSALVAS** (para uso em homologação local isolada e manutenção do ambiente com chaves em `Antigo`).  
**Bloqueios para evolução:** **REPROVADO / NÃO AUTORIZADO** iniciar as fases **2.5 (IA Service)** e **2.7 (IA Command)** nem migração para **SQL Server** antes de corrigir as lacunas estruturais e de segurança/navegação apontadas neste relatório.

| Decisão | Autorização | Justificativa resumida |
| --- | --- | --- |
| Manter ambiente com todas as chaves em `Antigo` | **SIM** | Em produção (`NODE_ENV=production`) a rota nem é registrada; localmente, com todas em `Antigo`, o impacto se restringe a uma consulta de verificação ao abrir Usuários/Talk e gravação de evento `Uso da rotina`, com fallback automático para a tela original em caso de falha. |
| Homologar `Novo` no IAHub (2.4) | **COM RESSALVAS** | Funciona como redirecionamento de entrada + atalho ao editor oficial, mas possui bugs de UX/navegação (`#adm-btn-pessoas` inexistente, erro 403 destrutivo ao trocar empresa em outra aba) e não sincroniza contas operacionais. |
| Homologar `Novo` no IA Talk (2.6) | **COM RESSALVAS** | Não interfere no WhatsApp/filas/atendimento, mas quebra ao trocar empresa no cabeçalho (`shell.html` não sincroniza sessão do IAHub), restauração de abas ignora chaves e `talk-setores` é arquiteturalmente inadequada. |
| Iniciar desenvolvimento da Fase 2.5 (IA Service) | **NÃO (Aguardar ajustes)** | `esquema['IA Service']` diverge do real (`Papel` errado, `ID SoftExpert` condicional quando é obrigatório, faltam `Situação`, `Usuário IAHub`, `Pré-análise`, `Grupos` múltiplos) e `fontes.js` emite 2 registros que colidem no `previa.js`. |
| Iniciar desenvolvimento da Fase 2.7 (IA Command) | **NÃO (Bloqueado)** | Modelo atual de ficha (1 papel por sistema, `Loja` obrigatória inexistente na origem, sem suporte a múltiplos ERPs/módulos simultâneos, `previa.js` bloqueia >1 origem por sistema) é incompatível com a produção do IA Command nas 3 empresas. |
| Ativar em produção ou publicar | **NÃO** | Funcionalidade restrita ao laboratório local de homologação (`pessoas-homologacao.local`), sem sincronização operacional e com dívida arquitetural de escala (`O(N²)` + replay completo de eventos). |

---

## 2. Ambiente auditado

- **Sistema Operacional:** Windows (PowerShell 5.1).
- **Variáveis de isolamento mantidas durante todos os testes:**
  - `IA_SERVICE_BLOQUEAR_TDN=1`
  - `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`
  - `NODE_OPTIONS=--require C:\Apps\iahub-central-claude\tests\apoio\bloqueio-rede.js` (bloqueio de qualquer socket de saída fora de loopback/pipes locais).
- **Working tree inspecionado (`git status -s`):**
  - Modificados: `apps/IA Administracao/frontend/administracao.html`, `apps/IA Talk/frontend/js/talk-abas.js`, `apps/IAHUB/backend/pessoas/{central,destino,fontes,rotas}.js`, `apps/IAHUB/frontend/pessoas/{index.html,inicio.js,tela.css,tela.js}`, `apps/IAHUB/tests/pessoas/{atalhos,homologacao}.test.js`, `docs/padrao-pessoas-acessos.md`, `packages/ui/frontend/js/inicio-sistemas.js`, `scripts/iahub-rotas-locais.cjs`.
  - Novos não versionados: `apps/IAHUB/backend/pessoas/fase2.js`, `apps/IAHUB/frontend/pessoas/fase2.js`, `apps/IAHUB/tests/pessoas/{fase2-tela.test.js,fase2.test.js,simular-base-local.js}`, `docs/PROMPT-AUDITORIA-PESSOAS-ANTES-SERVICE-COMMAND.md`.
- **Integridade preservada:** Nenhum arquivo-fonte, `.env` ou banco original foi alterado durante a auditoria. Todos os testes e simulações usaram bancos descartáveis em `os.tmpdir()`.

---

## 3. Escopo efetivamente analisado

| Fase | Escopo | Situação informada | Situação real auditada |
| --- | --- | --- | --- |
| 1 | Estrutura inicial, mockup, importação e homologação | Desenvolvida | **Completa no escopo de laboratório** (com ressalva de escalabilidade `O(N²)`). |
| 2.1 | Estrutura das chaves Antigo/Novo | Desenvolvida | **Completa** (8 chaves, sem `Observar`, bloqueio cliente+servidor das 5 pendentes). |
| 2.2 | Reconciliação e unificação de pessoas | Desenvolvida | **Completa no escopo local** (reversão em pilha, preservação de origens, bloqueio indireto; ressalva de 1 origem por sistema no `previa.js`). |
| 2.3 | Cadastro, abas e validações | Desenvolvida | **Parcial/Com ressalvas** (funciona localmente para dados básicos, mas esquemas de `IA Service` e `IA Command` não refletem a realidade operacional). |
| 2.4 | Integração com IAHub | Parcial | **Parcial (apenas redirecionamento de menu + botão para modal oficial)**; não substitui cadastro nem sincroniza `usuarios.json`/`permissoes.json`. |
| 2.5 | Integração com IA Service | Pendente | **Inexistente** (apenas leitura passiva em `fontes.js` com colisão `consultores` + `platform_identity_roles` e esquema divergente). |
| 2.6 | Integração com IA Talk | Parcial | **Parcial (entrada + atalhos ao editor oficial)**; não sincroniza `ia-talk.db`, possui bugs de troca de empresa no cabeçalho e restauração de abas. |
| 2.7 | Integração com IA Command | Pendente | **Inexistente** (leitura passiva incompleta em `fontes.js` e esquema incompatível com múltiplos papéis/ERPs). |

---

## 4. Arquitetura

### Avaliação técnica
A arquitetura atual divide-se em:
- **Backend (`apps/IAHUB/backend/pessoas/`):** `rotas.js` (guardião HTTP/sessão local) → `central.js` (orquestração, projeção positiva `ler()`, ações Fase 1 e Fase 2) → `previa.js` (reconciliação em memória) → `fase2.js` (event sourcing em memória para fichas, chaves e unificações) → `destino.js` (SQLite `better-sqlite3` síncrono com checkpoints e tabela `HUB_Evento`) → `fontes.js` (adaptadores `readonly` para JSONs do IAHub e SQLites do Command, Talk e Service).
- **Frontend (`apps/IAHUB/frontend/pessoas/`):** SPA leve sem framework (`index.html`, `inicio.js`, `tela.js`, `fase2.js`, `tela.css`) servida em `<iframe>` dentro das abas MDI dos sistemas.

### Resposta objetiva: A arquitetura atual deve ser mantida, ajustada ou parcialmente reformulada antes de integrar IA Service e IA Command?
**Deve ser PARCIALMENTE REFORMULADA nos pontos de modelo de dados, replay de eventos e contratos por sistema, mantendo o padrão de entrada/isolamento.**

**Justificativa técnica:**
1. **Event Sourcing puro sem materialização (`HUB_Evento`):** A cada chamada `Listar` ou ação de escrita, `destino.js:42-50` lê **todos** os eventos da empresa e `fase2.js:101-179` reconstrói todas as fichas e unificações em memória, enquanto `central.js:116-123` cruza `historico × pessoas` (`O(E × N)`). Isso funciona para ~20–100 pessoas, mas inviabiliza 50–500 empresas e 10k–100k pessoas, além de dificultar consultas relacionais no SQL Server.
2. **Complexidade quadrática `O(N²)` na detecção de coincidências (`previa.js:49-51`):** O loop `pessoas.filter(o => o !== p && ...)` já elevou o `Listar_importado` de `35 ms` (100 pessoas) para `2.531 ms` (2.000 pessoas) em medição real no ambiente local.
3. **Modelo de 1 registro por sistema por ficha (`previa.js:27` e `fase2.js:15-19`):** `previa.js` bloqueia (`totais.Erros++`) se dois registros do mesmo sistema forem vinculados à mesma pessoa, e `fase2.js` modela cada sistema como um objeto plano único. Isso já falha na leitura atual do `IA Service` (que emite `platform_identity_roles` + `consultores` como dois registros) e é incompatível com o `IA Command` (múltiplos ERPs e múltiplos papéis simultâneos).
4. **Identidade particionada por `empresa` vs. contas globais (`usuarios.json` e `ia-talk.usuarios`):** O cadastro unificado cria `HUB_Pessoa` estritamente por `(empresa, chave)`, enquanto contas do IAHub (`usuarios.json`) e usuários do IA Talk (`usuarios`) são globais com vínculos por empresa. Sem modelar claramente **Pessoa Global/Identidade** vs **Vínculo por Empresa**, edições multiempresa divergem entre si.

---

## 5. Persistência e integridade

- **SQLite de destino (`destino.js`):** Usa `better-sqlite3` com transações `IMMEDIATE`, `foreign_keys = ON`, checkpoints em lotes de 4 pessoas para `Confirmar no destino isolado` e ponteiro `vigente`/`anterior`/`preparando` em `HUB_Lote`.
- **Concorrência no backend (`central.js:145-152`):** **Achado de falha:** o conjunto `emUso` protege as ações da Fase 1 (`central.js:156, 254`), mas **não é adicionado/removido** nas ações da Fase 2 (`Salvar ficha`, `Unificar pessoas`, `Desfazer unificação`, `Alterar chave`). A proteção depende apenas do `db.atomico()` do SQLite + verificação de `referencia`.
- **Controle de concorrência otimista (`referencia`):** Funciona corretamente via hash de `[autor, empresa, assinatura, estado.versao, sistema]`. Porém, `Abrir usuários` e `Abrir rotina do Talk` gravam eventos `Uso da rotina`, e `destino.js:50` precisa filtrar `e.tipo !== 'Uso da rotina'` para não invalidar edições abertas — funcionando conforme projetado, mas acoplado ao replay completo.
- **Integridade de dados importados (`fontes.js`):** Os adaptadores leem `usuarios.json` e os `.db` de Command, Talk e Service em `readonly: true` / `query_only=ON`. Contudo, `fontes.js:33-36` não importa `email` nem `usuario` (login) de `usuarios.json`, e `fase2.js:116` zera `p.email = ''` para todos os importados.

---

## 6. Segurança e isolamento

- **Proteção da rota `/iahub/pessoas` e `/api/iahub/pessoas` (`rotas.js:8-63`):**
  - Bloqueio triplo em `habilitada()`: `NODE_ENV !== 'production'`, `IA_SERVICE_BLOQUEAR_TDN === '1'`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS === '1'` e existência de `data/pessoas-homologacao.local`.
  - Middleware `local`: exige IP `127.0.0.1`/`::1`, `Host` local, e rejeita `x-forwarded-for`/`forwarded`.
  - Middleware `contexto`: exige `authenticated === true`, `role === 'admin'`, `trocar_senha` falso, `system_code` válido, `empresa_id` inteiro positivo igual ao body `empresa` no POST, `Origin` exato e header `X-IAHub-Pessoas: 1`.
  - `validarAdmin()` confirma que o usuário está ativo em `usuarios.json` e que `ia-admin` e o `sistema` da sessão estão ativos em `systems.json` e `company_systems.json`.
- **Isolamento multiempresa nos dados:** `HUB_Pessoa`, `HUB_Lote`, `HUB_Evento` e `central.js` filtram estritamente por `empresa`. Não foi encontrado vazamento de leitura ou escrita entre empresas nas APIs do backend de `pessoas`.
- **Proxy local (`scripts/iahub-rotas-locais.cjs:36`):** Aceita apenas `127.0.0.1` e `localhost:<porta>`/`127.0.0.1:<porta>`, bloqueando IPv6 `[::1]` com HTTP 403, gerando inconsistência com `rotas.js:30` e `talk-abas.js:245` que aceitam `[::1]`.

---

## 7. Chaves Antigo/Novo

Verificado diretamente em `apps/IAHUB/backend/pessoas/fase2.js:4-13, 70-96, 230-237` e `apps/IAHUB/frontend/pessoas/fase2.js:183-196`:
- **8 chaves presentes na interface e servidor:** `hub-contas` (2.4), `service-numeros` (2.5), `service-consultores` (2.5), `talk-usuarios` (2.6), `talk-setores` (2.6), `command-numeros` (2.7), `command-modulos` (2.7), `command-empresas` (2.7).
- **Sem opção `Observar`:** validado e rejeitado com HTTP 422 (`fase2.js:232`).
- **Padrão inicial `Antigo`:** confirmado (`modoAtual` retorna `'antigo'` sem evento prévio).
- **Bloqueio das 5 chaves não integradas:** garantido no frontend (`b.disabled = !c.pronta && modo === 'novo'`) e no servidor (HTTP 409 em `Alterar chave` e HTTP 403 em `abrirRotina`).
- **Independência por empresa e por rotina:** cada chave grava evento por `(empresa, alvo = id)`. Alterar uma não afeta outra rotina nem outra empresa.
- **Retorno para `Antigo`:** imediato, sem republicação, preservando fichas locais e histórico.
- **Questão crítica — impacto com todas as chaves em `Antigo`:**
  - Em **produção**, zero impacto (a feature não é registrada e o frontend verifica host local).
  - No **ambiente local** com `pessoas-homologacao.local`: cada abertura do menu **Usuários** (IA Gestão) ou **Usuários/Setores** (IA Talk) realiza um `POST /api/iahub/pessoas` síncrono ao UX (timeout de `4000 ms`) e **grava um evento `'Uso da rotina'`** no SQLite `pessoas-homologacao.db`. Se a central demorar, a navegação atrasa até 4s; se falhar, o `catch` faz fallback seguro para a tela original.

---

## 8. Cadastro e validações

Testado diretamente via script independente sobre `central.js` / `fase2.js`:
- **Normalização de telefone:** DDI `+55` e formatos locais `(11) 98888-7777`, `11988887777`, `+55 (11) 98888-7777` são normalizados para comparação de duplicidade (`55` + 10/11 dígitos). Internacionais (`+1 (415) 555-0199`, `+351 912 345 678`) são aceitos entre 10 e 15 dígitos; inválidos (`123`, `ext 1`) são bloqueados.
- **Normalização de e-mail:** convertido para `lowercase` e `trim()`, validado por regex básica.
- **Celular/e-mail compartilhado:** exige justificativa (>= 5 chars) ao criar/alterar contato coincidente com outra ficha da empresa; não une automaticamente.
- **Campos obrigatórios por contexto:**
  - Em sessão `ia-admin`, aceita pessoa apenas com e-mail (sem celular), salvo se ativar vínculo de `IA Talk`, `IA Service` ou `IA Command` (que exigem celular).
  - Em sessão `ia-talk`, exige celular mesmo sem configurar aba `IA Talk`.
  - Campos condicionais (ex.: `Setores` só para `Atendente` no Talk; `Supervisor` salva sem `Setores`) funcionam corretamente no cadastro local.
- **Falhas nos esquemas dos sistemas (`fase2.js:15-19`):**
  - `IA Service`: oferece `['Analista', 'Consultor']` em vez de `['Analista', 'Gestor']`, e só exige `ID SoftExpert` para `Consultor` (quando no real é obrigatório para ambos).
  - `IA Command`: exige `Loja` para `Cliente` (campo inexistente na origem `whatsapp_allowed_numbers`), não permite múltiplos papéis simultâneos nem múltiplos ERPs/módulos.

---

## 9. Reconciliação e unificação

Verificado nos fontes (`previa.js`, `fase2.js`) e em testes independentes:
- Preserva identificadores de origem (`HUB_Pessoa.uuid`, `HUB_Origem`), vínculos (`Colaboradores`/`Clientes`), históricos e permissões operacionais intactos.
- Permite escolher ficha principal, exige justificativa (>= 5 chars) e confirmação explícita (`confirmado: true`).
- Reversão funciona apenas em ordem LIFO por grupo (`ultimaUniao`), bloqueando reversão fora de ordem.
- Bloqueia unificação indireta de pessoas anteriormente separadas (ex.: `P1` separado de `P2`; `P1+P3` não pode ser unido a `P2`).
- Mudança de titular (`nome` ou `versao`/contato na origem) após reimportação suspende a unificação (`vigente: false`) e sinaliza revisão sem apagar os vínculos originais.
- **Limitação crítica (`previa.js:27`):** A projeção bloqueia com erro se uma mesma pessoa possuir mais de uma origem no mesmo sistema (`Object.hasOwn(p.sistemas, r.sistema)`), embora a unificação manual em `fase2.js:161-170` permita unir duas fichas já importadas do mesmo sistema.

---

## 10. Integração IAHub (Fase 2.4)

1. **Substitui o cadastro antigo?** **Não.** Apenas redireciona a abertura da aba `Usuários` para `/iahub/pessoas` quando a chave `hub-contas` está em `Novo`.
2. **Apenas redirecionamento de interface?** **Sim**, somado a botões (`Contas e permissões do IAHub` e `Administrar conta #ID`) que abrem o modal oficial `#usu-editor-view` na aba `usuarios`.
3. **Fonte oficial de cada informação:** Login, senha, perfil, empresas e ativo ficam em `apps/IAHUB/data/usuarios.json`; permissões em `permissoes.json`; liberação de sistemas em `systems.json`, `company_systems.json` e `user_systems.json`.
4. **Possibilidade de divergência:** **Alta.** Salvar uma ficha local grava apenas em `HUB_Evento` (`pessoas-homologacao.db`) e não altera `usuarios.json`. Além disso, `fontes.js` não importa `usuario` (login) nem `email` de `usuarios.json`.
5. **Alteração na ficha unificada reflete na conta operacional?** **Não.**
6. **O que falta para concluir definitivamente:** Sincronização bidirecional ou escrita transacional controlada para `usuarios.json`/`permissoes.json`/`user_systems.json` (com suporte a contas multiempresa globais), importação completa de login/e-mail/permissões em `fontes.js`, e correção dos bugs de navegação (`#adm-btn-pessoas` inexistente em `administracao.html:1835` e perda de estado no erro 403 em `inicio.js:24`).
7. **Retorno para `Antigo` preserva consistência?** **Sim**, pois os dados operacionais nunca foram alterados.
8. **Problemas com usuários multiempresa:** Sim — `usuarios.json` é global (`empresas: 'all' | number[]`), enquanto a central particiona fichas e a chave `hub-contas` por empresa. Um mesmo administrador pode ver telas diferentes dependendo da empresa ativa e gerar fichas divergentes por empresa.

---

## 11. Integração IA Talk (Fase 2.6)

- **4 combinações (`talk-usuarios` × `talk-setores`):** Todas testadas e funcionais para entrada pelo menu quando `origem === 'hub'` e `administrador_plataforma === true`.
- **ID do usuário vs. ID do membro:** Corretamente mapeado (`fontes.js:116` exporta `usuarioTalk: String(r.usuario_id)`, que é o `usuarios.id` esperado por `usuarios.html?id=`).
- **Interferência operacional:** **Zero interferência** em WhatsApp, filas, setores, transferências, mensagens, sessões abertas ou acesso por celular (`origem === 'telefone'`, restrito a `atendente`/`supervisor`).
- **Falhas identificadas:**
  1. **Troca de empresa no cabeçalho (`shell.html:180-189`) quebra `/iahub/pessoas`:** o shell do Talk atualiza a empresa apenas no Talk e recarrega a página sem sincronizar `req.session.empresa_id` no IAHub, causando erro imediato `"Sessão ou empresa alterada"` em `inicio.js:16`.
  2. **Restauração de abas (`talk-abas.js:264-270`) ignora as chaves:** abas restauradas de `sessionStorage` após F5 abrem a URL antiga em cache, desrespeitando alterações na chave `Antigo`/`Novo`.
  3. **Botão individual frágil (`fase2.js:118-121`):** `"Administrar no Talk · <nome>"` desaparece se qualquer dado do usuário for editado no Talk antes de nova importação (`atual.versao !== espelho.versao`).
  4. **Atalhos restritos à aba Colaboradores (`tela.js:475`):** somem nas demais abas.
  5. **Inadequação arquitetural de `talk-setores`:** `setores.html` trata de expediente, menu de triagem WhatsApp, SLA, pesquisa de satisfação e respostas rápidas `/`, não sendo uma rotina de cadastro de pessoas.

---

## 12. Navegação e experiência visual

Testado com Playwright em **4 resoluções** (`1920×1080`, `1440×900`, `1366×768`, `390×844`) × **2 temas** (`light`, `dark`) × **Padrão e Órbita**:
- **Desktop (`1920×1080`, `1440×900`, `1366×768`):** Zero overflow horizontal (`overflowX: 0`), zero botões cortados, alternância Padrão/Órbita consistente, tema claro/escuro legível, sem erros JS.
- **Mobile (`390×844`, claro e escuro):**
  - `overflowX: 0` no documento, mas na aba **Chaves** todos os botões `Antigo`/`Novo` do seletor dentro da tabela Tabulator ficam fora da largura inicial de `390px` (exigem rolagem horizontal da tabela, sem indicação visual clara no mobile).
  - As barras de abas (`Auditoria` na listagem principal e `Histórico` na ficha) extrapolam a largura de `390px` e dependem de scroll horizontal na faixa de abas.
- **Inconsistência na IA Administração (`administracao.html:1835`):** Ao redirecionar de `Usuários` para `Pessoas e acessos`, referencia `#adm-btn-pessoas` (inexistente), deixando todas as abas do cabeçalho sem classe `.active`.

---

## 13. Testes realizados e evidências

Todos os comandos foram executados com `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` e `NODE_OPTIONS="--require C:\Apps\iahub-central-claude\tests\apoio\bloqueio-rede.js"`:

1. **Suíte `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`):**
   - Resultado: **32/32 aprovados**, 0 falhas, 0 ignorados (47,4 s).
2. **`apps/IAHUB/tests/pessoas/shell.test.js` (executado em diretório temporário isolado em `%TEMP%`):**
   - Resultado: **1/1 aprovado** (Desktop OK, Celular OK, 19,7 s), sem sobrescrever `docs/evidencias/pessoas-fase1`.
3. **Suíte do IA Talk (`empresa-aba.test.js`, `c12-menu-setores.test.js`, `x1-menu-setores.test.js`, `empresa-aba-browser.test.js`, `g14-setores.test.js`, `g3-telas.test.js`, `grades-principais-browser.test.js`):**
   - Resultado: **39/39 aprovados**, 0 falhas (64,6 s).
4. **Testes independentes adicionais (Node + Playwright):**
   - Validação de telefones (BR, DDI `+55`, EUA `+1`, Portugal `+351`, inválidos), unificação indireta bloqueada, campos condicionais por papel, normalização de e-mail: **todos validados conforme esperado**.
   - Auditoria visual Playwright (32 combinações resolução × tema × contexto): **0 erros JS**, detectados os cortes/scrolls de botões em `390×844` na aba Chaves e abas superiores.
5. **Crítica à cobertura dos testes existentes:**
   - Os testes de `IAHUB/tests/pessoas/` usam dados simulados simplificados (`cenario.js`) e não testam: (a) troca de empresa no cabeçalho do IA Talk com `/iahub/pessoas` aberto; (b) restauração de abas após mudança de chave; (c) concorrência simultânea em `fase2.acoes`; (d) volume > 2.000 pessoas por empresa.

---

## 14. Simulações utilizando a base restaurada

Executado `node apps/IAHUB/tests/pessoas/simular-base-local.js --simular`:
- **Verificação de segurança do script:** Copia `apps/IAHUB/data/pessoas-homologacao.db` (aberto em `readonly: true`) para um arquivo `teste.sqlite` em `os.tmpdir()` e valida `path.basename(alvo) === 'teste.sqlite' && path.resolve(alvo) !== origem`. Banco original permaneceu intacto.
- **Resultados obtidos (idênticos aos informados pelo Codex):**
  - `empresas`: 5
  - `origens`: 108
  - `importadasAntes`: 15
  - `contasTalk`: 8
  - `chavesTestadas`: 7 (1× `hub-contas` + 2× `talk-*` nas empresas com os produtos ativos)
  - `retornos` (reversões de lote): 5
  - `unificacoes` desfeitas: 2
  - `fichas` criadas/editadas: 5

---

## 15. Desempenho e escalabilidade

### Medições reais (ambiente local, 1 empresa, `central.js` + `previa.js` + `fase2.js` + `better-sqlite3`)

| N (pessoas na empresa) | `Listar` (vazio) | `Confirmar no destino isolado` | `Listar` (após importação) |
| --- | --- | --- | --- |
| 100 | 64,0 ms | 453,8 ms | 35,0 ms |
| 500 | 186,4 ms | 2.053,8 ms | 160,6 ms |
| 1.000 | 203,7 ms | 4.398,2 ms | 501,5 ms |
| 2.000 | 878,3 ms | 7.207,1 ms | 2.531,6 ms |

### Estimativas e gargalos identificados
- **Complexidade quadrática `O(N²)` em `previa.js:49-51`:** Ao dobrar `N` de 1.000 para 2.000, `Listar` após importação cresceu **5,05×** (`501 ms` → `2.531 ms`). Para `10.000` pessoas em uma mesma empresa, a projeção estimada ultrapassa **60 segundos síncronos**, bloqueando totalmente o event loop do Node.js.
- **Complexidade `O(E × N)` em `central.js:116-123`:** A cada `Listar`, itera todos os eventos da empresa fazendo `.find()` no array de pessoas. Com 10.000 eventos e 10.000 pessoas, são 100 milhões de comparações por requisição.
- **Replay completo de `HUB_Evento` (`destino.js:42-50` e `fase2.js:124-179`):** Sem paginação, sem snapshot/materialização e sem índices compostos em `HUB_Evento`.
- **Para 50, 100 e 500 empresas (10k–100k pessoas totais):** Se os dados forem bem particionados por empresa (ex.: 200 pessoas/empresa em 500 empresas = 100k), o gargalo por empresa fica em ~100 ms/requisição, **mas** `fontes.js` carrega e parseia `usuarios.json` inteiro e abre múltiplos arquivos SQLite síncronos a cada chamada, além de `Confirmar` levar >7s a partir de 2.000 pessoas.

---

## 16. Preparação para SQL Server

A estrutura atual **não está preparada** para migração direta para SQL Server. Ajustes necessários antes de expandir:
1. **DDL e sintaxe SQLite-específica (`destino.js:14-35, 55`):**
   - `seq INTEGER PRIMARY KEY` (rowid implícito) → precisa de `INT IDENTITY(1,1) PRIMARY KEY` ou `BIGINT IDENTITY`.
   - `INSERT ... ON CONFLICT(empresa,chave) DO NOTHING` → incompatível com T-SQL (exige `MERGE` ou `IF NOT EXISTS`).
   - Índices filtrados `WHERE estado='preparando'` existem em SQL Server, mas exigem `SET QUOTED_IDENTIFIER ON` e atenção em transações concorrentes.
   - `TEXT` sem tamanho definido impede criação de índices em chaves (`empresa`, `chave`, `alvo`) no SQL Server (`NVARCHAR(100)` / `NVARCHAR(36)`).
2. **Ausência de índices em `HUB_Evento` e `HUB_Origem`:** Falta índice composto `(empresa, tipo, alvo, seq)` para consultas de chaves e histórico sem table scan.
3. **Execução síncrona vs. assíncrona:** `better-sqlite3` é 100% síncrono (`central.js`, `fase2.js`, `destino.js`, `fontes.js`). Drivers SQL Server (`mssql`/`tedious`) são assíncronos (`async/await`). Refatorar todas as funções para `async` agora evitará reescrita total depois.
4. **Materialização e paginação:** Substituir a reconstrução em memória via `SELECT * FROM HUB_Evento` por tabelas materializadas (`HUB_Ficha_Atual`, `HUB_Unificacao`) e paginação server-side no Tabulator (`OFFSET/FETCH`).

---

## 17. Preparação para IA Service (Fase 2.5)

- **Estado atual:** `fontes.js:97-125` já lê `svc_listas_destinatarios`, `consultores` + `tecnicos`, e `platform_identity_roles` (`ia-service/chat-web`).
- **Lacunas bloqueadoras para iniciar a Fase 2.5:**
  1. **Colisão em `previa.js:27`:** `fontes.js` retorna 2 registros separados para o mesmo analista (`platform_identity_roles` e `consultores`), que `previa.js` bloqueia como erro se associados à mesma pessoa.
  2. **Esquema divergente em `fase2.js:15`:** `Papel` lista `['Analista', 'Consultor']` em vez de `['Analista', 'Gestor']`; `ID SoftExpert` é condicional quando na origem é obrigatório; faltam `Situação` (`Liberado`/`Inativo`), `Usuário IAHub` (`usuario_id_iahub`), `Pré-análise`, `Preferências` validadas (`estiloResposta`) e `Grupos` múltiplos (`svc_listas_destinatarios`).
  3. **Integridade de `consultores.id`:** Referenciado por `atendimentos.consultor_id` e `svc_sessoes_externas`. Nunca pode ser recriado/excluído em sincronizações futuras.
  4. **Não-unicidade de `id_softexpert` (v53):** Não pode ser usado para pareamento automático.
  5. **Frontend:** `apps/IA Service/frontend/` (`sidebar.js`, `shell.html`, `home.html`) ainda não consulta a chave 2.5 nem abre `/iahub/pessoas`.

---

## 18. Preparação para IA Command (Fase 2.7)

- **Estado atual:** Produção ativa em 3 empresas (`whatsapp_allowed_numbers`, `whatsapp_numero_modulos`, `protheus_web_user_permissions`, `scheduled_question_recipients`, `protheus_company_tree` Tradicional e Lobo-Guará).
- **Lacunas bloqueadoras para iniciar a Fase 2.7:**
  1. **Modelo incompatível com múltiplos papéis e múltiplos ERPs (`fase2.js:16-19`):** Um mesmo número no Protheus pode ser simultaneamente `Vendedor` (`erp_id`) + `Aprovador` (`cod_aprov_erp`) + `Cliente` (`cod_cliente_erp`), além de ter permissões distintas por `(erp, modulo, papel, codigo_identidade)` em `whatsapp_numero_modulos` (Protheus + SoftExpert). O formulário atual só permite 1 papel.
  2. **Campo `Loja` obrigatório inexistente na origem:** `fase2.js:18` exige `Loja` para `Cliente`, mas `whatsapp_allowed_numbers` não tem coluna de loja (`fontes.js:76`).
  3. **Escopo `Filiais` (`central.js:27-30` vs. `protheus_web_user_permissions`):** `protheus_web_user_permissions` restringe apenas o Chat Web (não o WhatsApp comum) e é sobrescrito pelo sync do Protheus.
  4. **Riscos críticos identificados:**
     - Limpar `erp_tipo` no Protheus causa **ampliação indevida (`sem_restricao` = acesso total)** em `vendedor-seguranca.js:72-73`.
     - Excluir/recriar `whatsapp_allowed_numbers` quebra `JOIN` por `numero_id` nos **agendamentos** (`scheduled_question_recipients`) e grupos (`ON DELETE CASCADE`).
     - Não preservar `wa_lid` bloqueia remetentes `@lid` do WhatsApp (`condicaoIdentidade`).
     - Misturar `erp_id` (Protheus) com `codigo_identidade` (SoftExpert).
     - Em conexões **Lobo-Guará**, perguntas sem menção de filial operam em *fail-open* (`lobo-guara-normalizer.js:67-70`), protegidas hoje apenas por `empresa_iahub_vinculo_id`.
- **Estratégia segura recomendada:** (1) Refatorar `esquema['IA Command']` e `fontes.js`/`previa.js` para suportar múltiplos papéis/ERPs e `wa_lid`; (2) Implementar 2.7 inicialmente apenas como roteamento de menu/atalhos aos editores oficiais (padrão 2.4/2.6), sem escrita direta em `ia-command.db`; (3) Unificar leitores de `whatsapp_numero_modulos` antes de qualquer sincronização; (4) Validar isoladamente nas 3 empresas (Tradicional e Lobo-Guará).

---

## 19. Matriz consolidada de problemas

| ID | Gravidade | Sistema | Fase | Arquivo | Linha / Função | Evidência | Cenário de reprodução | Comportamento esperado | Comportamento encontrado | Impacto | Correção recomendada | Teste de regressão recomendado | Impede avanço? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AUD-01** | **Alta** | IA Talk / IAHub | 2.6 | `apps/IA Talk/frontend/shell.html`, `talk-abas.js` | `shell.html:180-189`, `talk-abas.js:14,69-74` | `shell.html` chama `POST /sessao/empresa` no Talk e recarrega sem atualizar `req.session.empresa_id` no IAHub. | Abrir `/iahub/pessoas` no IA Talk e trocar a empresa pelo seletor do cabeçalho. | `/iahub/pessoas` deveria recarregar na nova empresa selecionada. | `inicio.js:16` detecta divergência de empresa e exibe `"Sessão ou empresa alterada"`, travando a tela. | Quebra a navegação multiempresa dentro do IA Talk quando a aba de Pessoas está aberta. | Sincronizar empresa com o IAHub antes do reload ou passar contexto válido na sessão compartilhada. | Teste Playwright trocando empresa no cabeçalho do Talk com `/iahub/pessoas` aberto. | **Sim (para 2.6)** |
| **AUD-02** | **Alta** | IAHub / Todos | 1 / 2.2 | `apps/IAHUB/backend/pessoas/previa.js` | `previa.js:49-51` (`prever`) | Benchmark real: N=1.000 (`501 ms`) → N=2.000 (`2.531 ms`). | Importar 2.000+ pessoas em uma empresa e chamar `Listar`. | Tempo linear/sublinear via índice hash por nome/telefone. | Loop `O(N²)` síncrono bloqueia o event loop do Node.js. | Indisponibilidade/lentidão severa ao escalar para milhares de pessoas. | Substituir `pessoas.filter(...)` por índice `Map` por nome normalizado e telefone normalizado (`O(N)`). | Benchmark automatizado com 2.000+ pessoas garantindo `< 200 ms` no `Listar`. | **Sim (para escala / SQL Server)** |
| **AUD-03** | **Alta** | IA Service / IA Command | 2.5 / 2.7 | `apps/IAHUB/backend/pessoas/previa.js`, `fase2.js` | `previa.js:27`, `fase2.js:15-19` | `Object.hasOwn(p.sistemas, r.sistema)` gera `totais.Erros++`; `fase2.js` só aceita 1 papel por sistema. | Importar analista do IA Service (`consultores` + `platform_identity_roles`) ou número IA Command com Vendedor + Aprovador + SoftExpert. | Suportar múltiplos vínculos/papéis/ERPs por pessoa e sistema. | Bloqueia projeção na prévia e impede representar papéis simultâneos na ficha. | Impossibilita integrar IA Service (2.5) e IA Command (2.7) sem perda de dados ou bloqueios. | Suportar lista de vínculos/origens por sistema na projeção e múltiplos papéis/ERPs no esquema. | Testes de projeção e edição com múltiplos papéis Protheus + SoftExpert e `consultores` + `chat-web`. | **Sim (Bloqueador 2.5 e 2.7)** |
| **AUD-04** | **Alta** | IA Service | 2.5 | `apps/IAHUB/backend/pessoas/fase2.js`, `fontes.js` | `fase2.js:15`, `fontes.js:97-125` | `esquema['IA Service']` define `Papel: ['Analista','Consultor']` e `ID SoftExpert` condicional. | Abrir ficha na aba IA Service e comparar com `platform-numeros-ia-service.js:24,98`. | Papéis `Analista`/`Gestor`, `ID SoftExpert` obrigatório, `Usuário IAHub`, `Pré-análise`, `Grupos` múltiplos. | Esquema divergente do cadastro real do IA Service. | Risco de corrupção de contrato e perda de campos obrigatórios ao iniciar a Fase 2.5. | Alinhar `esquema['IA Service']` e `fontes.js` ao contrato real de `platform-numeros-ia-service.js`. | Teste de validação dos campos reais do IA Service em `fase2.test.js`. | **Sim (Bloqueador 2.5)** |
| **AUD-05** | **Alta** | IA Command | 2.7 | `apps/IAHUB/backend/pessoas/fase2.js`, `central.js` | `fase2.js:16-19`, `central.js:27-30` | `Loja` exigida para `Cliente` (inexistente na origem); filtro rígido de `Filiais` descarta registros sem Chat Web. | Analisar contrato de `whatsapp_allowed_numbers` e `escopo` parcial em `central.js`. | `Loja` opcional; `Filiais` restrito ao escopo Chat Web; múltiplos papéis e ERPs suportados. | Bloqueia edição de Cliente sem Loja e descarta registros de WhatsApp em escopo restrito. | Risco de perda/bloqueio de permissões operacionais nas 3 empresas em produção. | Modelar IA Command em 4 blocos (WhatsApp/`wa_lid`, Protheus simultâneo, `whatsapp_numero_modulos`, Chat Web). | Testes de contrato com dados espelhados de `whatsapp_allowed_numbers` e `whatsapp_numero_modulos`. | **Sim (Bloqueador 2.7)** |
| **AUD-06** | **Média** | IAHub / IA Administração | 2.4 | `apps/IA Administracao/frontend/administracao.html` | `administracao.html:1835` | `btn = document.getElementById('adm-btn-pessoas')` retorna `null`. | Com `hub-contas` em `Novo`, clicar na aba/botão `Usuários`. | A aba correspondente no cabeçalho deve ficar marcada como ativa. | Nenhuma aba fica marcada com `.active` após o redirecionamento. | Perda de referência visual de navegação na IA Administração. | Criar o botão/aba ou apontar para o identificador real da navegação. | Teste Playwright verificando `.active` na navegação após redirecionamento 2.4. | **Não** |
| **AUD-07** | **Média** | IA Talk | 2.6 | `apps/IA Talk/frontend/js/talk-abas.js` | `talk-abas.js:264-270` | Restauração de `sessionStorage.getItem('talk_abas')` chama `abrir(a.url)` direto. | Abrir `usuarios.html` com chave em `Antigo`, mudar chave para `Novo` e pressionar F5. | Ao restaurar ou reabrir, respeitar o estado atual da chave ou sinalizar atualização. | Reabre a URL antiga gravada em `sessionStorage`, ignorando a chave. | Inconsistência entre a configuração da chave e a tela exibida após F5. | Reavaliar chaves `talk-usuarios`/`talk-setores` ao restaurar abas de administração. | Teste Playwright alterando chave e recarregando a página do shell do Talk. | **Não** |
| **AUD-08** | **Média** | IAHub / Central | 2.x | `apps/IAHUB/backend/pessoas/central.js` | `central.js:145-152` | `fase2.acoes` verifica `!emUso.has(empresa)`, mas não executa `emUso.add`/`delete`. | Requisições concorrentes de `Salvar ficha`/`Unificar pessoas` na mesma empresa. | Trava em memória consistente com as demais ações de escrita (`emUso.add/delete`). | Apenas o lock do SQLite protege a transação; `emUso` fica inconsistente. | Assimetria no controle de concorrência em memória. | Envolver `fase2.acoes` com `emUso.add(empresa)` e `try/finally { emUso.delete(empresa); }`. | Teste unitário verificando bloqueio 409 concorrente em `fase2.acoes`. | **Não** |
| **AUD-09** | **Média** | IAHub / SQLite | 1 / 2.x | `apps/IAHUB/backend/pessoas/destino.js`, `central.js`, `fase2.js` | `destino.js:42-50`, `central.js:116-123` | `estado()` lê todos os eventos com `JSON.parse`; `central.js` cruza `historico × pessoas` (`O(E × N)`). | Acumular milhares de eventos em `HUB_Evento` e chamar `Listar`. | Leitura paginada/materializada e índices em `(empresa, tipo, alvo, seq)`. | Replay completo a cada requisição, sem paginação e com DDL específico de SQLite (`ON CONFLICT`, `ROWID`). | Retrabalho elevado na migração para SQL Server e degradação progressiva com o tempo. | Introduzir projeção materializada, índices compostos e camada assíncrona compatível com T-SQL. | Teste de carga com 5.000+ eventos em `HUB_Evento`. | **Sim (para SQL Server)** |
| **AUD-10** | **Média** | IA Talk | 2.6 | `apps/IAHUB/backend/pessoas/fase2.js`, `apps/IAHUB/frontend/pessoas/tela.js` | `fase2.js:118-121`, `tela.js:475` | `contasTalk` exige `atual.versao === espelho.versao`; `atalhosTalk` só aparece se `secao === 0`. | Editar um usuário no editor oficial do Talk e voltar à ficha no cadastro unificado. | Botão `Administrar no Talk` deve continuar disponível usando vínculo estável (`usuario_id`), e atalhos visíveis nas abas. | Botão individual desaparece até reimportação; atalhos de cabeçalho somem fora da aba Colaboradores. | Fricção operacional e confusão para o administrador. | Validar vínculo por `usuario_id` + `empresa_id` sem invalidar o atalho por mudança de `atualizado_em`. | Teste verificando permanência do botão após alteração de nome/telefone no Talk. | **Não** |
| **AUD-11** | **Média** | IAHub / Proxy local | 2.4 / 2.6 | `scripts/iahub-rotas-locais.cjs` | `iahub-rotas-locais.cjs:36` | Rejeita `[::1]` com HTTP 403, enquanto `rotas.js:30` e `talk-abas.js:245` aceitam `[::1]`. | Acessar o sistema local via `http://[::1]:3050`. | Comportamento uniforme entre proxy local e backend/frontend. | HTTP 403 no proxy local. | Falha em ambientes Windows que resolvem `localhost` para IPv6 `::1`. | Aceitar `::1` e `[::1]:<porta>` no proxy local. | Teste de requisição via `http://[::1]` no proxy local. | **Não** |
| **AUD-12** | **Baixa** | IAHub / Frontend | 2.1 / 2.3 | `apps/IAHUB/frontend/pessoas/tela.css`, `fase2.js` | `tela.css:76-85` | No viewport `390×844`, botões `Antigo`/`Novo` do Tabulator ficam além da largura visível sem dica de rolagem. | Abrir a aba `Chaves` em celular (`390×844`). | Controles de chave acessíveis sem exigir scroll horizontal oculto em tabela larga. | Botões `Antigo`/`Novo` ficam fora da área inicial de 390px. | Usabilidade reduzida em dispositivos móveis. | Adaptar layout da aba `Chaves` em mobile (cards ou colunas prioritárias com `Cadastro` visível). | Teste Playwright em `390×844` validando visibilidade de `.pa-seletor` dentro da viewport. | **Não** |
| **AUD-13** | **Baixa** | IAHub / Frontend | 2.4 | `apps/IAHUB/frontend/pessoas/inicio.js` | `inicio.js:21-25` | Resposta `403` limpa toda a DOM (`raiz.replaceChildren()`) sem botão de recarregar na empresa atual. | Trocar empresa em outra aba e clicar em qualquer ação dentro do iframe já aberto. | Mensagem amigável com ação para reabrir na empresa ativa. | Tela inteira apagada, exigindo fechar e reabrir a aba manualmente. | Experiência abrupta ao usuário multiaba. | Exibir banner com botão "Recarregar na empresa atual" em vez de limpar abruptamente sem ação. | Teste Playwright simulando troca de empresa em outra aba. | **Não** |
| **AUD-14** | **Evolutiva** | IA Talk | 2.6 | `apps/IAHUB/backend/pessoas/fase2.js`, `apps/IA Talk/frontend/js/talk-abas.js` | `fase2.js:9`, `talk-abas.js:187` | `talk-setores` gerencia expediente, menu WhatsApp, SLA e respostas rápidas, não pessoas. | Abrir *Setores e respostas* com a chave em `Novo`. | Manter *Setores e respostas* como rotina operacional própria (ou vincular apenas a aba de membros). | Administrador é desviado para `Pessoas e acessos` para depois clicar em `Setores e respostas`. | Fricção desnecessária sem ganho de governança de identidade. | Avaliar remoção de `talk-setores` do escopo de chaves de Pessoas e acessos (mantendo apenas `talk-usuarios`). | Revisão arquitetural com o produto antes da Fase 2.8/produção. | **Não** |

---

## 20. Plano recomendado de correções e próximos passos

1. **Correções imediatas (antes de ampliar homologação ou iniciar 2.5/2.7):**
   - Corrigir a complexidade `O(N²)` em `previa.js:49-51` usando índices `Map` por nome e telefone normalizados.
   - Corrigir sincronização de empresa no cabeçalho do IA Talk (`shell.html:180-189`) ao recarregar `/iahub/pessoas` (**AUD-01**) e reavaliar chaves na restauração de abas (`talk-abas.js:264-270`, **AUD-07**).
   - Corrigir `#adm-btn-pessoas` em `administracao.html:1835` (**AUD-06**), adicionar `emUso.add/delete` em `central.js:145-152` (**AUD-08**) e alinhar `[::1]` em `iahub-rotas-locais.cjs` (**AUD-11**).
2. **Refatoração preparatória para Fases 2.5 (IA Service) e 2.7 (IA Command):**
   - Permitir múltiplos registros/origens por sistema em `previa.js:27` (ou consolidar na camada de adaptador com rastreabilidade).
   - Refatorar `esquema['IA Service']` e `esquema['IA Command']` em `fase2.js` para refletirem os contratos reais (IA Service com `Analista`/`Gestor`, `ID SoftExpert` obrigatório, `Usuário IAHub`, `Grupos`; IA Command com múltiplos papéis Protheus simultâneos + matriz `whatsapp_numero_modulos` por ERP/módulo, sem `Loja` obrigatória).
   - Garantir preservação de `consultores.id` (IA Service) e `whatsapp_allowed_numbers.id` + `wa_lid` (IA Command) como invariantes obrigatórias antes de qualquer escrita futura.
3. **Preparação para SQL Server e escala:**
   - Introduzir tabelas materializadas para fichas e unificações vigentes, índices compostos em `HUB_Evento`, paginação server-side, e eliminar sintaxe SQLite-específica (`ON CONFLICT`, `ROWID`) preparando interfaces assíncronas.

---

## 21. Veredito final

**Classificação:** **APROVADO COM RESSALVAS** (exclusivamente para laboratório local de homologação com chaves em `Antigo`; **NÃO AUTORIZADO** para iniciar desenvolvimento de 2.5/2.7 sem as correções bloqueadoras da Matriz).

| Pergunta | Resposta |
| --- | --- |
| **A Fase 1 está concluída adequadamente?** | **Sim (com ressalva de desempenho):** funcional para pequenas bases locais, mas com algoritmo `O(N²)` em `previa.js` que exige ajuste antes de bases maiores. |
| **A Fase 2.1 está concluída adequadamente?** | **Sim:** todas as 8 chaves aparecem, iniciam em `Antigo`, sem `Observar`, com bloqueio das 5 pendentes no cliente e no servidor. |
| **A Fase 2.2 está concluída adequadamente?** | **Sim (com ressalva estrutural):** reconciliação e reversão em pilha funcionam bem para fichas unitárias, mas `previa.js` bloqueia múltiplos registros do mesmo sistema na projeção. |
| **A Fase 2.3 está concluída adequadamente?** | **Parcialmente / Com ressalvas:** validações básicas e condicionais funcionam, mas os esquemas de `IA Service` e `IA Command` em `fase2.js` estão incorretos/incompletos frente aos sistemas reais. |
| **A Fase 2.4 está completa ou parcial?** | **Parcial:** realiza apenas redirecionamento do menu e atalho ao modal oficial; não substitui nem sincroniza `usuarios.json`/`permissoes.json`. |
| **A Fase 2.6 está completa ou parcial?** | **Parcial:** realiza entrada pelo menu e atalhos ao editor oficial sem afetar o WhatsApp/filas, mas possui falha na troca de empresa pelo cabeçalho do Talk e restauração de abas. |
| **Podemos utilizar o ambiente com todas as chaves em Antigo?** | **Sim:** em produção a rotina fica desabilitada; localmente, o fallback preserva as telas originais. |
| **Podemos habilitar Novo no IAHub em homologação?** | **Com ressalvas:** apenas para testes de navegação/equipe, ciente de que não altera contas operacionais e possui o bug visual de aba ativa (`#adm-btn-pessoas`). |
| **Podemos habilitar Novo no IA Talk em homologação?** | **Com ressalvas:** não afeta atendimentos, mas exige correção da troca de empresa no cabeçalho (`AUD-01`) para uso contínuo em homologação. |
| **Podemos iniciar o desenvolvimento do IA Service?** | **Não (aguardar correções AUD-03 e AUD-04):** é necessário corrigir a colisão `consultores` + `chat-web` no `previa.js` e alinhar o esquema de `fase2.js` antes de codificar a Fase 2.5. |
| **Podemos iniciar o desenvolvimento do IA Command?** | **Não (bloqueado por AUD-03 e AUD-05):** o modelo atual de ficha única/papel único é incompatível com a produção do IA Command nas 3 empresas (Protheus + SoftExpert + agendamentos). |
| **A arquitetura está preparada para SQL Server?** | **Não:** depende de `better-sqlite3` síncrono, replay completo de eventos JSON sem materialização/paginação, ausência de índices em `HUB_Evento` e sintaxe SQLite (`ON CONFLICT`, `ROWID`). |
| **Existem problemas que precisam ser corrigidos imediatamente?** | **Sim:** `AUD-01` (quebra na troca de empresa no Talk), `AUD-02` (`O(N²)` em `previa.js`), `AUD-03`/`AUD-04`/`AUD-05` (incompatibilidades de modelo antes de 2.5 e 2.7). |
| **Existe algum risco que o Codex não identificou?** | **Sim:** (1) `O(N²)` + `O(E × N)` degradando rapidamente acima de 1.000–2.000 pessoas; (2) quebra de `/iahub/pessoas` ao trocar empresa no cabeçalho do Talk (`AUD-01`); (3) colisão entre `consultores` e `platform_identity_roles` no `previa.js` impedindo unificação/projeção do IA Service (`AUD-03`); (4) risco de `erp_tipo` vazio virar `sem_restricao` no Protheus e quebra de `numero_id` nos agendamentos do IA Command; (5) `#adm-btn-pessoas` inexistente (`AUD-06`). |
| **Você manteria a arquitetura adotada?** | **Parcialmente:** manteria o isolamento multiempresa, a trilha de auditoria e o padrão de entrada gradual por chaves; **reformularia** o replay puro em memória (adotando tabelas materializadas + paginação + interface assíncrona para SQL Server) e o modelo de 1 bloco plano por sistema (suportando múltiplos vínculos/papéis por pessoa). |
