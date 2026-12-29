# Auditoria Independente — IAHub Pessoas e Acessos (Etapas 2.5 a 2.8)

**Auditor:** Antigravity (Arquiteto de Software Sênior / Auditor Técnico Independente)  
**Data:** 28/12/2026  
**Repositório:** `c:\Apps\iahub`  
**HEAD avaliado:** `fd0d3ae9c3151d2d3c16f5f892b5ba340f533d16` (incluindo arquivos modificados e novos não versionados no working tree)  
**Isolamento utilizado:** `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`, `NODE_OPTIONS=--require=C:/Apps/iahub-central-claude/tests/apoio/bloqueio-rede.js`, loopback exclusivo e cópias descartáveis em `%TEMP%`.

---

## 1. Resumo Executivo e Decisões Separadas

A implementação das etapas **2.5 a 2.8** resolveu os bloqueadores estruturais das rodadas anteriores (`NOVO-01` a `NOVO-07` e `AUD-03`/`04`/`05`/`08`/`10`/`12`/`14`) no âmbito do **laboratório local de homologação (navegação + cadastro isolado)**. Não há alteração de contas operacionais, autenticação, bancos de produção ou regras do IA-OWNER a partir da ficha central.

| Decisão | Veredito | Bloqueadores / Condições |
| --- | --- | --- |
| **Manter todas as chaves em `Antigo`** | **APROVADO** | Em produção a rota fica desabilitada (`404`); localmente o fallback abre as telas oficiais sem alterar dados operacionais. |
| **Homologar `Novo` no IAHub (2.4)** | **APROVADO** | Apto para homologação local controlada (entrada + atalho ao modal oficial). |
| **Homologar `Novo` no IA Service (2.5)** | **APROVADO** | Apto para homologação local controlada (`Números Autorizados` + atalho adicional `Consultores e SoftExpert`). |
| **Homologar `Novo` no IA Talk (2.6)** | **APROVADO COM RESSALVA** | `talk-setores` foi removido corretamente, mas há achado de baixo impacto no F5 gravando `Uso da rotina` (`ACH-01`) e dependência de compensação na troca de empresa. |
| **Homologar `Novo` no IA Command (2.7)** | **APROVADO COM RESSALVA** | Apto para homologação local controlada (navegação + espelho/ficha isolada), observando o bug de clique rápido em rotinas não controladas (`ACH-02`) e sem gravação operacional. |
| **Iniciar gravação operacional (sincronização automática)** | **REPROVADO / BLOQUEADO** | Exige definição de escrita transacional nos bancos oficiais, preservação garantida de `numero_id`, `wa_lid` e `consultores.id`, além de validação dedicada em ambientes `TRADICIONAL` e `LOBO_GUARA`. |
| **Publicar / Empacotar** | **REPROVADO / BLOQUEADO** | Arquivos novos (`fase2.js`, `pessoas-navegacao.js`, `pessoas-service.js`, `pessoas-command.js`, etc.) ainda estão *untracked* (`??`) fora do `HEAD` (`deploy/0-gerar-pacote.ps1` empacota apenas o último commit) e funcionalidade é exclusiva de homologação local. |
| **Migrar para SQL Server** | **REPROVADO / BLOQUEADO** | Bloqueado por `AUD-09`: `better-sqlite3` síncrono, replay completo de eventos em memória, ausência de paginação server-side e DDL/DML específicos do SQLite. |

---

## 2. Fluxo Ponta a Ponta e Empacotamento

1. **Entrada e Navegação Compartilhada:**
   - **IAHub / IA Administração (`administracao.html:1821-1882, 3989-4006`):** `habilitarPessoasLocal()` verifica `GET /api/iahub/pessoas`; ao abrir `Usuários`, consulta `POST /api/iahub/pessoas` (`Abrir usuários`) e abre `/iahub/pessoas` em `#adm-tab-pessoas` quando `hub-contas === 'novo'`, preservando retorno via `admContasOficiais`.
   - **IA Service (`pessoas-service.js`, `shell.html`, `tab-manager.js`) e IA Command (`pessoas-command.js`, `shell.html`, `tab-manager.js`):** utilizam `packages/ui/frontend/js/pessoas-navegacao.js`. Em `Novo`, `extra` (`service-consultores` e `command-modulos`) é injetado no menu lateral e removido automaticamente ao voltar para `Antigo`.
   - **IA Talk (`talk-abas.js`, `shell.html`):** controla exclusivamente `talk-usuarios`; `talk-setores` foi removido da central e restaurado para `/app/ia-talk/setores.html` caso conste em abas salvas.
   - **Backend (`index.js:641, 650` → `rotas.js` → `central.js` → `fase2.js` → `previa.js` → `destino.js` / `fontes.js`):** todas as APIs exigem `127.0.0.1`/`::1`, `Origin` exato, `X-IAHub-Pessoas: 1`, sessão autenticada `admin`, `!trocar_senha` e produto ativo em `systems.json` + `company_systems.json`.
2. **Empacotamento (`deploy/0-gerar-pacote.ps1:65-67, 108-115` e `apps/registry.js`):**
   - `0-gerar-pacote.ps1` usa `git archive $commitFull` (`HEAD`). Portanto, novos arquivos entram no pacote **somente após commitados**. Atualmente estão *untracked* (`??`): `pessoas-navegacao.js`, `pessoas-service.js`, `pessoas-command.js`, `backend/pessoas/fase2.js`, `frontend/pessoas/fase2.js`, `command-origem.test.js`, `medir-listagem.js`, etc.

---

## 3. Sete Chaves, Segurança e Isolamento de Sessão

- **7 chaves independentes (`backend/pessoas/fase2.js:5-13, 121-122`):** `hub-contas` (2.4), `service-numeros` (2.5), `service-consultores` (2.5), `talk-usuarios` (2.6), `command-numeros` (2.7), `command-modulos` (2.7), `command-empresas` (2.7). Não há opção `Observar`. Todas iniciam em `Antigo`.
- **Diferenciação no histórico (`central.js:72-92`, `fase2.js:125-132`, `destino.js:63`):**
  - `Consultar rotina...` (`registrar=false`) apenas lê a chave sem gravar evento.
  - `Abrir rotina...` (`registrar=true`) grava evento `'Uso da rotina'`, que é ignorado no cálculo de `estado.versao` (não invalida edições abertas).
  - `Alterar chave` grava `'Alterar chave'` e incrementa `estado.versao`, invalidando referências obsoletas com HTTP `409`.
- **Perda de autorização entre abertura e gravação (testado em simulação própria):** sessão abre `/api/iahub/pessoas` (`200`), perde `role='admin'` antes de gravar, e o servidor rejeita `Alterar chave` com **HTTP `403`** (`rotas.js:54, 57`).
- **Produto indisponível (`fontes.js:161-174`, `fase2.js:138-139, 274`):** sistema fora de `company_systems.json` ou com falha de leitura mantém `modo='antigo'`, bloqueia `Alterar chave` (`409`), bloqueia confirmação de lote (`previa.bloqueado`) e preserva espelhos/vínculos locais ocultos até reativação.

---

## 4. Avaliação por Produto (2.5, 2.6 e 2.7) e Contratos ERP

### 4.1. IA Service (2.5)
- **Mapeamento:** `service-numeros` (`Números Autorizados`, editor original em `Antigo`) e `service-consultores` (`Consultores e SoftExpert`, atalho adicional em `Novo` que desaparece ao voltar para `Antigo` via `link.remove()`).
- **Contratos e validações:** aceita `Analista`, `Gestor` e `Consultor`; exige `ID SoftExpert` quando `Chat web === 'Ativo'` e bloqueia `Consultor` com `Chat web === 'Ativo'`; valida `Grupos` contra `svc_listas_destinatarios` ativo e `Usuário IAHub` contra `catalogoService` (único na empresa).
- **Consultor + Analista:** `fontes.js:128-156` lê `consultores` e `platform_identity_roles` como origens distintas; com prova explícita ou unificação (`fase2.js:244-257`), ambos os vínculos e papéis são preservados sem sobrescrita.
- **Mudança de titular e recuperação:** alteração de `nome`/`telefone` na origem preserva os dados locais anteriores em `p.fichaAnterior` e exige decisão explícita (`reaplicar` ou `descartar` em `fase2.js:323-326`).

### 4.2. IA Talk (2.6)
- Apenas `talk-usuarios` (`Usuários e papéis`) integra a central; `talk-setores` permanece no IA Talk.
- Entrada por telefone (`origem === 'telefone'`) continua estritamente isolada (`papeis.js:54`, `sessoes.js:64`) sem consultar `/api/iahub/pessoas`.
- `Setores` é obrigatório apenas quando `Papel === 'Atendente'`.
- Restauração pós-F5 (`talk-abas.js:215-221`) valida `rotinas.includes(id)` antes de manter abas `oficial: true`, e troca negada no cabeçalho executa rollback para a empresa anterior (`shell.html:161-177`).
- Vínculo desatualizado no Talk oculta `Administrar no Talk · <nome>` e exibe aviso para reimportar (`fase2.js:161-171`).

### 4.3. IA Command (2.7) e Contratos ERP
- **Combinações:** as 3 chaves (`command-numeros`, `command-modulos`, `command-empresas`) operam de forma independente (`2 × 2 × 2 = 8` combinações). `command-modulos` usa o editor oficial de números (`admin-numeros-whatsapp.html`), e `command-empresas` usa `admin-protheus-web-users.html`.
- **Perfil único Protheus e papéis simultâneos:** `fase2.js:103-113` impõe `Tipo Protheus` único (`Gestor` vs `Restrito`) e códigos únicos (`Código do vendedor`, `Código do aprovador`, `Cliente`, `Loja` opcional, `Empresas`, `Filiais`) por número na empresa, permitindo múltiplos módulos e papéis simultâneos (`Vendedor`, `Aprovador`, `Cliente`) sem misturar `Gestor` com perfil restrito.
- **Separação de camadas:**
  - **Espelho:** leitura `readonly` de `whatsapp_allowed_numbers`, `whatsapp_numero_modulos`, `protheus_web_user_permissions`, `scheduled_question_recipients` (`fontes.js:55-86`). `wa_lid` é exposto apenas como indicador booleano `Sim`/`Não` (`Vínculo LID`), sem vazar o identificador bruto (verificado em `command-origem.test.js` com `lid-sintetico-privado`).
  - **Proposta / Ficha local:** gravada apenas em `pessoas-homologacao.db` (`HUB_Evento`).
  - **Gravação oficial:** permanece exclusiva dos editores oficiais (`admin-routes.js`).
  - **Controle efetivo no ERP:** aplicado pelos guards (`vendedor-seguranca.js`, `identidade-dinamica-seguranca.js`, `channel-store.condicaoIdentidade`) e normalizadores (`lobo-guara-normalizer.js` para `TRADICIONAL` vs `LOBO_GUARA` via `X2_MODO`/`X2_MODOEMP`).

---

## 5. Testes Executados, Simulações e Auditoria Visual

Todas as execuções ocorreram com `IA_SERVICE_BLOQUEAR_TDN=1`, `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` e `bloqueio-rede.js`:

| Suíte / Ferramenta | Resultado | Duração | Observações |
| --- | --- | --- | --- |
| `apps/IAHUB/tests/pessoas/*.test.js` (exceto `shell.test.js`) | **40/40 aprovados** | 50,7 s | 0 falhas, 0 ignorados |
| `apps/IAHUB/tests/pessoas/shell.test.js` (dir `%TEMP%`) | **1/1 aprovado** | 18,1 s | Desktop OK e Celular OK |
| `simular-base-local.js --simular` (cópia descartável) | **OK** | < 5 s | 5 empresas, 108 origens, 46 números Command, 5 perfis Command, 15 importadas antes, 8 contas Talk, 31 chaves testadas, 5 retornos, 2 unificações, 5 fichas |
| `medir-listagem.js` | **OK** | ~3 s | `1.000` pessoas: mediana `45 ms` (`confirmacaoMs: 409`); `2.000` pessoas: mediana `141 ms` (`confirmacaoMs: 770`) |
| `medir-listagem.js --stress` | **OK** | ~12 s | `10.000` distintas: mediana `769 ms` (`confirmacaoMs: 6.601`); `1.000` denso/homônimos: mediana `88 ms` (`confirmacaoMs: 371`) |
| IA Service (`numeros-autorizados*`, `listas-numeros-ui`, `conexao-servidor-ui`) | **7/7 aprovados** | 20,3 s | Inclui `142` verificações de UI em 15 layouts |
| IA Talk (`empresa-aba`, `c12`, `x1`, `g14`, `g3`, `grades-principais`) | **39/39 aprovados** | 59,8 s | 0 falhas |
| IA Command (`*-seguranca-vendedor.test.js` em cópia `%TEMP%`) | **5/5 arquivos (46 asserções)** | 2,1 s | Executado em diretório isolado com `data/` descartável |
| Auditoria Visual Playwright (`1440×900` e `390×844`, claro/escuro) | **0 erros / 0 overflow** | ~8 s | Capturas sintéticas salvas no diretório scratch |
| Testes independentes (perda de permissão + par 13º) | **2/2 executados** | < 2 s | `403` confirmado na perda de `admin`; par 13º preservado (mas ausente no `historico` da ficha) |

---

## 6. Matriz dos Achados Prévios (`AUD` e `NOVO`)

| ID | Estado na Etapa 2.5–2.8 | Evidência resumida |
| --- | --- | --- |
| `AUD-01` | **CORRIGIDO COM RISCO RESIDUAL** | `shell.html` sincroniza Talk+IAHub com rollback em falha; depende de compensação entre duas sessões. |
| `AUD-02` | **CORRIGIDO COM RISCO RESIDUAL** | `10.000` pessoas em `769 ms`, `1.000` homônimos em `88 ms`; resta caso `O(K²)` em `fase2.js:295` quando muitos homônimos já estão marcados como `separados`. |
| `AUD-03` | **CORRIGIDO** | Múltiplos vínculos no mesmo sistema preservados (`previa.js:40-50`, `fase2.js:244-257`). |
| `AUD-04` | **CORRIGIDO** | Esquema do IA Service alinhado (`Consultor`, `ID SoftExpert`, `Usuário IAHub`, `Grupos`). |
| `AUD-05` | **CORRIGIDO COM RISCO RESIDUAL** | Esquema do IA Command alinhado (perfil único Protheus + matriz por ERP + `Loja` opcional + `Empresas`/`Filiais`); falta modelar edição de `wa_lid` e preservação de `numero_id` quando iniciar gravação operacional. |
| `AUD-06` | **CORRIGIDO** | `#adm-btn-pessoas` presente e funcional. |
| `AUD-07` | **CORRIGIDO** | Restauração pós-F5 reavalia chaves e valida `rotinas` antes de `oficial: true`. |
| `AUD-08` | **CORRIGIDO** | `emUso` protege `fase2.acoes` em `central.js:161-168`. |
| `AUD-09` | **PARCIAL (PERSISTE P/ SQL SERVER)** | Cache de eventos até 10k e índices em memória ajudam localmente, mas driver síncrono, replay e DDL SQLite impedem migração direta para SQL Server. |
| `AUD-10` | **CORRIGIDO** | `usuarioTalk` preserva atalhos sem quebrar por mudança de `versao`. |
| `AUD-11` | **CORRIGIDO** | Proxy local aceita `[::1]`. |
| `AUD-12` | **CORRIGIDO** | Seletor `Antigo`/`Novo` visível em `390×844`. |
| `AUD-13` | **CORRIGIDO** | Recuperação com botão `'Recarregar na empresa atual'`. |
| `AUD-14` | **CORRIGIDO** | `talk-setores` removida de `fase2.js` e mantida no IA Talk. |
| `NOVO-01` | **CORRIGIDO** | `validarPerfil` (`fase2.js:103-113`) impede `Gestor` + `Restrito` no mesmo número. |
| `NOVO-02` | **CORRIGIDO** | Códigos Protheus unificados no perfil único por número/empresa. |
| `NOVO-03` | **CORRIGIDO** | Unificação preserva todos os grupos e resumos do mesmo sistema (`fase2.js:244-257`). |
| `NOVO-04` | **CORRIGIDO** | Mudança de titular preserva `p.fichaAnterior` com escolha explícita `reaplicar`/`descartar`. |
| `NOVO-05` | **PARCIAL** | Limite de 10 pares no `Listar` + `Comparar fichas` sob demanda; resta `O(K²)` em `fase2.js:295` para `separados`. |
| `NOVO-06` | **CORRIGIDO** | `Código da identidade` opcional para `Gestor` SoftExpert; `Empresas`/`Filiais`/`Chat web` únicos. |
| `NOVO-07` | **CORRIGIDO** | `talk-abas.js:244-247` valida `rotinas` antes de `a.oficial`. |

---

## 7. Achados da Auditoria 2.5 a 2.8 (`ACH-01` a `ACH-06`)

| ID | Gravidade | Tipo | Arquivo e Linha | Descrição, Evidência e Impacto | Correção Sugerida & Teste de Regressão |
| --- | --- | --- | --- | --- | --- |
| **ACH-01** | **Baixa** | Falha confirmada | `apps/IA Talk/frontend/js/talk-abas.js:186`, `central.js:84-86` | **F5 no IA Talk grava `Uso da rotina`:** `consultarChave()` envia `'Abrir rotina do Talk'` tanto no clique do menu quanto na restauração pós-F5 (não existe `'Consultar rotina do Talk'` em `central.js`). **Impacto:** polui `HUB_Evento` e `Último uso` na aba Chaves sem ação do usuário. | Adicionar `'Consultar rotina do Talk'` (`registrar=false`) em `central.js` e enviar apenas `'Consultar...'` em `restaurar()`. **Teste:** verificar que `eventos` não ganha `'Uso da rotina'` após F5 no Talk. |
| **ACH-02** | **Média** | Falha confirmada | `packages/ui/frontend/js/pessoas-navegacao.js:45-58`, `apps/IA Service/frontend/shell.html:203`, `apps/IA Command/frontend/shell.html:272` | **Clique rápido entre rotina controlada e não controlada:** ao clicar em rotina controlada (lenta) e imediatamente clicar em rotina não controlada (ex.: Monitor), `menu()` retorna `false` sem incrementar `sequencia`. Quando a consulta lenta termina, abre `/iahub/pessoas` por cima da aba recém-aberta. | Incrementar `sequencia` em todo clique do menu (ou quando `menu()` retornar `false` / ao abrir qualquer aba via `openTab`). **Teste:** simular latência de 1s na central, clicar em rotina controlada e em seguida em outra aba, garantindo que a segunda permaneça ativa. |
| **ACH-03** | **Baixa** | Falha confirmada | `apps/IAHUB/backend/pessoas/central.js:91-106` | **Decisão além do 10º par não aparece no `ficha.historico`:** confirmado em teste próprio (`par 13` separado com sucesso, mas `historico_anexado: false`). `central.js` cruza eventos com `dados.pessoas` de `previa.js` (truncado em 11 pares) antes de `fase2.projetar()`. | Anexar eventos de separação após `fase2.projetar()` usando `porId`/mapa completo de pares. **Teste:** separar o 13º par de um grupo de 15 e validar presença em `p.historico`. |
| **ACH-04** | **Baixa** | Risco residual | `apps/IAHUB/backend/pessoas/fase2.js:68` | **Mesmo `Usuário IAHub` entre vínculos `IA Service` da mesma pessoa:** `usuarios.delete(valores['Usuário IAHub'])` ocorre por vínculo; uma pessoa com `Analista` + `Consultor` não pode vincular o mesmo `Usuário IAHub` em ambos na ficha local. | Permitir compartilhar o mesmo `Usuário IAHub` entre vínculos da *mesma* ficha (bloqueando apenas entre pessoas distintas). **Teste:** salvar ficha com `Analista` + `Consultor` usando o mesmo `Usuário IAHub`. |
| **ACH-05** | **Média** | Risco residual | `apps/IAHUB/backend/pessoas/fase2.js:295` | **Degradação `O(K²)` em `comparar(p, false)` para grandes grupos já separados:** o corte `pendentes.length > 10` não interrompe o laço se os pares estiverem em `separados`. | Interromper após `pendentes.length > 10 && separados.length > 10` (ou contar `separados` até 10 quando `completa=false`). **Teste:** benchmark com 1.000 homônimos todos marcados como `Manter separados`. |
| **ACH-06** | **Média** | Risco residual | `apps/IAHUB/backend/pessoas/fase2.js:343-344` | **Validação de perfil único Protheus apenas sobre fichas editadas localmente:** `outras` checa `x.vinculos['IA Command']`, não espelhos `x.sistemas['IA Command']` importados e ainda não editados na Fase 2. | Incluir espelhos importados de `IA Command` na checagem de conflito `Gestor` vs `Restrito` por celular na empresa. **Teste:** tentar salvar `Gestor` em ficha local com mesmo celular de um `Vendedor` apenas importado. |

---

## 8. Desempenho (1 mil, 10 mil, 20 mil) e Portabilidade SQL Server

- **1 mil pessoas:** ~45 ms (`Listar`), ~409 ms (`Confirmar`) — fluido.
- **10 mil pessoas distintas:** ~769 ms (`Listar`), ~6,6 s (`Confirmar`) — `Confirmar` bloqueia o event loop síncrono em lotes de 4 (`destino.js:110`); `destino.js:51` desabilita `cacheEventos` quando o histórico da empresa ultrapassa `10.000` eventos.
- **20 mil pessoas:** `central.js:68-69` executa `prever()` duas vezes + `JSON.parse` de 20 mil espelhos + envio integral sem paginação para o `Tabulator`, projetando multi-segundos por requisição e risco de travamento de UI no navegador.
- **SQL Server:** `AUD-09` não impede homologação local em SQLite, mas **impede migração direta para SQL Server** devido a: (1) `better-sqlite3` síncrono (`destino.js`, `fontes.js`), (2) `ON CONFLICT`, `ROWID` e `LIMIT 1` específicos de SQLite, (3) ausência de índices compostos em `HUB_Evento(empresa, seq)`, e (4) ausência de tabela materializada (`HUB_Ficha_Atual`) e paginação server-side.
