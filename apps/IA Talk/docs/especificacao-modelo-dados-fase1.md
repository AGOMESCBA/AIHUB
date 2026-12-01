# IA Talk — Especificação mínima do modelo de dados e da migração (Fase 1)

**Situação:** proposta para revisão. Nada aqui está implementado nem aprovado como contrato.
Nenhuma migration ou código deve ser escrito a partir deste documento sem atribuição do usuário.
Migrações continuam exclusivas do Claude Code (`AGENTS.md`, regra 9).

**Base:** esquema atual em `backend/database/migrations.js` (última versão: 15), `docs/contratos.md`
§8/§8.9/§12 e o protocolo do número compartilhado em
`apps/IA Command/modules/whatsapp/talk-compartilhado.js`.

---

## 0. Pontos do código que definem o desenho

- **A tabela `conversas` hoje é o atendimento.** Ela tem protocolo, responsável, setor e situação
  aberta/encerrada. O contrato congelado também chama isso de "conversa" (§8.4), e a API do sistema
  de origem depende dela (§8.9). Três tabelas apontam para ela: `conversa_itens`,
  `conversa_referencias` e `retornos`; `midias` também a referencia.
- **Os textos ficam em `conversa_itens`**, ligados à conversa (atendimento). A saída aponta para a
  fila em `mensagens`.
- **Uma regra de unicidade impede dois atendimentos abertos para o mesmo contato no mesmo número.**
  O índice `idx_conversas_uma_aberta (canal_id, contato_id) WHERE situacao='aberta'` foi feito para
  segurar mensagens que chegam juntas.
- **Hoje não existe vínculo entre usuário e número.** Quem vê o quê sai do papel na empresa e do
  setor (§8.2). O supervisor e o administrador veem tudo da empresa.
- **O IA Command identifica o atendimento só pelo número do canal mais o telefone do contato**, sem
  campo de atendimento. Ele mantém uma linha por par em `talk_atendimentos`, e o Talk avisa quando
  abre (`iniciado`) e quando encerra (`encerrado`).

**Decisão de base:** não renomear `conversas`. Ela continua sendo o atendimento, e a conversa do
WhatsApp entra como tabela nova. Isso evita reconstruir quatro tabelas dependentes, não quebra o
contrato §8/§8.9 e não mexe no protocolo do IA Command. Trocar os nomes na API e na tela é uma
decisão de contrato separada.

---

## 1. Alterações mínimas

### 1.1 Conversa do WhatsApp: `conversas_whatsapp` (nova)

| Campo | Observação |
|---|---|
| `id`, `empresa_id` | Isolamento pelo `escopo(contexto)`, como hoje |
| `tipo` | `individual` ou `grupo` |
| `canal_id` | Preenchido só para individual. A conversa individual é **por número**: se outro número responde, o cliente vê outra conversa, então aqui também são duas |
| `contato_id` | Preenchido só para individual |
| `grupo_ref` | Preenchido só para grupo. Guarda o identificador completo do grupo, **com `@g.us`** (hoje a entrada grava só os dígitos e o envio usa o valor como veio) |
| `nome` | Assunto do grupo ou nome do contato |
| `importacao` | `corporativa`, `pendente` ou `ignorada` (ver §1.6) |
| `criada_em`, `atualizada_em` | |

**Unicidade:**
- individual: `(canal_id, contato_id)`;
- grupo: `(empresa_id, grupo_ref)`.

O mesmo grupo visto por números de **duas empresas** vira duas conversas, uma por empresa. Isso é
intencional e preserva o isolamento.

### 1.2 Sessões que observam a conversa: `conversa_canais` (nova)

| Campo | Observação |
|---|---|
| `conversa_whatsapp_id`, `canal_id` | Chave primária composta |
| `participa` | Se o número está hoje no grupo (`0`/`1`) |
| `primeira_vez_em`, `ultima_vez_em`, `saiu_em` | |

Conversa individual tem exatamente uma linha. Grupo tem uma linha por número conectado que está
nele. Essa tabela define **por quais números se pode responder** a um grupo (§1.5).

### 1.3 Mensagem e observação por sessão (novas)

**`conversa_mensagens`** guarda a mensagem canônica, no nível da conversa e não do atendimento:
- `id`, `conversa_whatsapp_id`;
- `direcao`: `entrada` ou `saida`;
- `origem`: `recebida`, `central` ou `celular` (o adaptador hoje só ouve o evento `message`, que a
  biblioteca não dispara para mensagens próprias; as do celular só chegam por `message_create`);
- autor: `autor_tipo`, `autor_telefone` (pode ser nulo), `autor_lid` (pode ser nulo);
- conteúdo: `tipo`, `texto`, `midia_id`, `em`;
- `mensagem_id`: a fila de saída, quando a mensagem saiu pela central;
- deduplicação: `chave_dedup` e `chave_versao`.

**`mensagem_observacoes`** registra cada vez que uma sessão viu a mensagem. É a prova bruta para
validar a deduplicação:
- `conversa_mensagem_id`, `canal_id`;
- `id_provedor`, que é o identificador completo da mensagem na biblioteca (`_serialized`);
- `id_final`, que é a parte final desse identificador (`id.id`);
- `forma_autor`: `c.us` ou `lid`;
- `via`: `evento`, `recuperacao` ou `criacao`;
- `observada_em`.

Chave primária: `(canal_id, id_provedor)`, igual à proteção que existe hoje.

**Deduplicação: pendente de validação, sem chave fixada.**
- Enquanto não houver teste com aparelhos reais, **não existe índice único em `chave_dedup`**.
- Toda observação é gravada.
- A fusão de duas observações numa mesma mensagem só acontece por uma regra versionada
  (`chave_versao`), entregue como biblioteca pura (área do Codex).
- Na dúvida, **não funde**: aparece em duplicidade, marcada como "possível duplicata". Mensagem
  duplicada visível é preferível a mensagem perdida.
- Quando o teste real confirmar a chave, uma migração posterior cria o índice único e funde o que
  já foi gravado, com o critério do momento.
- `id_final` + grupo é **candidata**, não garantia.
- Evidência parcial da prova de conceito (cenários testados, não garantia geral): mensagem do número
  principal chegou às duas sessões com o mesmo `id.id` e horário; mensagem enviada pelo celular de
  um número conectado apareceu como própria nessa sessão e recebida na outra, com o mesmo `id.id`;
  autores vieram como `@lid`.

### 1.4 Atendimentos independentes: tabela `conversas` atual (ajustes)

**Colunas novas, todas por `ALTER ADD`, sem reconstruir a tabela:**
- `conversa_whatsapp_id`: a conversa do WhatsApp do atendimento; pode ficar vazio só durante o
  preenchimento da migração.
- `assunto`: o que diferencia "erro no faturamento" de "divergência de estoque".

**Colunas que mudam de significado:**
- `canal_id` passa a ser o **número padrão de resposta** do atendimento. Em grupo, é um dos números
  de `conversa_canais`.
- `contato_id` passa a ser o **solicitante**. Em grupo, é o participante. Ver a pendência sobre
  `@lid` (D2).

**`atendimento_compartilhamentos` (nova):**
`(conversa_id, usuario_id, concedido_por, concedido_em, revogado_em)`.
- Dá visibilidade e atuação no atendimento a outros usuários além do `responsavel_id`.
- **Não** dá direito de enviar por nenhum número.

**Associação entre mensagem e atendimento:**
- **`conversa_itens.conversa_mensagem_id`** (nova coluna): o item da linha do tempo do atendimento
  aponta para a mensagem canônica.
- Uma mensagem pode ficar **sem atendimento**, como conversa paralela de grupo, e existir só em
  `conversa_mensagens`.
- **`conversa_itens.associacao`** (nova coluna): `automatica` ou `manual`.
- Para corrigir, o item muda de `conversa_id`, com evento na linha do tempo e auditoria.
- **Se a interação já foi registrada no SoftExpert, a correção não desfaz o registro.** O sistema
  marca a divergência para tratamento manual, porque não há remoção comprovada pela API.

**Índice `idx_conversas_uma_aberta`:** fica como está até o recurso de vários atendimentos ser
ligado (§2). Removê-lo antes tira a proteção de corrida em que o código atual confia.

### 1.5 Permissões

**`canais` ganha duas colunas:**
- `tipo_numero`: `institucional` ou `individual`;
- `titular_usuario_id`: o dono do número individual.

**`canal_autorizacoes` (nova):**
- campos: `(canal_id, usuario_id, pode_ver, pode_enviar, concedida_por, concedida_em, revogada_em)`;
- é o único caminho para enviar por um número;
- o titular recebe a autorização automaticamente;
- o papel `admin_empresa` **não** recebe nada automaticamente.

**Quem vê:**
- **Conversa individual:** o titular, quem tem `pode_ver` no número, e o responsável ou
  compartilhado de um atendimento dela, que vê apenas os itens desse atendimento.
- **Grupo:** quem tem `pode_ver` em algum número com `participa=1` em `conversa_canais`.
- **Fora disso:** resposta 404, como hoje.

**Quem envia:** é preciso ter `pode_enviar` no número escolhido, e, se for grupo, o número precisa
ter `participa=1`. A transferência só muda o `responsavel_id`.

**Inativação do consultor:**
- revoga autorizações e compartilhamentos (preenche `revogada_em`);
- para a sessão do número individual (`ligado=0`);
- mantém todo o histórico;
- não tira a pessoa de nenhum grupo do WhatsApp.

**Conflito com o contrato:** a §8.2 diz que supervisor e administrador "veem todas as conversas da
empresa". Isso passa a valer apenas para números institucionais. Para números individuais, a
proposta é uma permissão explícita, configurável (rotina nova, por exemplo
`talk-conteudo-individual`). É mudança de contrato e precisa de aprovação (D11).

### 1.6 Conversas particulares não importadas

- `canais.recebimento_modo` ganha o valor `lista`: em número individual, só grava conversas de
  contatos ou grupos já marcados como corporativos.
- O resto é descartado **antes de gravar**, como o modo de teste já faz, guardando só a contagem.
- `conversas_whatsapp.importacao='pendente'` existe apenas se for aprovada uma tela para classificar
  o que chegou. Mesmo nesse caso, sem gravar o conteúdo.

### 1.7 Fila de operações do SoftExpert (novas)

**`integracao_setor`** guarda a configuração por empresa e departamento:
- campos: `(setor_id, sistema='softexpert', ligado, contrato_json, contrato_hash, atualizado_em)`;
- `contrato_json` contém o `ProcessID`, o `EntityID`, a grade, o mapeamento de campos e o bloco
  `reconciliacao`;
- **nasce desligada**;
- empresa sem SoftExpert simplesmente não tem linha;
- **credenciais nunca vão para esse JSON**. Onde ficam é a decisão D7.

**`chamados_externos`** registra um chamado por atendimento:
- campos: `(id, empresa_id, conversa_id, sistema, situacao, workflow_id, chave_correlacao, aberto_em, …)`;
- chave única: `(conversa_id, sistema)`;
- `situacao`: `a_abrir`, `abrindo`, `aberto`, `indeterminado`, `falhou` ou `manual`.

**`operacoes_externas`** é a fila persistente:

| Campo | Observação |
|---|---|
| `id`, `empresa_id`, `chamado_externo_id` | |
| `tipo` | `abertura`, `posicionamento`, `anexo` ou `comentario` |
| `conversa_item_id` | A interação que originou a operação |
| `idempotencia` | Chave única `(tipo, conversa_item_id)`: cada interação gera no máximo uma operação de cada tipo |
| `estado` | `aguardando_chamado`, `pendente`, `enviando`, `confirmada`, `falhou`, `indeterminada`, `reconciliando` ou `resolvida_manual` |
| `tentativas`, `proxima_em`, `resposta_resumo`, `erro`, `resolvido_por`, `criada_em`, `atualizada_em` | |

**Regras:**
- **Só entra na fila o item com `categoria='mensagem'`.** Notas, eventos e sugestões de IA ficam de
  fora pela própria categoria.
- **Mensagens que chegam antes da abertura** ficam em `aguardando_chamado` e seguem em ordem depois
  da confirmação.
- **Cada chamado é processado em sequência**, uma operação por vez.
- **Se o processo cair com uma operação em `enviando`, ela vira `indeterminada` e nunca é reenviada
  sozinha.**
- **Quem sai de `indeterminada`:**
  - a reconciliação automática, só se o contrato do setor tiver o bloco `reconciliacao` validado;
  - sem isso, uma ação manual registrada: "confirmei que existe" ou "confirmei que não existe, pode
    reenviar".
- **Estados que aparecem na tela:** `pendente`, `falhou` e `indeterminada`.
- **Nenhuma operação movimenta atividade do workflow.** O tipo `executar` não existe.
- **O WhatsApp nunca espera a fila.**

**Pontos do código atual que não podem ser ligados direto a este fluxo:**
- `apps/IA Service/backend/services/softexpert-soap-client.js` recusa `newWorkflowEditData` para
  qualquer `ProcessID` diferente de `ITSM-02-I.A-P.A` (trava da Jaade). Afrouxar é decisão de
  segurança.
- `apps/IA Service/backend/services/retorno-softexpert-executor.js` exige que o consultor seja o
  responsável técnico, sobrescreve `cduserana`/`analistaj2a` e força `texto4='IA SERVICE'`. Não
  cobre mensagens do cliente.
- O mesmo executor só marca `indeterminado` e pede reconciliação manual; não há reconciliação
  automática implementada.

### 1.8 Preservação do protocolo do IA Command

Não há **nenhuma alteração** no banco ou no código do IA Command. O Talk passa a cumprir três regras:
1. **Avisar o IA Command (`iniciado`) somente ao abrir o primeiro atendimento** para o par (número
   compartilhado, telefone).
2. **Avisar o encerramento (`encerrado`) somente quando fechar o último atendimento aberto desse
   par.** Hoje um único encerramento devolve a pessoa ao assistente. Com vários atendimentos,
   encerrar um deles nunca pode fazer isso enquanto outro estiver aberto.
3. **Grupo nunca passa pela decisão do compartilhado.**
   - Hoje o Talk não chama a decisão para grupo e o IA Command só conhece pares (número, telefone).
     Isso permanece.
   - Número compartilhado continua sempre `institucional`.
   - `atendimento_entradas_pendentes` continua igual.
4. **Exceção (D12 aprovada, implementação pendente):** um ramo novo no IA Command, fora do protocolo
   do compartilhado, para grupos: silêncio em grupo não autorizado e resposta privada a participante
   autorizado em grupo autorizado (§1.9).

### 1.9 Grupos: interferência do IA Command (proposta, aguarda decisão D12)

**Causa provável, comprovada no código** (`apps/IA Command/modules/whatsapp/service.js`):
1. `_handleMessage` (linha ~4257) não distingue grupo: só descarta `fromMe`, repetidas, antigas e
   três tipos internos.
2. `_resolverSender` (linha ~4217) põe `msg.from` em primeiro lugar entre os candidatos e escolhe o
   primeiro que não é `@lid`. Em grupo, `msg.from` é `<grupo>@g.us`, então o remetente vira **o
   próprio grupo**, nunca o autor.
3. `_isSenderAuthorized` compara os dígitos do grupo com `whatsapp_allowed_numbers`: nunca bate.
4. Resultado: **toda mensagem de grupo** em que um número do IA Command participa recebe, no
   próprio grupo, o aviso `numero_nao_autorizado` com os dígitos do grupo. Independe da chave
   `repassar_nao_autorizados_talk` e do IA Talk.
5. Com a chave ligada, ainda grava uma linha inútil em `talk_decisoes_mensagem` com os dígitos do
   grupo como "número" (`registrarDono` → `numeroDaDecisao`). `repassarNaoAutorizado` e
   `desvioAutorizado` já recusam grupo (`telefoneResolvido` exige `@c.us`), então o atendimento do
   Talk nunca é iniciado por grupo.

**Consequência:** hoje o IA Command não consegue atender grupo de forma legítima (nenhum autor é
reconhecido). Silenciá-lo em grupo não remove funcionalidade existente.

**Confirmação sem mexer em nada:** procurar no log do IA Command do canal envolvido a linha
`Numero nao autorizado para empresa #… : …@g.us` no horário da prova de conceito.

**Decisão D12 (aprovada):** o IA Command pode atender em grupos **explicitamente autorizados**;
só participantes individualmente autorizados consultam; a resposta vai **em privado** ao
solicitante. Grupo não autorizado: sem resposta automática. Proposta mínima abaixo — **ainda não
implementada**.

**Regra geral do ramo de grupo** (entra logo após o descarte de `fromMe`, antes de `_resolverSender`;
só quando `msg.from` termina em `@g.us`; `@newsletter` e `status@broadcast` são ignorados):
- **Na dúvida, silêncio.** Ao contrário da conversa individual (falha = responde como sempre), no
  grupo qualquer falha, erro ou ambiguidade termina sem executar consulta e sem enviar nada.
- **Nunca envia nada no grupo**: nem aviso de "não autorizado", nem "processando", nem erro.
- **Fora do protocolo do compartilhado**: não chama `repassarNaoAutorizado`, `desvioAutorizado`,
  `registrarDono` nem `aguardarRecibo`; não grava em tabelas `talk_*`.
- Conversa individual (`@c.us`/`@lid`) não passa por este ramo e segue o caminho atual.

**Etapas, nesta ordem (a consulta só roda se todas passarem):**
1. **Grupo autorizado** para este canal (tabela nova, abaixo), ativo, e a empresa dele ainda
   vinculada ao canal (`whatsapp_channel_companies` ativo). Senão: silêncio.
2. **Gatilho explícito** (D14): a mensagem menciona o número deste canal (`msg.mentionedIds`
   contém o próprio número). Sem gatilho: silêncio. Evita tratar toda conversa do grupo como
   pergunta e decide qual canal responde quando há dois números do IA Command no grupo.
3. **Só texto** nesta fase; áudio, mídia e localização em grupo: silêncio.
4. **Autor** a partir de `msg.author` (nunca `msg.from`):
   - `…@c.us` → telefone;
   - `…@lid` → tenta telefone por `getContact()` (`number`, `id`); se não vier, aceita somente se o
     `wa_lid` bater com **exatamente uma** linha ativa de `whatsapp_allowed_numbers` **da empresa do
     grupo** com `numero` preenchido — e o destino passa a ser esse `numero`;
   - telefone e `wa_lid` apontando para linhas diferentes → silêncio (conflito);
   - nada identificado → silêncio.
5. **Participante autorizado na empresa do grupo** (`senderAutorizadoEmpresa(empresaDoGrupo, autor)`).
   Autorizado só em outra empresa do canal: silêncio.
6. **Empresa inequívoca (fase A):** no canal, o participante precisa estar autorizado **somente** na
   empresa do grupo. Autorizado em duas ou mais empresas do canal → não executa (D15: silêncio ou
   aviso privado fixo "faça esta consulta no privado"). Motivo: a resolução de empresa do pipeline
   (`_pipeline`, `resolverEmpresaDoCanal`, contexto herdado da sessão, `__all__`) é calculada em
   vários pontos a partir do remetente; fixar a empresa do grupo exigiria mexer no pipeline
   (área IA-OWNER/Protheus, modo crítico). Fica para uma fase B, se necessária.
7. **Destino privado confirmado antes da consulta:** `client.getNumberId(telefone)` precisa
   devolver o contato; e `client.getChatById(destino)` precisa abrir o chat privado. Se falhar:
   silêncio, sem executar a consulta.
8. **Execução pelo caminho atual com uma mensagem "privatizada":** um objeto que repassa `body`,
   `type`, `timestamp`, `id.id` e `getContact` da mensagem original, mas com `from` = destino
   privado, `id.remote` = destino privado, sem `author`, e `getChat()` devolvendo o chat privado.
   Chama `_handleText(privada, destino)`. Assim **todas** as rotas de envio já existentes
   (`getChat()`, `_resolveReplyChat([from, id.remote, sender])`, rota direta
   `client.sendMessage(sender)`) apontam para o privado.

**Contexto da conversa:** a sessão do IA Command é por remetente (`_sessionKey` = dígitos). A
pergunta feita no grupo usa e atualiza o mesmo contexto do privado da pessoa. Com a regra da etapa
6 (uma única empresa possível), a herança de contexto não cruza empresas. A continuação
("agora por mês") acontece no privado, onde a resposta chegou.

**Modelo de dados (IA Command, migração nova — modo crítico, pede aprovação):**
`whatsapp_grupos_autorizados`
- `id`, `channel_id`, `empresa_id`, `grupo_ref` (com `@g.us`), `nome`, `ativo`,
  `autorizado_por`, `criado_em`, `atualizado_em`;
- único `(channel_id, grupo_ref)`: **uma empresa por grupo em cada canal**;
- gravação recusada se a empresa não estiver vinculada ao canal.
- Participantes **não** têm lista própria: vale `whatsapp_allowed_numbers` da empresa do grupo.
  Estar no grupo não concede nada.

**Consequências para permissões:**
- Autorizar grupo é ação administrativa nova (administrador da empresa no IA Command ou
  administrador do IAHub), registrada em auditoria. Tela e rotina: decisão de frontend posterior.
- Desativar o grupo, desvincular a empresa do canal ou inativar o número do participante corta o
  acesso na mensagem seguinte (consulta feita a cada mensagem, sem cache).
- As travas de dado por pessoa que já existem (cliente, vendedor, aprovador, identidade dinâmica —
  `modules/erp/.../guards`) continuam valendo, porque o remetente passado adiante é o participante.
- Participante não autorizado em grupo autorizado: silêncio (não recebe aviso; o aviso em privado
  para quem não pediu nada ao assistente também seria mensagem automática indevida).
- Grupo atendido pelo IA Talk e autorizado ao IA Command ao mesmo tempo é possível: o Talk registra
  a conversa do grupo; o IA Command só age com gatilho e responde no privado.

**Ponto lateral observado (fora do escopo, não corrigir agora):** em `senderAutorizadoEmpresa`,
remetente `@c.us` gera `lid = ''` e a consulta compara `wa_lid = ''`; uma linha com `wa_lid` vazio
(em vez de nulo) casaria com qualquer remetente. Conferir os dados antes de decidir.

**IA Talk fora do ar (grupos):**
- O IA Command fica em silêncio no grupo de qualquer jeito; ninguém responde automaticamente ao
  cliente. Aviso automático em grupo de cliente não é desejável.
- Ao voltar, o Talk recupera pelo histórico do grupo. A prova de conceito encontrou no histórico,
  após reconexão, mensagem enviada com a sessão parada.
- **A recuperação atual não serve para grupo:** `_recuperarNaoLidas`
  (`apps/IA Talk/backend/provedores/wweb.js`) filtra `!ch.isGroup` e depende de `unreadCount`. Em
  grupo, se um consultor ler pelo celular, `unreadCount` zera e nada é recuperado. Para grupo, a
  recuperação deve usar o ponto de controle por conversa e sessão (`conversa_canais.ultima_vez_em`),
  buscar o histórico depois dele (com limite) e passar pelo mesmo caminho do recebimento.
- **Duplicidade:** cada sessão grava sua observação (`mensagem_observacoes`, chave
  `(canal_id, id_provedor)`); a mesma mensagem vista pelo evento e pela recuperação, ou por duas
  sessões, não duplica a observação. A fusão entre sessões segue pendente (D1).

**Testes locais propostos (dados fictícios; não escritos nesta tarefa):**

*IA Command* — novo arquivo no padrão de `apps/IA Command/tests/talk-compartilhado.test.js`
(serviço real, banco em memória, `msg` falsa com `getChat().sendMessage` gravando o que sairia):

Cenário base: canais X e Y; empresas A e B vinculadas a X; só A vinculada a Y; grupo G autorizado
em X para A. Em todos os testes o chat **do grupo** é um falso que registra qualquer envio e o
teste exige zero envios nele, inclusive nas rotas de erro e na rota direta.

| # | Cenário | Esperado |
|---|---|---|
| G1 | Grupo **não autorizado**, autor autorizado, com gatilho; chave desligada e ligada | Silêncio; assistente não chamado; nenhuma linha `talk_*` |
| G2 | G autorizado, autor `@c.us` autorizado só em A, com gatilho | Consulta executa com empresa A; resposta, "processando" e erros só no privado do autor |
| G3 | Igual a G2 sem gatilho (sem menção ao número de X) | Silêncio |
| G4 | Autor autorizado só em B (vinculada a X) | Silêncio; nada consultado |
| G5 | Autor autorizado em A e B | Não executa (D15) |
| G6 | Autor não autorizado em nenhuma | Silêncio; sem aviso no grupo nem no privado |
| G7 | Mesma mensagem de G2 chegando pelo canal Y (G não autorizado em Y) | Y em silêncio; X responde uma vez |
| G8 | G autorizado em X, mas A desvinculada de X | Silêncio |
| G9 | G com `ativo=0` | Silêncio |
| G10 | Autor `@lid`, `wa_lid` em uma linha de A com `numero` | Resposta no privado desse `numero` |
| G11 | Autor `@lid` sem `wa_lid` cadastrado / em duas linhas / telefone e `wa_lid` em linhas diferentes | Silêncio |
| G12 | `getNumberId` nulo ou `getChatById` falha | Silêncio e **consulta não executada** |
| G13 | Falha durante a consulta (erro no pipeline, chat privado cai no meio) | Nada no grupo; erro só no privado ou no log |
| G14 | Áudio, imagem ou localização em G com gatilho | Silêncio |
| G15 | Texto "atendente" em G | Não inicia `talk_atendimentos`; segue regra do grupo |
| G16 | Log de G1–G15 | Sem texto da mensagem, sem ID completo do grupo, autor mascarado |
| G17 | `status@broadcast` e `@newsletter` | Ignorados |
| G18 | Contexto: pergunta em G e depois "agora por mês" no privado | Continuação usa empresa A e o contexto da pergunta |
| G19 | Cadastro de G para empresa não vinculada ao canal; G repetido no mesmo canal | Recusado |
| R1 | Individual não autorizado, chave desligada | Aviso `numero_nao_autorizado` como hoje |
| R2 | Individual autorizado | Assistente chamado como hoje |
| R3 | `talk-compartilhado.test.js` inteiro | Passa sem alteração |

*IA Talk* — biblioteca pura (área do Codex) para a recuperação de grupo:

| # | Cenário | Esperado |
|---|---|---|
| T1 | Grupo com `unreadCount=0` e mensagens depois do ponto de controle | Recuperadas |
| T2 | Mensagens antes do ponto de controle | Descartadas |
| T3 | Mesma mensagem pelo evento e pela recuperação | Uma observação |
| T4 | Duas sessões, mesmo `id.id`, autor `@lid` numa e `@c.us` na outra | Duas observações; fusão só pela regra versionada (D1) |
| T5 | Grupo sem marcação corporativa | Nada gravado, só contagem |
| T6 | Mensagem própria vinda por `message_create` | `origem='celular'`, uma observação por sessão |

---

## 2. Estratégia de migração

**Migração 16: só estrutura e preenchimento, sem mudança de comportamento.**
1. Cria as tabelas novas e faz os `ALTER ADD`. Não remove nada.
2. Preenchimento dentro de uma transação:
   - para cada par (canal, contato) em `conversas`, cria uma `conversas_whatsapp` individual e
     preenche `conversas.conversa_whatsapp_id`;
   - para cada `conversa_itens` com `categoria='mensagem'`, cria a `conversa_mensagens`
     correspondente e uma `mensagem_observacoes` a partir do `id_provedor`;
   - números existentes recebem `tipo_numero='institucional'`, o que preserva o comportamento atual.
3. **Contagem antes e depois, como na migração 10:** se qualquer contagem divergir, aborta sem
   gravar nada.
4. Integração do SoftExpert desligada, modo `lista` sem uso e índice antigo mantido. O sistema
   funciona exatamente como hoje.

**Migrações 17 em diante: cada uma vai junto do código do recurso, e o recurso nasce desligado.**
- Remover `idx_conversas_uma_aberta` só junto com o código de vários atendimentos, que precisa
  trazer sua própria proteção de corrida.
- Índice único de deduplicação só depois de validar a chave (D1).

**Ensaio e retorno:**
- **Ensaio** numa cópia de `data/ia-talk.db` de produção, com contagens e conferência da API §8/§8.9
  e do fluxo compartilhado.
- **Backup do arquivo antes** de aplicar.
- **Retorno** = restaurar o arquivo, porque as migrações só andam para frente.
- Nenhuma migração alterada depois de publicada.

---

## 3. Decisões que dependem de teste real ou de aprovação

| # | Decisão | Depende de |
|---|---|---|
| D1 | Regra de deduplicação entre sessões (`chave_versao` 1) | Aparelhos reais: se a parte final do identificador da mensagem é igual entre sessões no mesmo grupo, inclusive com autor `@lid` de um lado e `@c.us` do outro |
| D2 | Solicitante de grupo identificado só por `@lid`. A tabela `contatos` hoje exige telefone | Teste real com grupo. Se o `@lid` de participante não se resolver, `contatos` precisa aceitar o `@lid` (reconstruir a tabela) ou o solicitante fica vazio |
| D3 | Mensagens enviadas pelo celular (`origem='celular'`) e deduplicação com o envio feito pela central | Teste real do evento `message_create` e se o identificador devolvido no envio é o mesmo que chega nesse evento |
| D4 | Recuperação de grupo após desconexão e download de anexo em grupo | Teste real de recuperação e download em grupo |
| D5 | Interação que vai para o SoftExpert: a saída entra **depois de aceita pelo provedor** ou só depois de entregue? | Regra do usuário. Proposta: depois de aceita, porque o WhatsApp não confirma entrega em todos os casos |
| D6 | Departamento do SoftExpert = setor do Talk? | Confirmação do usuário |
| D7 | Quem chama o SoftExpert: o Talk com cópia do cliente SOAP (respeita o "vendável sem IAHub") ou o IA Service. Onde ficam as credenciais | Decisão do usuário. A trava do processo da Jaade não pode ser afrouxada sem aprovação |
| D8 | Contrato de abertura do ITSM (`ProcessID`, `EntityID`, campos obrigatórios, `UserID`, retorno do `RecordID`) | Homologação do SoftExpert. A leitura do WSDL confirmou que `newWorkflow`/`newWorkflowEditData` existem, não o contrato de abertura do ITSM |
| D9 | Bloco `reconciliacao`: o campo da chave de correlação e como consultá-lo | Homologação. Sem isso, `indeterminada` só sai por ação manual |
| D10 | Efeito de gravar na grade (`texto4` e regras que mandam e-mail ao cliente) e autoria quando o consultor não é o responsável técnico | Homologação, mais regra de autoria do usuário |
| D11 | Permissão de conteúdo de número individual (mudança da §8.2) e tela de classificação "pendente" | Aprovação do usuário (contrato) |
| D12 | **Aprovada:** IA Command atende em grupos autorizados, participante autorizado, resposta no privado (§1.9) | Implementação ainda não autorizada; confirmar no log a causa da resposta observada |
| D14 | Gatilho no grupo: menção ao número do canal (proposta) ou prefixo de texto | Decisão do usuário; teste real de `msg.mentionedIds` com `@lid` |
| D15 | Participante autorizado em mais de uma empresa do canal: silêncio ou aviso privado fixo (fase A); fixar a empresa do grupo no pipeline (fase B) | Decisão do usuário; fase B mexe em área IA-OWNER |
| D16 | Envio para o privado de quem só tem `@lid` resolvido por `wa_lid` | Teste real: `getNumberId` do `numero` cadastrado e entrega no privado |
| D13 | Limite da recuperação de grupo (janela e quantidade por grupo) | Teste real com grupo movimentado |

**Evidência parcial já obtida na prova de conceito (não fecha as decisões):** D1 e D3 — mesmo
`id.id` entre duas sessões em dois cenários; D2 — autores vieram como `@lid` (resolução para
telefone ainda não testada); D4 — uma imagem de grupo baixada em uma sessão e mensagem encontrada
no histórico após reconexão.

---

## 4. O que o Codex pode fazer em paralelo (bibliotecas puras, sem banco, rede ou tela)

Sugestão, sujeita à atribuição do usuário:
- regra de deduplicação versionada (entrada: observações; saída: fundir, não fundir ou "possível
  duplicata"), com a candidata `id_final` + grupo apenas como hipótese testável;
- associação de mensagem a atendimento (sugestão automática + correção manual);
- máquina de estados de `operacoes_externas` (transições permitidas, `enviando` → `indeterminada`
  após queda, nunca reenvio automático de `indeterminada`).
