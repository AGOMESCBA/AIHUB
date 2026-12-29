# Reauditoria Técnica Independente V2 — Cadastro Unificado de Pessoas e Acessos (IAHub)

**Auditor:** Antigravity (Arquiteto de Software Sênior / Auditor Técnico Independente)  
**Data:** 28/12/2026  
**Repositório:** `c:\Apps\iahub`  
**HEAD avaliado:** `a9b32a3e734bc59371616bd7f39983e8cfc77771` (incluindo arquivos modificados e novos não versionados no working tree)  
**Documentos base:** `docs/AUDITORIA-INDEPENDENTE-ANTIGRAVITY-PESSOAS-ACESSOS.md` e `docs/REVISAO-PESSOAS-POS-ANTIGRAVITY.md`

---

## 1. Resumo Executivo da Reauditoria

As correções aplicadas pelo Codex resolveram de forma satisfatória os problemas de navegação, proxy local, concorrência de ações e responsividade da Etapa 2.1–2.4/2.6 (**AUD-06**, **AUD-08**, **AUD-11**, **AUD-12**, **AUD-13** totalmente validados; **AUD-01**, **AUD-02**, **AUD-07**, **AUD-10** corrigidos com riscos residuais).

Entretanto, **os bloqueadores para iniciar as fases 2.5 (IA Service) e 2.7 (IA Command) NÃO foram completamente eliminados**:
- Em **AUD-03**, a unificação de duas fichas do mesmo sistema ainda **sobrescreve silenciosamente** `a.sistemas` e `a.resumo` (`backend/pessoas/fase2.js:206-207`), e alterações de nome/telefone na reimportação ainda descartam silenciosamente a ficha local editada (`fase2.js:177-180, 270-275`).
- Em **AUD-04 (IA Service)**, o esquema local não inclui `Consultor` como papel editável, obriga `ID SoftExpert` mesmo para consultores sem ID, não valida acesso ao `ia-service` nem unicidade de `Usuário IAHub`, e trata `Grupos` como texto livre.
- Em **AUD-05 (IA Command)**, há **risco crítico de escalação de privilégio** caso o modelo local seja sincronizado no futuro: `fase2.js` permite `Gestor` em um módulo e `Vendedor` em outro, quando no Protheus real `erp_tipo='gestor'` concede **acesso irrestrito** em todos os módulos (`vendedor-seguranca.js:58`). Além disso, faltam `empresas_permitidas_json`, `wa_lid` na edição, e preservação explícita de `numero_id`.
- Em **AUD-09 (SQL Server)**, o cache de eventos (`destino.js:43-53`) reduziu leituras repetidas, mas a dependência de replay em memória, `better-sqlite3` síncrono e DDL SQLite permanece como dívida estrutural antes de migrar para SQL Server.

---

## 2. Matriz Comparativa dos 14 Apontamentos Originais

| ID | Apontamento | Classificação V2 | Síntese da Verificação Independente |
| --- | --- | --- | --- |
| **AUD-01** | Sincronização multiempresa no cabeçalho do IA Talk | **CORRIGIDO COM RISCO RESIDUAL** | `shell.html:180-210` sincroniza Talk + IAHub, trava cliques (`btn.disabled`), reverte em falha e recarrega se a reversão falhar. Risco residual: só testado com 2 empresas simuladas e depende de compensação em duas sessões distintas sobre rede local. |
| **AUD-02** | Desempenho `O(N²)` da reconciliação | **CORRIGIDO COM RISCO RESIDUAL** | Reproduzido `medir-listagem.js`: 1.000 pessoas = `50 ms` (antes `692 ms`); 2.000 pessoas = `103 ms` (antes `2.351 ms`); 10.000 pessoas distintas = `908 ms` (`Heap 212 MB`). **Risco residual confirmado:** para grupos grandes de homônimos ou telefone compartilhado, `previa.js:76-84` continua `O(K²)` (`1.000` homônimos = `1.272 ms` e `999.000` pares no payload); `Confirmar` de `10.000` pessoas levou `30.035 ms`. |
| **AUD-03** | Múltiplos vínculos no mesmo sistema | **PARCIALMENTE CORRIGIDO** | `previa.js:42-55` passou a agrupar múltiplas origens com prova explícita, e `fase2.js:36` tornou `IA Command` e `IA Service` repetíveis localmente. **Falha mantida:** unificar manualmente duas fichas do mesmo sistema em `fase2.js:206-207` sobrescreve silenciosamente `sistemas[s]` e `resumo[s]`; mudança de titular na origem descarta edições locais (`fase2.js:177-180`). |
| **AUD-04** | Preparação e esquema do IA Service (2.5) | **PARCIALMENTE CORRIGIDO** | Ajustou `Analista`/`Gestor`, `Pré-análise`, `Preferências` e `ID SoftExpert`. **Lacunas mantidas:** não permite editar `Consultor` puro, obriga `ID SoftExpert` para quem não tem `Chat web`, não valida `hasUserSystem`/unicidade de `Usuário IAHub`, e mantém `Grupos` como texto livre. |
| **AUD-05** | Preparação e esquema do IA Command (2.7) | **PARCIALMENTE CORRIGIDO** | Adicionou matriz por ERP/módulo, códigos simultâneos, `Loja` opcional e indicador de `wa_lid` na leitura. **Riscos mantidos:** permite `Gestor` + `Vendedor` por módulo (escalação para `erp_tipo='gestor'` irrestrito), códigos Protheus divergentes por módulo, `Código da identidade` obrigatório para `Gestor` SoftExpert, ausência de `empresas_permitidas_json` e `numero_id`. |
| **AUD-06** | Botão `#adm-btn-pessoas` na IA Administração | **CORRIGIDO E VALIDADO** | Botão `#adm-btn-pessoas` presente (`administracao.html:466`), controlado por `habilitarPessoasLocal`, com proteção contra clique concorrente (`admSequenciaAba`) e limpeza de `iframe.src` ao sair da aba. |
| **AUD-07** | Restauração de abas após F5 ignorava chaves | **CORRIGIDO COM RISCO RESIDUAL** | `talk-abas.js:236-255` reavalia chaves das rotinas do menu ao restaurar `sessionStorage`. Risco residual (`talk-abas.js:240`): abas abertas diretamente com `oficial: true` ignoram a checagem de `rotinas` na nova empresa após F5 (embora o backend do Talk barre os dados). |
| **AUD-08** | Trava `emUso` em `fase2.acoes` | **CORRIGIDO E VALIDADO** | `central.js:145-160` envolve `fase2.acoes` com `emUso.add(empresa)` e `try/finally { emUso.delete(empresa); }`, além de `db.atomico()` e `referencia`. |
| **AUD-09** | Replay completo de eventos e SQL Server | **PARCIALMENTE CORRIGIDO** | `destino.js:43-53` adicionou leitura incremental (`seq > ultimo`) e cache LRU (8 empresas, até 10k eventos), e `fase2.js` indexou buscas em memória. Contudo, persistem `better-sqlite3` síncrono, replay em memória da projeção, `ON CONFLICT` / `ROWID` SQLite e ausência de paginação. |
| **AUD-10** | Identificação de usuários do Talk (`contasTalk`) | **CORRIGIDO E VALIDADO** | `fontes.js:111` exporta `usuarioTalk`; `central.js:52-53` preserva no espelho; `fase2.js:157-175` compara por `usuarioTalk` sem invalidar o atalho quando `atualizado_em` muda (com fallback seguro de versão para espelhos antigos). |
| **AUD-11** | Bloqueio de IPv6 `[::1]` no proxy local | **CORRIGIDO E VALIDADO** | `scripts/iahub-rotas-locais.cjs:34-40` aceita `::1` e `[::1]:<porta>`, preserva `[::1]` no destino e rejeita `Forwarded`/`X-Forwarded-For` com 403. |
| **AUD-12** | Responsividade do seletor `Chaves` em 390 px | **CORRIGIDO E VALIDADO** | Testado em Playwright `390×844`: seletor `Antigo`/`Novo` aparece em `selLeft: 184 px`, `selRight: 309.7 px`, `overflowX: 0`. |
| **AUD-13** | Recuperação de sessão após erro 403 no iframe | **CORRIGIDO E VALIDADO** | `inicio.js:11-33` substitui o conteúdo por mensagem clara e botão `'Recarregar na empresa atual'` (`location.reload()`), sem conceder acesso indevido. |
| **AUD-14** | Chave `Setores e respostas` (`talk-setores`) | **NÃO CORRIGIDO (Decisão Pendente)** | Mantida em `Antigo` por padrão; decisão de produto pendente. **Recomendação arquitetural:** retirar `talk-setores` do cadastro unificado de pessoas, mantendo-a apenas no IA Talk. |

---

## 3. Novos Problemas Identificados (`NOVO-01` a `NOVO-07`)

| ID | Gravidade | Sistema / Fase | Arquivo e Linha | Evidência e Impacto | Reprodução Mínima | Correção Recomendada |
| --- | --- | --- | --- | --- | --- | --- |
| **NOVO-01** | **Alta** | IA Command (2.7) | `apps/IAHUB/backend/pessoas/fase2.js:25, 97-99` | Permite cadastrar `Vendedor` (restrito) em um módulo e `Gestor` (irrestrito) em outro na mesma ficha. No Protheus (`vendedor-seguranca.js:58`), `erp_tipo='gestor'` é único por número/empresa e libera **acesso irrestrito a tudo**. | Na aba `IA Command`, adicionar 1 linha com `Papel=Vendedor` (módulo `faturamento`) e 2ª linha com `Papel=Gestor` (módulo `compras`). | Separar o nível de `Identidade WhatsApp / Tipo Protheus` (`usuario` vs `gestor`, único por pessoa/empresa) da matriz de módulos por ERP. |
| **NOVO-02** | **Alta** | IA Command (2.7) | `apps/IAHUB/backend/pessoas/fase2.js:26-28, 97-99` | Permite informar códigos Protheus diferentes por módulo (`erp_id`, `cod_aprov_erp`, `cod_cliente_erp`), embora `whatsapp_allowed_numbers` armazene apenas 1 coluna de cada por número/empresa. | Adicionar duas linhas Protheus na aba `IA Command` com `Código do vendedor = 001` e `002`. | Mover `erp_id`, `cod_aprov_erp` e `cod_cliente_erp` para o bloco único Protheus do número na empresa. |
| **NOVO-03** | **Alta** | IAHub / Múltiplos Vínculos (2.2/2.3) | `apps/IAHUB/backend/pessoas/fase2.js:206-207` | Na unificação manual (`a.sistemas = {...b.sistemas, ...a.sistemas}; a.resumo = {...b.resumo, ...a.resumo}`), unir duas fichas do mesmo sistema sobrescreve os campos e o resumo de `b` pelos de `a`. Reproduzido: `Consultor` + `Analista` exibiu apenas `Consultor` em `resumo['IA Service']`. | Importar `consultores` + `chat-web` sem `provas` prévias e executar `Unificar pessoas`. | Aplicar a mesma mesclagem de `previa.js:42-55` (prefixar grupos por origem e concatenar resumos com ` · `). |
| **NOVO-04** | **Média** | IAHub / Reimportação (2.3) | `apps/IAHUB/backend/pessoas/fase2.js:161, 177-180, 270-275` | Quando a origem muda `nome` ou `telefone`, `baseIdentidade` muda e `projetar()` ignora a ficha salva anterior (`email` e `vinculos` somem da edição; vínculos de outros sistemas são perdidos ao salvar). Reproduzido em teste. | Editar `email`/`vinculos` de ficha importada, alterar `nome` na origem e reimportar. | Exibir os dados locais anteriores na tela de revisão com opção de reaplicar/mesclar em vez de descartar silenciosamente. |
| **NOVO-05** | **Média** | IAHub / Desempenho (1/2.2) | `apps/IAHUB/backend/pessoas/previa.js:76-84` | Apesar da indexação `Map`, grupos de homônimos ou telefone compartilhado ainda geram `O(K²)` pares no payload: `1.000` homônimos geraram `999.000` objetos `pares` em `1.272 ms` (`219 MB` heap). | Importar 1.000 registros com o mesmo nome (`Maria Silva`). | Limitar pares pré-calculados por grupo/página ou calcular sob demanda na aba `Conferência`. |
| **NOVO-06** | **Média** | IA Command (2.7) | `apps/IAHUB/backend/pessoas/fase2.js:29-32` | `Código da identidade` é exigido até para `Gestor` no SoftExpert (divergindo de `identidade-dinamica-seguranca.js:41`), falta `empresas_permitidas_json`, e `Chat web`/`Filiais` ficam repetidos por módulo em vez de únicos por empresa. | Selecionar `ERP=SoftExpert`, `Papel=Gestor` e deixar `Código da identidade` vazio → bloqueia indevidamente. | Tornar `Código da identidade` opcional para `Gestor` no SoftExpert e mover `Chat web`/`Empresas`/`Filiais` para bloco único da empresa. |
| **NOVO-07** | **Baixa** | IA Talk (2.6) | `apps/IA Talk/frontend/js/talk-abas.js:240` | Na restauração pós-F5 (`restaurar`), `if (a.oficial || ...)` retorna antes de checar `window._talkSessao.rotinas?.includes(id)`. Se o usuário trocar para empresa onde não tem a rotina e der F5, a aba oficial ainda é restaurada (backend bloqueia dados). | Abrir editor oficial, trocar para empresa sem a rotina no cabeçalho e recarregar (F5). | Validar `rotinas?.includes(id)` também para `a.oficial` na restauração. |

---

## 4. Análise Detalhada dos Pontos Críticos

### 4.1. AUD-02 — Desempenho, Homônimos, Cache e Event Loop
- **Reprodução de `medir-listagem.js`:**
  - `1.000` pessoas distintas: `[50, 43, 88] ms` — mediana **`50 ms`** (antes: `692 ms`).
  - `2.000` pessoas distintas: `[164, 103, 103] ms` — mediana **`103 ms`** (antes: `2.351 ms`).
- **Stress independente (pessoas distintas):**
  - `5.000` pessoas: `Listar_vazio=230 ms`, `Confirmar=20.716 ms`, `Listar_importado=361 ms`, `Heap=73 MB`.
  - `10.000` pessoas: `Listar_vazio=329 ms`, `Confirmar=30.035 ms`, `Listar_importado=908 ms`, `Heap=212 MB`.
  - `Confirmar` faz transações síncronas em lotes de 4 pessoas (`destino.js:110`), bloqueando o event loop por ~20–30s em grandes cargas iniciais.
- **Stress independente (homônimos e telefone compartilhado):**
  - `500` homônimos: `prever=245 ms`, `249.500` pares, `Heap=45 MB`.
  - `1.000` homônimos: `prever=1.272 ms`, `999.000` pares, `Heap=219 MB`.
  - `500` telefones compartilhados: `prever=253 ms`, `249.500` pares, `Heap=284 MB`.
- **Cache de eventos (`destino.js:43-53`):** Limitado a 8 empresas e `<= 10.000` eventos por empresa; só grava fora de transação (`!db.inTransaction`) e é limpo em `reabrir()`. Não há risco de vazamento entre empresas nem de rollback sujar o cache, mas `Confirmar` em outra instância/processo no mesmo SQLite não invalidaria o cache em memória (aceitável apenas em processo único local).

### 4.2. AUD-09 e Preparação para SQL Server
O ajuste parcial em `AUD-09` (leitura incremental por `seq` + `Map` em `fase2.js`) **não impede** homologar 2.4/2.6 nem desenvolver 2.5/2.7 **no SQLite local**, mas **exige refatoração antes da migração para SQL Server**:
- `better-sqlite3` é síncrono; drivers SQL Server (`mssql`) são assíncronos.
- `HUB_Pessoa` (`ON CONFLICT DO NOTHING`), `HUB_Evento.seq` (rowid implícito) e índices filtrados exigem DDL T-SQL dedicado.
- Reconstruir todas as fichas e histórico completo a cada `Listar` gerará tráfego e latência proibitivos em SQL Server remoto. Recomenda-se materializar `HUB_Ficha_Atual` e adotar paginação server-side antes de migrar.

### 4.3. Recomendação para AUD-14 (`Setores e respostas`)
**Retirar `talk-setores` do cadastro unificado de Pessoas e acessos.** `setores.html` é uma tela operacional de atendimento (horários de expediente, menu de triagem WhatsApp, SLA, pesquisa de satisfação, respostas rápidas `/`). Apenas o vínculo de atendentes (`setor_membros`) diz respeito a pessoas e já é gerenciado adequadamente nos editores do IA Talk.

### 4.4. Suítes de Testes e Regressões
- `apps/IAHUB/tests/pessoas/*.test.js` (excluindo `shell.test.js`): **34/34 aprovados** (62,8 s).
- `apps/IAHUB/tests/pessoas/shell.test.js` (diretório temporário isolado): **1/1 aprovado** (20,1 s).
- Suíte do IA Talk (7 arquivos): **39/39 aprovados** (67,9 s).
- Total: **74/74 aprovados**, com bloqueio de rede e agendamentos ativos.
- **Regressão:** Com todas as chaves em `Antigo`, não foi detectada nenhuma regressão em login, cadastro antigo de usuários, permissões, seleção de empresa, atendimento WhatsApp, filas, Central de APIs, IA Service ou IA Command.

---

## 5. Veredito Executivo Final

| Pergunta | Resposta obrigatória |
| --- | --- |
| **Os cinco bloqueadores originais foram resolvidos?** | **PARCIAL** |
| **O IAHub permanece seguro em Antigo?** | **SIM** |
| **O IA Talk permanece seguro em Antigo?** | **SIM** |
| **Podemos homologar o IAHub em Novo?** | **SIM** |
| **Podemos homologar o IA Talk em Novo?** | **SIM** |
| **Podemos iniciar o desenvolvimento da Fase 2.5 — IA Service?** | **NÃO** |
| **Podemos iniciar o desenvolvimento da Fase 2.7 — IA Command?** | **NÃO** |
| **Precisamos resolver o AUD-09 imediatamente?** | **NÃO** *(obrigatório apenas antes da migração para SQL Server)* |
| **Existem novos bloqueadores?** | **SIM** *(NOVO-01, NOVO-02 e NOVO-03 para as fases 2.5/2.7)* |
| **A arquitetura atual deve ser mantida?** | **PARCIAL** *(manter isolamento/chaves; ajustar modelo de vínculos múltiplos e materializar antes do SQL Server)* |

### Ordem Mais Segura para as Próximas Entregas
1. **Homologar 2.4 (IAHub) e 2.6 (IA Talk) localmente** com as correções já validadas (retirando `talk-setores` conforme recomendação de AUD-14).
2. **Corrigir `NOVO-03` e `NOVO-04`** (preservação de múltiplos vínculos do mesmo sistema na unificação manual e reaplicação de edições locais pós-reimportação).
3. **Ajustar esquema da Fase 2 para IA Service (`AUD-04`)** — incluir `Consultor`, `ID SoftExpert` condicional, validação real de `Usuário IAHub` e `Grupos` por catálogo — e só então iniciar o desenvolvimento da **Fase 2.5**.
4. **Refatorar esquema da Fase 2 para IA Command (`AUD-05`, `NOVO-01`, `NOVO-02`, `NOVO-06`)** — separando `erp_tipo` / códigos Protheus / `Chat web` / `Filiais` / `Empresas` da matriz por módulo e garantindo preservação de `numero_id` e `wa_lid` — antes de iniciar a **Fase 2.7**.
5. **Resolver `AUD-09` e `NOVO-05`** (materialização de projeções, paginação server-side e camada assíncrona) como pré-requisito da migração para **SQL Server**.
