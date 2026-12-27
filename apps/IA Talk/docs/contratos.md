# IA Talk — Contratos congelados (C0)

Fonte única de API REST, Socket.IO, formatos e estados. O código usa
`backend/contratos/index.js` (enums e `FORMAS`); os testes conferem o servidor
simulado contra essas formas, e depois o real.

**Mudar contrato** = combinar entre Claude Code e Antigravity, atualizar este
arquivo, `backend/contratos/index.js`, o simulado e os testes **no mesmo
commit**, e registrar em `docs/andamento.md`.

Exemplos completos de cada resposta: rode o servidor simulado e chame a rota
(os dados estão em `backend/simulado/dados.js`).

---

## 1. Convenções gerais

| Item | Regra |
|---|---|
| Base | Tudo sob `/app/ia-talk/`. API administrativa `/app/ia-talk/api/admin`, pública `/app/ia-talk/api/publico`, integradores `/app/ia-talk/api/v1`, Socket.IO path `/app/ia-talk/socket.io`, namespace `/talk`. |
| Idioma | Campos, códigos e mensagens em **pt-BR**. `mensagem` é texto para a pessoa ler. |
| JSON | `snake_case`. Datas ISO 8601 em UTC (`2026-11-25T14:00:00.000Z`). |
| IDs | Aleatórios com prefixo: `emp_` empresa, `usr_` usuário, `app_` aplicação, `tok_` token, `cn_` canal, `msg_` mensagem, `evt_` evento, `aud_` auditoria, `dsf_` desafio de login; C8: `set_` setor, `cv_` conversa, `itm_` item de conversa, `ct_` contato, `rr_` resposta rápida. Nunca sequenciais (o `protocolo` da conversa é só número de exibição). |
| Números de telefone | **Nunca** saem completos nas respostas administrativas: sempre `*_mascarado` (`+55 65 9••••-0000`). Entram completos (só dígitos, com DDI). |
| Segredos | Token de aplicação e segredo de webhook aparecem **uma única vez**, na resposta de geração. Depois só `prefixo` / `segredo_configurado: true`. |

### 1.1 Autenticação e contexto de empresa

| API | Como autentica | De onde vem a empresa |
|---|---|---|
| `admin` | Cookie de sessão do Talk (`talk.sid`, `HttpOnly`, `Secure`, `SameSite=Lax`, path `/app/ia-talk`). Criado pelo login por telefone ou pela entrada via IAHub (C1). | Da **sessão**. Nenhuma rota recebe `empresa_id` no corpo ou na URL para escolher contexto. Trocar de empresa: `POST /sessao/empresa`. |
| `publico` | Nenhuma (só página de entrada e login). Limite de tentativas. | Do **apelido** do link. |
| `v1` | `Authorization: Bearer <token da aplicação>`. | Da **aplicação** dona do token; o canal precisa estar em `canais_autorizados`. |

Não existe login por e-mail e senha (decisão de 25/11/2026). Entradas: telefone
para usar o chat: Atendente e Supervisor ativos da empresa (só o portal de atendimento; o sistema abre pelo IAHub), com código no WhatsApp (código pelo canal vinculado à empresa; e-mail
cadastrado como reserva), card do IAHub (ticket assinado de 60 s) e
sessão emitida servidor a servidor (padrão do chat Protheus, C1).

### 1.2 Erros

```json
{ "erro": { "codigo": "requisicao_invalida", "mensagem": "Confira os campos destacados.",
            "campos": { "apelido": "Use só letras minúsculas, números e hífen (3 a 40)." },
            "detalhe": { "tentativas_restantes": 3 } } }
```

`campos` e `detalhe` são opcionais. Compare sempre `codigo`, nunca a mensagem.

| HTTP | `codigo` | Quando |
|---|---|---|
| 400 | `requisicao_invalida` | Campo faltando/inválido (`campos`), JSON inválido, cursor inválido |
| 401 | `nao_autenticado` | Sem sessão, sessão vencida, token ausente/inválido |
| 403 | `sem_permissao`, `canal_nao_autorizado` | Papel/rotina sem acesso; canal fora do escopo da aplicação |
| 404 | `nao_encontrado` | Registro inexistente **ou de outra empresa** (nunca 403, para não revelar que existe) |
| 409 | `conflito`, `idempotencia_conflito` | Edição concorrente (`versao`), duplicidade (apelido, celular), chave de idempotência reutilizada com outro corpo |
| 413 | `requisicao_invalida` | Corpo grande demais |
| 422 | `recurso_nao_suportado`, `canal_desconectado`, `fora_da_janela_24h` | O canal/provedor não faz o que foi pedido |
| 429 | `limite_excedido` | Limite de requisições. Cabeçalho `Retry-After` em segundos |
| 500 | `erro_interno` | Falha não prevista (sem detalhe técnico na resposta) |
| 503 | `indisponivel` | Serviço/provedor fora do ar |

**Equivalência com a nomenclatura sugerida pelo Antigravity:** `status` = código HTTP, `code` = `erro.codigo`, `error` = `erro.mensagem`, `details` = `erro.detalhe` (+ `erro.campos` para erro por campo).

### 1.3 Listas: paginação, filtros e ordenação

```
GET …/mensagens?limite=50&cursor=<opaco>&busca=texto&<filtro>=valor&ordenar=criada_em&ordem=desc
→ { "itens": [...], "proximo_cursor": "<opaco>" | null, "total": 64 }
```

* `limite` 1–200 (padrão 50). `cursor`: repassar exatamente o `proximo_cursor` recebido.
* `total` é opcional (pode faltar em listas grandes). Mostre "N de total" só quando vier.
* `busca`: texto livre nos campos indicados em cada rota. Filtros: valor exato, salvo indicação.
* `ordenar` = campo da resposta; `ordem` = `asc` | `desc` (padrão `desc` para datas).
* Filtro de vários valores: separar por `|` (`estado=falhou|desconhecida`).

### 1.4 Concorrência de edição

Recursos com `versao` (sites autorizados; outros a definir) exigem a `versao`
lida no `PUT`. Versão antiga → `409 conflito`; a tela recarrega e avisa.

---

## 2. Estados (vocabulário único)

Rótulos e cores: `TalkUI.pill()` em `frontend/js/talk-ui.js`.

| Domínio | Valores | Observação |
|---|---|---|
| Canal | `parado`, `iniciando`, `qr_pendente`, `conectado`, `reconectando`, `desconectado`, `erro` | Equivalência pedida: disconnected=`desconectado`/`parado`, qr=`qr_pendente`, connecting=`iniciando`/`reconectando`, connected=`conectado`, error=`erro` |
| Mensagem de saída | `aceita` → `aguardando` → `encaminhada` → `enviada` → `entregue` → `lida`; ou `falhou`; ou `desconhecida` | Só estados comprovados. **`aceita` não é entrega.** `desconhecida` nunca é reenviada sozinha |
| Mensagem de entrada | `recebida` | |
| Ação manual | só em `desconhecida` e `falhou` | Reenviar / dar como falha |
| Entrega de webhook | `pendente`, `entregue`, `falhando`, `esgotado` | |
| Cadastros | empresa `ativa`/`inativa`; usuário, membro `ativo`/`inativo`; aplicação `ativa`/`inativa` | |

---

## 3. G1 — Acesso e cadastros

### 3.1 Página de entrada e login (`/api/publico`)

| Método e rota | Corpo | Resposta |
|---|---|---|
| `GET /empresa/:apelido` | — | `{ nome, apelido, logo_url, metodos: ['telefone'] }`. Empresa inativa/inexistente: 404 |
| `POST /login/codigo` | `{ apelido, telefone }` | `{ desafio_id, expira_em, enviado_por: 'whatsapp'\|'email', destino_mascarado }`. Resposta igual para número não cadastrado (não revela cadastro) |
| `POST /login/confirmar` | `{ desafio_id, codigo }` | `{ ok: true, redirecionar }` + cookie. Código errado: 400 com `campos.codigo` e `detalhe.tentativas_restantes`. Mais de 5: 429 |
| `GET /entrar-hub?ticket=…` | — | Redireciona para o shell com sessão criada. Ticket inválido/vencido/reusado: 401 (página de erro). Na primeira entrada cadastra a empresa do IAHub e o usuário |
| `GET /link/:token` | — | Link de uso único (15 min) gerado no servidor (`backend/cli/primeiro-acesso.js`). Redireciona para o shell; usado/vencido: 401 |

Card do IAHub: `GET /api/ia-talk/entrar` (no IAHub) confere empresa, usuário e sistema, assina o ticket (Ed25519, 60 s, uso único;
chaves em `apps/IAHUB/data/ia-talk/`) e redireciona para `…/api/publico/entrar-hub`. Em desenvolvimento, `IA_TALK_URL` no `.env`
aponta o endereço do Talk (ex.: `http://127.0.0.1:3050/app/ia-talk/`).

Página de entrada (G1): `frontend/entrar.html`, servida em `/app/ia-talk/<apelido>` (já no simulado; no servidor real, C1). A tela lê o apelido do último trecho do endereço; aberta direto como `entrar.html`, usa `?apelido=`. No simulado o código é sempre `123456`; `?simular=email` mostra o envio pelo e-mail de reserva.

### 3.2 Sessão (`/api/admin`)

| Rota | Resposta / efeito |
|---|---|
| `GET /sessao` | `{ usuario: { id, nome, telefone_mascarado, administrador_plataforma }, empresa: { id, nome, apelido, logo_url }, papel, rotinas: [...], empresas_disponiveis: [{ id, nome, apelido, hub_empresa_id }], origem: 'telefone'\|'hub'\|'servidor', expira_em }` |
| `POST /sessao/empresa` | `{ empresa_id }` → troca o contexto (só empresas em `empresas_disponiveis`). A tela recarrega todas as abas |
| `POST /sair` | `{ ok, redirecionar }`. Na entrada pelo IAHub, o cliente encerra também a sessão central com `POST /api/logout` antes de abrir `/login.html`. Por telefone, retorna ao login da empresa. |

**Empresa por aba:** cada aba do shell tem a sua empresa. A tela envia `X-Talk-Empresa: <id>` em toda chamada de `/api/admin` (`TalkApi.cabecalhos()` para `fetch`/XHR diretos) e `auth.empresa` no socket. Vale só para aquele pedido, com o papel da pessoa naquela empresa. Sem vínculo ativo, ou empresa inativa: `403 sem_permissao`, nunca cai na empresa do cabeçalho. Sessão por telefone só aceita a própria empresa. Entrada pelo IAHub de usuário comum: em cada empresa valem as rotinas liberadas na IA Gestão para ela (`rotinas_empresas` no ticket); empresa não liberada não aparece nem abre, também ao trocar no cabeçalho. Tela nova não precisa fazer nada, desde que use `TalkApi`.

Rotinas (menu): `talk-painel`, `talk-canais`, `talk-mensagens`, `talk-eventos`, `talk-aplicacoes`, `talk-usuarios`, `talk-listas-destinatarios`, `talk-configuracoes`, `talk-auditoria`, `talk-empresas` (só plataforma).

`POST /api/v1/mensagens/:id/cancelar` exige token de aplicação com `mensagens:enviar` e cancela somente mensagens da própria aplicação e empresa, enquanto todas as partes estão em `aceita` ou `aguardando`. Retorna `{id, estado: "cancelada", partes_canceladas}`; se alguma parte já foi encaminhada, responde 409 sem cancelar as demais. O cancelamento permanece no histórico e não é reenviado automaticamente.

De onde vêm as rotinas da sessão: entrada pelo card do IAHub de **usuário comum** = as rotinas `talk-*` liberadas na
IA Gestão (Usuários › Permissões, por usuário e empresa; o ticket as leva). Administrador do IAHub e demais entradas
(telefone, link) = papel do Talk. A tela Início do shell monta os cards a partir do menu já filtrado por essas rotinas.

### 3.3 Cadastros

| Recurso | Rotas | Forma (`FORMAS`) | Filtros / busca |
|---|---|---|---|
| Empresas (plataforma) | `GET/POST /empresas`, `GET/PUT /empresas/:id` | `empresa` | `busca` (nome, apelido, CNPJ), `situacao`, `vinculo_hub=com\|sem` |
| Usuários da empresa | `GET/POST /usuarios`, `GET/PUT /usuarios/:id` | `usuario` + `telefone` completo (só nestas rotas, exigem a rotina de Usuários, para editar o celular — decisão de 23/12/2026; demais respostas só têm `telefone_mascarado`) | `busca` (nome, e-mail, celular), `papel`, `situacao` |
| Papéis | `GET /papeis` | `papel` | — |
| Sites autorizados | `GET/PUT /sites-autorizados` (`{ origens, versao }`) | `sitesAutorizados` | Só `https://host[:porta]`, sem caminho |
| E-mail de envio | `GET/PUT /email-envio`, `POST /email-envio/testar` | `emailEnvio` | Senha só entra; sai `senha_configurada`. Teste devolve `etapas: [{ etapa: dns\|porta\|autenticacao\|envio, ok, mensagem }]` (padrão "E-mail Geral" do IA Recruit) |
| Aplicações | `GET/POST /aplicacoes`, `GET/PUT /aplicacoes/:id` | `aplicacao` | `busca`, `situacao` |
| Tokens | `POST /aplicacoes/:id/tokens` → `{ token, registro, aviso }` (token completo **só aqui**); `DELETE /aplicacoes/:id/tokens/:tokenId` → revoga | `tokenAplicacao` | Rotação = gerar novo + revogar o antigo (dois válidos durante a troca) |
| Segredo do webhook | `POST /aplicacoes/:id/webhook/segredo` → `{ segredo, aviso }` | — | Mostrado uma vez |

Corpo de usuário: `{ nome, telefone (dígitos com DDI), email?, papel, situacao? }`.
Corpo de aplicação: `{ nome, descricao?, escopos: ['mensagens:enviar'|'mensagens:ler'|'eventos:ler'|'canais:ler'], canais_autorizados: [cn_…], webhook?: { url, ativo } }`. Aplicações integradas usam somente números institucionais; números individuais são recusados no cadastro e na API v1. A tela Aplicações só oferece canais com `tipo_numero = 'institucional'`; um vínculo antigo com número individual aparece como incompatível e sai da aplicação ao salvar (o canal não muda).

---

## 4. G2 — Canais

| Rota | Efeito |
|---|---|
| `GET /canais` | Lista (forma `canal`, com `tipo_numero`: `institucional` ou `individual`, §14). Filtros `busca`, `estado`, `provedor` |
| `POST /canais` | `{ nome, numero, provedor: 'wweb' }` (Meta → 400 até a G6). Nasce `parado`. `numero` com DDI e DDD, obrigatório e único entre os canais (com ou sem o nono dígito) → 409 `conflito` |
| `GET/PUT /canais/:id` | `PUT { nome?, numero?, empresas_vinculadas?: [{ id, padrao }] }`. Trocar `numero` só com o canal parado e sem sessão salva (senão 409) |
| `POST /canais/:id/conectar` | `parado` → `qr_pendente` (gera QR). Canal sem `numero` → 400 |
| `POST /canais/:id/desconectar` | → `parado` (mantém a sessão salva) |
| `POST /canais/:id/reconectar` | → `reconectando` |
| `POST /canais/:id/novo-qr` | Novo QR (o anterior deixa de valer) |
| `POST /canais/:id/limpar-sessao` | **Destrutiva**: exige `{ confirmar: true }`. Apaga a sessão; o celular lê QR de novo. A tela pede confirmação explícita, dizendo isso |
| `GET /canais/:id/qr` | `{ canal_id, estado, qr: dataURL\|null, expira_em }` (só em `qr_pendente`) |
| `POST /canais/:id/enviar-teste` | **C3.** `{ para_indice, texto }`: `para_indice` = posição (0, 1, …) em `numeros_teste_mascarados` — o número completo nunca passa pela tela; texto 1–1000. → `202` com `mensagemDetalhe` (`estado: 'aceita'`, `origem: 'teste_tela'`, `aplicacao: null`). `para_indice` ausente/não inteiro ou texto inválido → `400`; envio desligado ou canal não conectado → `409 conflito`; posição que não existe na lista → `403 sem_permissao` (com `campos.para_indice`). Os estados seguem pelo socket `mensagem:estado` (salas `painel` e `canal:<id>`) e por `GET /mensagens/:id` |
| `GET /canais/:id/log` | Página de `{ em, tipo, mensagem, mensagem_id?, texto? }`, mais recente primeiro. `texto` (e `mensagem_id`) só em linhas de mensagem enviada **pela empresa da sessão** — vem da mensagem, nunca do log (o log não guarda texto). O aviso `canal:log` traz só `mensagem_id`; a tela busca o texto em `GET /mensagens/:id` (detalhe traz `texto` completo; a lista, só a prévia). `tipo` ∈ `info, success, warning, error, received, sent, system` (mesmas cores do terminal do IA Command) |

Campos extras do canal (C2, aditivos): `modo_teste` (bool), `numeros_teste_mascarados`, `recebidas_descartadas`.
C3 (aditivo): `envio_habilitado` (bool) — começa `false` em produção (publicado desligado); a tela mostra o envio
desabilitado com o motivo enquanto estiver `false`.
**Regras do canal (26/11, migração 8):** `envio_modo` ∈ `desligado | teste | qualquer` e `recebimento_modo` ∈ `teste | todos`,
**independentes** (liberar o envio não passa a gravar as conversas de outros sistemas no mesmo número). `envio_habilitado`
(= envio ≠ desligado) e `modo_teste` seguem na resposta só por compatibilidade. `PUT /canais/:id` (só a plataforma) aceita
`envio_modo`, `recebimento_modo`, `numeros_teste_adicionar: [número digitado]` e `numeros_teste_remover: [posição]` (a lista
sai mascarada; sem duplicar com/sem o nono dígito). Cada mudança vira uma linha na auditoria (`canal.regra_envio`,
`canal.regra_recebimento`, `canal.numeros_teste`). Linha de comando equivalente: `cli/canal-teste.js --envio … --recebimento …`.
`PUT /canais/:id` aceita `modo_teste` e `numeros_teste` (só administração da plataforma). Em modo de teste, só as
mensagens dos números da lista entram no log/banco; das demais fica só a contagem.
**Número cadastrado (26/11, como no IA Command):** o número sai só mascarado (`numero_mascarado`). Se o QR for lido
por outro número, o Talk sai do WhatsApp (o aparelho some do celular), apaga a sessão, deixa o canal desligado e vai
para `erro` com o motivo no log. Canal antigo sem número recebe o número lido no primeiro pareamento.
Evento extra: `canal:mensagem` `{ canal_id, de_mascarado, tipo, em }` (mensagem aceita no modo de teste).

Canal compartilhado: `empresa_dona` configura; `empresas_vinculadas` usam o
número (como hoje no IA Command). `padrao: true` = canal que envia o código de
login daquela empresa.

**Quem pode ser vinculada (26/11, regra do IA Command):** `GET /canais/empresas-vinculaveis` →
`{ itens: [{ id, nome }] }`. Entrada pelo IAHub: empresas com o **IA Talk liberado** em que a pessoa
também tem a rotina `talk-canais` (administrador do IAHub dispensa a rotina, não a liberação) — lista
calculada e assinada pelo IAHub na entrada; liberou uma empresa nova, entra de novo no Talk. Sessão
local da plataforma: empresas ativas do Talk. Demais: só a própria empresa. `id` `hub:<n>` = empresa
do IAHub que ainda não existe no Talk: no `PUT` ela é criada já ligada ao IAHub (nunca duplica com a
entrada pelo card). Empresa nova fora da lista → 403; as já vinculadas continuam editáveis. Empresa
sem nenhum canal padrão recebe este como padrão.

### Socket.IO

Conexão: `TalkApi.socket()` (path `/app/ia-talk/socket.io`, namespace `/talk`; no real, autenticado pelo cookie da sessão).

| Direção | Evento | Corpo |
|---|---|---|
| cliente → servidor | `canal:assinar` | `{ canal_id }` (recebe na hora o estado e, se houver, o QR) |
| cliente → servidor | `canal:sair` | `{ canal_id }` |
| cliente → servidor | `painel:assinar` | `{}` |
| servidor → cliente | `canal:estado` | `{ canal_id, estado, em, detalhe? }` |
| servidor → cliente | `canal:qr` | `{ canal_id, qr, expira_em }` (renova sozinho) |
| servidor → cliente | `canal:log` | `{ canal_id, em, tipo, mensagem }` |
| servidor → cliente | `mensagem:estado` | `{ id, estado, em }` |
| servidor → cliente | `painel:atualizado` | mesmo corpo de `GET /painel` |
| servidor → cliente | `erro` | `{ codigo, mensagem }` |

A tela **sempre** carrega o estado inicial pela API e usa o socket só para
atualizar; se o socket cair, consulta a API a cada 30 s (padrão do chat do IA Service).

---

## 5. G3 — Painel, histórico e eventos

| Rota | Detalhe |
|---|---|
| `GET /painel` | Forma `painel`: `canais { total, conectados, com_problema }`, `mensagens_hoje { enviadas, recebidas, falhas }`, `fila { aguardando, desconhecidas }`, `tempo_medio_envio_ms` (pode ser `null`), `pendencias: [{ tipo, gravidade: alta\|media\|baixa, mensagem, link }]`, `atualizado_em` |
| `GET /mensagens` | Forma `mensagemResumo`. Filtros: `de`, `ate` (AAAA-MM-DD), `canal_id`, `provedor`, `aplicacao_id` (`nenhuma` = sem aplicação), `direcao` (`entrada`\|`saida`), `tipo`, `estado` (vários com `\|`), `apenas_falhas=1`, `correlacao_id` (contém), `destinatario` (número completo digitado; resposta mascarada), `busca` (prévia, id, correlação) |
| `GET /mensagens/:id` | Forma `mensagemDetalhe`: + `historico_estados [{ estado, em, detalhe }]`, `metadados`, `anexos [{ id, nome, mime, tamanho }]` |
| `GET /mensagens/exportar` | Mesmos filtros; CSV (`;`, UTF-8 com BOM), mais recentes primeiro; até 10.000 linhas no servidor real e 200 no simulado. Telefone mascarado; célula iniciada por = + - @ ganha apóstrofo. Auditoria `mensagens.exportadas`. Exige rotina `talk-mensagens` |
| `POST /mensagens/:id/reenviar` | Só `desconhecida`/`falhou` (senão 409) |
| `POST /mensagens/:id/dar-como-falha` | Idem |
| `GET /eventos` | Forma `evento`: `entrega { situacao, tentativas, proxima_tentativa_em, ultimo_status_http }`. Filtros `tipo`, `aplicacao_id`, `situacao`, `de`, `ate`, `busca` |
| `GET /eventos/:id` | + `corpo` (o que foi enviado ao consumidor) e `tentativas [{ em, status_http, duracao_ms }]` |
| `POST /eventos/:id/reentregar` | Volta para `pendente` |
| `GET /auditoria` | Forma `auditoria` (`ip_mascarado`). Filtros `acao` (prefixo), `usuario_id`, `de`, `ate`, `busca` |

A prévia de mensagem já vem resumida e sem dado sensível; a tela não recebe o texto completo na lista.

---

## 6. G5 — API oficial v1 (integradores)

Especificação: `docs/openapi-v1.yaml`. Resumo:

| Rota | Descrição |
|---|---|
| `GET /v1/modelos-noticias` | Modelos ativos de notícias autorizados para a aplicação (`mensagens:enviar`) |
| `GET /v1/listas-destinatarios` | Listas de destinatários disponíveis para disparo (`mensagens:enviar`) |
| `POST /v1/listas-destinatarios/:id/enviar` | Dispara lote para lista de destinatários (`mensagens:enviar`) |
| `POST /v1/mensagens` | Cabeçalhos: `Authorization: Bearer`, **`Idempotency-Key` obrigatório** (24 h), `X-Correlation-Id` opcional. Corpo `{ canal, para, tipo, texto?, legenda?, arquivo?: { nome, mime, base64 \| url \| midia_id }, metadados? }`. Resposta **202** `{ id, estado: 'aceita', canal, criada_em, correlacao_id, aviso }` |
| `POST /v1/mensagens/:id/cancelar` | Cancela mensagem ainda em `aceita` ou `aguardando` (`mensagens:enviar`) |
| `GET /v1/mensagens/:id` | `{ id, estado, canal, para_mascarado, tipo, correlacao_id, criada_em, atualizada_em, historico_estados }` |
| `GET /v1/midias/:id` | Baixa mídia da empresa em base64 (`mensagens:ler`). Com a proteção "Leitura entre aplicações" ligada, o arquivo que não foi enviado nem entregue à aplicação → 404 |
| `POST /v1/lotes` | Envia lote de mensagens por modelo ou texto (`mensagens:enviar`, token de aplicação ou do modelo) |
| `GET /v1/lotes` | Lista lotes enviados pelo token (`mensagens:ler`) |
| `GET /v1/lotes/:id` | Consulta detalhe e itens do lote (`mensagens:ler`) |
| `GET /v1/canais` | **30/11.** Canais que a aplicação pode usar (institucionais, em `canais_autorizados` e da empresa): `{ itens: [{ id, nome, numero_mascarado, estado, envio_habilitado, envio_modo }] }`. Escopo `canais:ler`. O integrador descobre o `id` sem vê-lo na tela (o IA Service usa o único canal quando houver só um) |
| `GET /v1/canais/:id/estado` | `{ id, estado, estado_desde, capacidades }` |
| `POST /v1/conversas` | **Uso restrito (sistema de origem).** Abre ou vincula conversa por chamado (`conversas:criar`) |
| `GET /v1/conversas` | **Uso restrito (sistema de origem / automação).** Lista conversas vinculadas à aplicação (`conversas:ler`) |
| `GET /v1/conversas/:id` | **Uso restrito (sistema de origem / automação).** Detalhe da conversa vinculada (`conversas:ler`) |
| `POST /v1/conversas/:id/mensagens` | **Uso restrito (automação / Jaade).** Envia resposta da automação na conversa (`mensagens:enviar`, `Idempotency-Key`) |
| `POST /v1/conversas/:id/encerrar` | **Uso restrito (automação / Jaade).** Encerra conversa atendida pela automação (`mensagens:enviar`) |
| `POST /v1/conversas/:id/transferir` | **Uso restrito (automação / Jaade).** Transfere conversa para atendimento humano (`atendimento:transferir`, `Idempotency-Key`) |
| `POST /v1/consultores/sessao/encerrar` | **Uso restrito (automação / Jaade).** Encerra sessão emergencial do consultor (`mensagens:enviar`) |
| `GET /v1/consultores` | **Uso restrito (automação / Jaade).** Lista consultores elegíveis da empresa (`atendimento:transferir`) |
| `GET /v1/setores` | **Uso restrito (automação / Jaade).** Lista setores humanos elegíveis da empresa (`atendimento:transferir`) |
| `GET /v1/transferencias/indicadores` | **Uso restrito (automação / Jaade).** Indicadores de transferências da aplicação (`atendimento:transferir`) |
| `GET /v1/transferencias/:id` | **Uso restrito (automação / Jaade).** Consulta detalhe da transferência (`atendimento:transferir`) |
| `GET /v1/retornos` | **Uso restrito (sistema de origem).** Busca retornos pendentes de confirmação (`conversas:ler`) |
| `POST /v1/retornos/confirmar` | **Uso restrito (sistema de origem).** Confirma recebimento de retornos (`conversas:ler`) |
| `GET /v1/eventos?depois=<cursor>` | *(Planejada, ainda não implementada no código)* Recuperar o que o webhook não entregou: `{ itens, proximo_cursor, tem_mais }` |

* Mesma chave + mesmo corpo → mesma resposta (`Idempotent-Replayed: true`). Mesma chave + outro corpo → 409 `idempotencia_conflito`.
* **C3 (26/11), como está no servidor real:**
  - Token `Authorization: Bearer tk_live_…` da tela Aplicações. Escopos: `mensagens:enviar` (POST), `mensagens:ler` (GET mensagem), `canais:ler` (estado do canal). O canal precisa ser institucional, estar em `canais_autorizados` da aplicação **e** a empresa da aplicação precisa usá-lo → senão 403 `canal_nao_autorizado`.
  - **Só texto** por enquanto (até 4096 caracteres); outro `tipo` → 422 `recurso_nao_suportado`. `GET /canais/:id/estado` devolve as capacidades **reais de envio** (imagem/documento/áudio `false` até a C3b) e `envio_habilitado`.
  - Envio desligado no canal → 422 `envio_desligado`. Canal parado → 422 `canal_desconectado`. Canal ligado mas reconectando → aceita e espera na fila (`aguardando`); sem sair em 24 h → `falhou`.
  - Canal em modo de teste: só os números da lista → senão 403 `sem_permissao` (`campos.para`).
  - `X-Correlation-Id` (até 128) vira `correlacao_id`. `metadados`: objeto JSON até 4 KB.
  - Limite: 120 pedidos/min **por aplicação** (`X-RateLimit-*`, 429 + `Retry-After`).
  - Ritmo de saída por canal: uma mensagem por vez, 3 a 5 s entre elas (protege o número no WhatsApp Web). Resultado incerto → `desconhecida` (nunca reenviada sozinha; recibo posterior do WhatsApp corrige para enviada/entregue/lida).
* Tela (sessão): `GET /mensagens` (filtros do §5), `GET /mensagens/:id`, `POST /mensagens/:id/reenviar` (`falhou`/`desconhecida`), `POST /mensagens/:id/dar-como-falha` (só `desconhecida`), `GET /painel`. Socket: `painel:assinar` entra na sala do **painel da própria empresa**; `mensagem:estado` vai para a sala do canal e do painel da empresa dona da mensagem.
* Limites: cabeçalhos `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; acima → 429 + `Retry-After`.
* Texto formatado: marcação do WhatsApp (`*negrito*`, `_itálico_`, `~riscado~`, ` ```mono``` `). Recurso que o canal não tem → 422 `recurso_nao_suportado` (sem converter nem trocar de canal).

### Webhooks do Talk para o consumidor

```
POST <url da aplicação>
Content-Type: application/json
X-Talk-Evento-Id: evt_…
X-Talk-Timestamp: 1764072000
X-Talk-Assinatura: sha256=<hex>      HMAC-SHA256(segredo, "1764072000.<corpo cru>")

{ "id": "evt_…", "tipo": "mensagem.estado_alterado", "em": "…", "dados": { "mensagem_id": "msg_…", "estado": "lida", "correlacao_id": "…" } }
```

Tipos: `mensagem.recebida`, `mensagem.estado_alterado`, `canal.estado_alterado`, `conversa.responsavel_alterado`.
Garantia **pelo menos uma vez**: deduplicar por `X-Talk-Evento-Id`. Rejeitar timestamp com mais de 300 s. Responder 2xx em até 10 s.
Novas tentativas: 1 min, 5 min, 15 min, 1 h, 3 h, 6 h (até 24 h), depois `esgotado`; ficam em `GET /v1/eventos` por 7 dias.
Ordem garantida só dentro da mesma conversa.

#### C4 no servidor real — automação de atendimento (Jaade, 16/12/2026, migração 26; desligado por padrão)

Aprovado pelo responsável em 16/12 (docs/continuidade-jaade-claude.md, P1/D1). Sem configuração nada muda.

* **Setor atendido por automação:** `setores.automacao_aplicacao_id`, uma aplicação da mesma empresa (trigger `aplicacao_fora_da_empresa`). Só vale se a aplicação estiver **pronta**: ativa, `webhook_ativo = 1`, com URL e segredo, e autorizada no canal (`aplicacao_canais`). Ainda não há tela; a configuração é por cadastro técnico.
* **Responsável automação:** `conversas.automacao_aplicacao_id` (quem responde agora), `responsavel_versao` (sobe a cada troca) e `automacao_ultima_aplicacao_id`. Uma conversa sem pessoa que entra no setor (abertura, menu, setor padrão por tempo, transferência sem pessoa) passa à automação. Assumir, transferir para pessoa ou setor sem automação, devolver, encerrar e reabrir tiram a automação. **Devolver não a religa**; a volta é explícita (transferir ao setor dela). Na API v1, `na_fila` é `false` enquanto a conversa está com a automação; `com_esta_aplicacao` e `responsavel_versao` aparecem em `GET /v1/conversas/:id`.
* **Eventos (fila `webhook_eventos`, gravada na mesma transação do fato):**
  - `conversa.responsavel_alterado`: `dados = { conversa: { id, protocolo, canal, situacao, setor }, responsavel: { tipo: automacao|pessoa|fila, … }, com_esta_aplicacao, responsavel_versao, motivo }`, para a aplicação de antes e a de depois. Motivos (texto livre, sem enum fechado): `conversa_aberta`, `assumida`, `devolvida`, `transferida`, `transferida_em_lote`, `transferida_pela_automacao`, `encerrada`, `reaberta`, `automacao_indisponivel`, `contato_nao_autorizado`, `automacao_sem_resposta`.
  - **Código de verificação (Jaade F02, 17/12):** com a conversa na automação, mensagem de texto que é só 6 dígitos (`lib/codigo-verificacao.js`, mesmo critério do consumidor do IA Service) vai **com o código** em `mensagem.recebida.dados.mensagem.texto`, mas o item da conversa guarda só "Código de verificação informado (oculto pelo IA Talk)." (Central, leitura pela API, encaminhamento F07 e Terminal não veem o código). Depois de `entregue`/`esgotado`, o corpo guardado do evento também troca o código pelo aviso. No número compartilhado, o texto do código não vai ao IA Command na decisão (ele só usa palavras fixas). Com pessoa no atendimento, 6 dígitos ficam como mensagem comum.
  - `mensagem.recebida`: só enquanto a conversa está com a automação. `dados = { conversa: { id, protocolo, canal, responsavel_versao }, contato: { id, nome, telefone }, mensagem: { id, tipo, texto, em, citada: null, midia: { id, nome, mime, voz, disponivel, tamanho, motivo } | null } }`. Desde 23/12/2026 (aditivo): `midia.voz=true` em nota de voz; `midia.disponivel=false` quando o arquivo **não** foi guardado (grande, tipo recusado, download falhou) — o `id` serve só para auditoria e não é anexo utilizável; `motivo` diz por quê (`null` quando disponível). O telefone vai completo porque a identificação do solicitante depende dele (só para a aplicação da empresa, por webhook assinado). `citada` (F07) = `{ item_id, direcao }` quando o cliente cita uma mensagem **desta** conversa (comparação pelo ID final do WhatsApp, correspondência única); senão `null`.
    - **Transcrição de áudio (Fase 4, 23/12/2026, aditivo):** em mensagem com áudio, `mensagem.transcricao = { status, texto }`, com `status` ∈ `ok` | `falhou` | `desligada` (`texto` só com `ok`). Mensagens sem áudio não trazem o campo. Com a transcrição ligada na empresa (Configurações › Transcrição de áudio, tabela `transcricao_config`, chaves cifradas), o evento do áudio espera a transcrição antes de sair (no máximo 90 s); os eventos seguintes da mesma conversa esperam atrás dele, então a ordem se mantém. Se a espera vencer, o evento sai com `status: falhou`. O `tipo` continua `audio` (auditoria) e a transcrição também aparece na Central (`midia.transcricao` na forma pública da mídia, §10.2). Só áudio de conversa com automação é transcrito. O corpo guardado depois da entrega sai com credenciais protegidas também na transcrição. No evento `consultor.chamado` (consultor abrindo chamado pela Jaade) vale o mesmo: com a sessão de abertura ativa, áudio e vídeo do consultor também são repassados (antes eram descartados); voz sem sessão, com a transcrição ligada, só vira evento se o texto transcrito for o pedido de abertura. Senão, o consultor recebe o aviso de sempre. A ordem entre eventos do mesmo consultor é mantida enquanto um áudio espera a transcrição.
  - Repetição da mesma mensagem não gera evento novo (chave por canal e ID do provedor). Corpo guardado por 7 dias e apagado junto com a conversa.
* **Entrega:** `backend/webhooks/despachante.js`, com os cabeçalhos e a assinatura acima (`lib/assinatura`) e a agenda `lib/reentrega` (410 = esgotado). Webhook desligado depois de enfileirar não gasta tentativa. Um evento espera os anteriores da mesma conversa. `GET /v1/eventos` **ainda não existe**.
* **`POST /v1/conversas/:id/mensagens`** (escopo `mensagens:enviar`, `Idempotency-Key` obrigatório): `{ texto, responsavel_versao }` → 202 igual a `POST /v1/mensagens` **mais** (aditivo, 17/12) `conversa: { id, responsavel_versao }` (versão em que foi aceita) e `item: { id }` (item da conversa; é o `citada.item_id` que volta em `mensagem.recebida` quando o cliente cita esta resposta). A repetição com a mesma `Idempotency-Key` e o mesmo conteúdo devolve o mesmo corpo com `Idempotent-Replayed: true`, sem segundo envio; com outro conteúdo, 409 `idempotencia_conflito`. A conversa precisa estar aberta, sem pessoa, com **esta** automação e na mesma versão; senão **409 `conflito`** com `detalhe: { motivo: 'responsavel_alterado', responsavel_versao, situacao }` e nada é enviado. Conversa de outra aplicação ou empresa → 404. O item entra na conversa com autor `ia`.
* **Consultor no número com automação:** mensagem de usuário ativo da empresa que atende o canal (telefone de `usuarios`, vínculo ativo em `membros`) não vira conversa de cliente nem evento; aparece só um aviso no Terminal, sem número (`atendimento/consultores.js`). `@lid` sem telefone não é tratado como consultor.
* **Conferência no envio final (contrato v1.1 §5):** a resposta aceita leva `metadados.automacao = { aplicacao_id, responsavel_versao }`. O despachante da C3 confere a conversa **imediatamente antes de ir ao canal**, também nas novas tentativas: fechada, com pessoa, com outra automação ou em outra versão → `cancelada` ("Descartada antes do envio…"), nada sai. `cancelada` não volta pelo reenvio manual.
* **Autorização em cada entrega de webhook:** antes de cada tentativa, inclusive reentrega, o despachante confere de novo a aplicação (ativa, webhook ligado, URL e segredo), a empresa e a autorização no canal da conversa. Sem autorização: não envia, `ultimo_erro = 'nao_autorizado'`, **não gasta tentativa** e volta a tentar na agenda; autorizada de novo, entrega.
* **Telefone completo:** só no corpo de `mensagem.recebida` **enquanto não foi entregue**. Ao chegar a `entregue` ou `esgotado`, o corpo guardado troca o telefone pela versão mascarada. Nenhum log, aviso do Terminal ou `ultimo_erro` leva o número.
* **O que nunca vira `mensagem.recebida` (F01.3):** mensagem própria e eco (`fromMe`), status, tipos de sistema, resposta feita pelo celular (`registrarSaidaExterna`), eco do envio do próprio Talk, envio de outra aplicação ao mesmo cliente, repetição do mesmo ID do provedor e mensagem de consultor. Ponta a ponta pelo supervisor com o provedor simulado: uma entrada, um evento.
* **Escopo `atendimento:transferir` (F06.1/F06.2):** nenhuma aplicação recebe por padrão. Libera `GET /v1/consultores`, `POST /v1/conversas/:id/transferir`, `GET /v1/transferencias/:id` e `GET /v1/transferencias/indicadores`.
* **`GET /v1/consultores?setor=&nome=`:** pessoas ativas, com vínculo ativo na empresa **do token** e em pelo menos um setor ativo. `setor` aceita código ou id; `nome` é um trecho (sem acento e sem caixa); até 50. Resposta `{ itens: [{ id, nome, telefone (mascarado), setores: [{ codigo, nome }], disponibilidade: 'desconhecida' }], setor: { codigo, nome } | null }`. A disponibilidade é sempre `desconhecida` porque o servidor não guarda presença (§9.2 só no simulado). Setor desconhecido ou de outra empresa → `{ itens: [], setor: null }`, sem revelar se existe.
* **`POST /v1/conversas/:id/encerrar`** (Jaade, 24/12; escopo `mensagens:enviar`): `{ responsavel_versao, motivo? (até 200) }`. A automação encerra a conversa que atende, depois de entregar o número do chamado. Exige o mesmo estado de `POST …/mensagens` (aberta, sem pessoa, com esta automação e na mesma versão); senão 409 `responsavel_alterado`. 200 `{ resultado: "encerrada", conversa }`; já encerrada por ela → 200 `{ resultado: "ja_encerrada" }` com `Idempotent-Replayed: true`. Sem a mensagem fixa de encerramento; no número compartilhado o IA Command volta a responder com o menu "1/2/3" armado. Na Central, a conversa aparece como **Encerramento automático** (`conversaResumo.encerramento = "automatico"`; encerrada por pessoa = "atendente").
* **`POST /v1/consultores/sessao/encerrar`** (Jaade, 24/12; escopo `mensagens:enviar`): `{ canal, consultor }`. Fim da abertura emergencial do consultor (chamado avisado ou cancelado): encerra a sessão de chamado dele no canal e, no número compartilhado, devolve o número ao IA Command com o menu "1/2/3" armado. Canal precisa estar autorizado para a aplicação (403 `canal_nao_autorizado`) e o consultor ativo na empresa dela (404). 200 `{ sessao_encerrada, ia_command }`.
* **`POST /v1/conversas/:id/transferir`** (`Idempotency-Key` **obrigatória**): `{ setor, consultor?, motivo (até 500), responsavel_versao }`. Exige o mesmo estado de `POST …/mensagens`: aberta, sem pessoa, com esta automação e na mesma versão; senão 409 `responsavel_alterado`. O canal precisa estar autorizado (senão 403 `canal_nao_autorizado`). O setor precisa existir, estar ativo, atender pelo número e **não** ser atendido por automação. O consultor precisa estar no setor, ativo e autorizado no número ou grupo (as mesmas regras da transferência humana). Erros de dado → 400 com `campos.setor`, `campos.motivo` ou `campos.consultor`.
  - **Efeito:** a conversa vai para a **fila do setor** sem pessoa, a automação sai, a versão sobe, a aplicação recebe `conversa.responsavel_alterado` com `motivo: 'transferida_pela_automacao'` e `responsavel: { tipo: 'fila' }`, e o histórico ganha um evento com o setor, o consultor pedido, o motivo e a reserva. Grava uma linha em `transferencias_automacao` (migração 27).
  - **Resposta 202:** `{ resultado, transferencia, conversa (como GET /v1/conversas/:id), responsavel_versao, consultor, notificacao }`. `resultado` = `transferencia.situacao` (`aguardando` no 202). `consultor` = `transferencia.consultor_solicitado`. `notificacao.situacao` vale `enfileirada` (com `mensagem_id`; **antes chamada `aceita`**, renomeada para não se confundir com o aceite), `nao_enviada` (com `motivo`: `sem_permissao` em canal de teste, `envio_desligado`, `canal_desconectado` ou `sem_telefone`) ou `sem_consultor`. **202 não é aceite humano.**
  - **Notificação individual:** uma mensagem pelo mesmo canal ao telefone do consultor, com origem `automatica`, só com cliente (nome), protocolo, setor, motivo e, com reserva, o prazo. Não leva o telefone do cliente nem link de login; o consultor abre o portal. O despachante a descarta se, antes de sair, a conversa fechar, mudar de versão ou a transferência já tiver sido decidida. Sem envio possível, a **contingência é a fila do setor**, e a resposta e o histórico dizem por quê.
  - **Idempotência (C1):** a chave fica gravada com a impressão do pedido (conversa, `responsavel_versao`, setor, consultor, motivo). Mesma chave e mesmo pedido → **200 `Idempotent-Replayed`** com a **transferência original** e a situação dela agora, sem novo efeito nem novo aviso. Mesma chave e qualquer diferença → **409 `idempotencia_conflito`**. A autorização (empresa e canal) é conferida **antes** de reconhecer a repetição. Outra chave com versão antiga → 409 `responsavel_alterado`. Sem chave → 400.
* **`transferencia` (formato público, também nos eventos):** `{ id, situacao, conversa, setor: { codigo, nome }, consultor_solicitado: { id, nome } | null, consultor_efetivo: { id, nome } | null, motivo, prazo_em | null, reservada, recusa: { motivo, por: { id, nome } } | null, cancelamento_motivo | null, notificacao | null, versao_origem, versao_transferencia, criada_em, decidida_em | null, segundos_ate_decisao | null }`. Sem telefone.
* **Ciclo (F06.2):** `aguardando` → `aceita` | `recusada` | `expirada` | `cancelada`, uma vez só (UPDATE condicionado a `aguardando`; quem perde a corrida não grava nem emite evento). Uma transferência aberta por conversa.
  - **Aceita:** alguém recebeu a conversa (assumiu, ou foi transferida a uma pessoa). `consultor_efetivo` = quem recebeu, pedido ou não.
  - **Recusada:** o consultor pedido (ou a supervisão) recusou no portal, `POST /api/atendimento/conversas/:id/transferencia/recusar { motivo }` (1 a 500, obrigatório). A conversa continua na fila do setor, agora para todos.
  - **Expirada:** venceu o prazo sem decisão. Roda no ciclo de vencimento que já existe (`iniciarBatimentos`, junto de `vencerTriagens`); não há agendador novo. A conversa continua na fila do setor para todos.
  - **Cancelada:** a conversa mudou de outro jeito (encerrada, transferida a um setor, voltou à automação); `cancelamento_motivo` traz o motivo da troca.
* **Prazo de aceite (por empresa e setor):** `distribuicao.transferencia_aceite_min` na política da empresa e na configuração do setor (herda como os demais blocos), de 0 a 1440, **padrão 0 = sem prazo, sem reserva, sem expiração**. Com prazo **e** consultor pedido, a conversa fica **reservada**: só ele a vê na Fila e só ele (ou a supervisão) assume; os demais a veem em Abertas. Recusa ou expiração desfazem a reserva (redirecionamento à fila). Sem consultor pedido, o prazo só gera a expiração.
* **Eventos de decisão** (webhook, mesma fila, assinatura e ordem por conversa do C4), só para a aplicação que pediu: `transferencia.aceita`, `transferencia.recusada`, `transferencia.expirada`, `transferencia.cancelada`. `dados = { transferencia, conversa: { id, protocolo, canal, situacao, responsavel: { tipo: automacao|pessoa|fila, … }, responsavel_versao }, na_fila }`. Um evento por transferência e situação (`chave = transferencia:<id>:<situacao>`). Quando a decisão troca o responsável (aceite, cancelamento), `conversa.responsavel_alterado` vem **antes**, e a aplicação que pediu também o recebe (ela já não é a automação da conversa). Recusa e expiração não trocam o responsável, então não mudam a versão. O Talk só informa o fato, uma vez: escalonar, avisar o cliente ou outra pessoa é da F09 (Anthropic).
* **`GET /v1/transferencias/:id`:** a transferência no formato público, só da aplicação dona (senão 404). Serve para reconciliar.
* **`GET /v1/transferencias/indicadores?de=AAAA-MM-DD&ate=AAAA-MM-DD`:** só da aplicação do token. `{ total, por_situacao: { aguardando, aceita, recusada, expirada, cancelada }, aceitas_pelo_solicitado, tempo_medio_aceite_s }` (`ate` exclusivo).
* **F07 — atendimento pelo WhatsApp do consultor (desligado por padrão):** `distribuicao.intermediacao_whatsapp` (política da empresa → setor, padrão `false`). Módulos `atendimento/intermediacao.js` (interpretação e textos) e `servico.js` (`_mensagemDoConsultor`, `_encaminharAoConsultor`, `_iniciarIntermediacao`).
  - **Provedor:** a mensagem recebida traz `citada: { id, id_provedor, de_mim } | null` (`getQuotedMessage` do whatsapp-web.js; falha na leitura = `null`). Só em conversa individual.
  - **Ida (cliente → consultor):** ao assumir ou receber a conversa por transferência, o responsável recebe pelo número da empresa um início com o código (#número do protocolo) e as 3 últimas mensagens do cliente. Depois, cada nova mensagem do cliente chega como `#123 Nome: texto`. Arquivo do cliente **não vai** ao celular: só "enviou um arquivo (tipo)… veja no portal". Metadados `intermediacao: { conversa_id, item_id, consultor_id, responsavel_versao, tipo }` (`tipo` = `inicio` | `cliente`).
  - **Volta (consultor → cliente):** só para conversas abertas **dele** (responsável atual), no mesmo canal e empresa, em setor com a intermediação ligada. Identificação **obrigatória**: citar uma mensagem que o Talk encaminhou a **ele** por este canal (ID final do WhatsApp + telefone de destino), ou o código `#123`/`#2026-000123`. Nunca pela última conversa ou por haver uma só.
  - **Nota x resposta:** citando a mensagem do cliente → resposta (`!texto` → nota); `#protocolo texto` → resposta; `!protocolo texto` → nota interna (só histórico; o consultor recebe confirmação "Nota interna registrada… Não foi ao cliente"); citando um **aviso** do Talk (início do atendimento ou transferência) → sempre nota interna, nunca resposta; com `#` explícito citando aviso → bloqueio `citacao_de_aviso`. A resposta usa as mesmas regras do portal (`responder`, sem assumir da fila), sai pelo número da empresa, fica no histórico com autor = consultor e `metadados.via = 'whatsapp_consultor'` + `metadados.consultor = { id, responsavel_versao }`. Pelo WhatsApp nunca assume da fila.
  - **Bloqueios** (nada ao cliente; o consultor recebe ajuda com a lista dos atendimentos dele, sem telefone de cliente): `sem_identificacao`, `citacao_invalida` (citada não é dele, de outro canal ou desconhecida), `codigo_desconhecido`, `codigo_ambiguo` (mesmo número em anos diferentes → protocolo completo), `codigo_divergente` (código ≠ conversa citada), `sem_responsabilidade` (não é mais o responsável ou encerrada), `midia` (arquivo/áudio do consultor), `vazia`, `marcador_invalido` (começa com `#`, ou `!` seguido de número/`#`/`-`, fora do formato exato `#123 texto`: pontuação colada `#45: oi`, código incompleto `#2026- oi`, `# oi`; avaliado **antes** da citação, nunca ignorado em favor dela), `citacao_de_aviso`, ou o erro de envio do portal. Consultor sem atendimentos, sem citação e sem código → silêncio (como a regra J1).
  - **Quem é consultor:** usuário ativo com vínculo ativo na empresa do canal, pelo telefone (`consultores.js`). `@lid` sem telefone, telefone de outra empresa ou desconhecido não é consultor. Com a intermediação ligada, mensagem de consultor **nunca** vira conversa de cliente.
  - **Logs/Terminal:** só o nome do consultor e o código do motivo; sem telefone e sem texto.
  - **Conferência na saída (auditoria C7.3–C7.5):** antes de **cada** tentativa (inclusive novas tentativas), sem `await` entre a conferência e `encaminhada`, o despachante chama `conferirIntermediacao` (ligado em `servidor.js` a `atendimento.conferirSaidaIntermediacao`). Confere: canal ainda de atendimento da mesma empresa; conversa aberta, no mesmo canal, com o mesmo responsável **e a mesma `responsavel_versao`** (ida e volta ao mesmo consultor também invalida); intermediação ligada no setor atual (aviso: na empresa); consultor com usuário e vínculo ativos; destino = telefone **atual** do cadastro. Aviso ao consultor guarda `intermediacao_aviso.conversas = [{ id, versao }]` dos atendimentos citados no texto e é descartado se algum mudou. Aviso de transferência (F06.1): telefone atual do consultor solicitado. Falhou → `cancelada` com o motivo; sem a conferência ligada, mensagem F07 não sai (fail-closed). Resposta do consultor descartada → evento no histórico ("Resposta de X pelo WhatsApp não foi enviada ao cliente: motivo"), aviso ao consultor (se ainda puder receber) e registro no Terminal sem telefone nem texto. A transferência em lote também sobe a `responsavel_versao`. Respostas pelo portal não passam por essa conferência (fluxo normal preservado).
  - **Fila de envio:** desempate por ordem de entrada (`rowid`) no mesmo milissegundo (antes, `id` aleatório).
* **Reversão sem perda de fila (17/12):** conversa aberta com automação cuja aplicação deixou de estar pronta (desativada, webhook desligado, sem autorização no canal) ou cujo setor não aponta mais para ela volta para a **fila do setor**: versão sobe, `conversa.responsavel_alterado` com `motivo: 'automacao_indisponivel'` e `responsavel: { tipo: 'fila' }`, evento no histórico, transferência em aberto cancelada. Acontece na próxima mensagem do cliente (antes de gravá-la) e no batimento existente (`vencer`, a cada minuto; sem agendador novo). Mensagens e eventos ficam; respostas automáticas pendentes são descartadas na saída pela versão. Religar a automação não devolve a conversa a ela (só conversas novas). IA Service fora do ar **não** solta a conversa por padrão (a aplicação continua pronta; os eventos esperam a reentrega) — ver contingência abaixo.
* **Contatos autorizados por setor (17/12, sem migração, desligada por padrão):** a automação só atende contatos listados em `setores.distribuicao.automacao_contatos` (array de textos só com dígitos e DDI, 12 ou 13 posições, ex. `"5565988881001"`; até 50; lido só do próprio setor, nunca herdado). A lista é validada **inteira e antes** da normalização de telefones: um item fora do formato (letras, espaços, sinais, não texto) ou mais de 50 itens **rejeitam a configuração toda** — nada é filtrado nem cortado; a API de setores devolve `automacao_contatos_total: 0` e `automacao_contatos_invalida: true`. A comparação com o contato mantém a regra do nono dígito. Lista ausente, vazia, rejeitada ou sem correspondência = **ninguém** entra na automação; o contato segue o atendimento normal (fila/pessoas). Conferido na abertura da conversa, na troca de setor, na entrada de cada mensagem, antes do despacho de resposta da automação (descartada como obsoleta) e antes de cada entrega/reentrega de `mensagem.recebida` (situação `esgotado`, `ultimo_erro: fora_da_automacao`, corpo mascarado). Removido da lista durante a conversa: na próxima mensagem ou no batimento (≤ 1 min) a conversa volta à fila com histórico e `conversa.responsavel_alterado` `motivo: contato_nao_autorizado`; `POST /v1/conversas/:id/mensagens` da aplicação responde 409 `conflito/responsavel_alterado`. Voltar à lista vale só para conversas novas. A API de setores não devolve a lista (só `automacao_contatos_total`) e recusa gravá-la; a lista é mantida direto no banco pelo responsável. Remetente `@lid` (sem número) não vira conversa nem automação. Logs e Terminal não mostram número completo.
* **Contingência por falta de entrega (17/12, desligada por padrão):** `distribuicao.automacao_contingencia_min` (0–1440, padrão 0 = desligada; herdável). Ligada, se um `mensagem.recebida` da versão atual da conversa estiver pendente/falhando/esgotado há mais que o prazo, a conversa volta à fila humana (`motivo: automacao_sem_resposta`, histórico) e o evento não é mais entregue. **Depois do aceite (piloto 1.0, 17/12):** também volta à fila se o evento foi entregue (2xx) e a automação não respondeu nada na conversa (nenhuma resposta aceita em POST /v1/conversas/:id/mensagens) dentro do prazo. Cobre falha do IA Service no processamento, no banco ou no envio da resposta. Não envia mensagem automática ao cliente.
* **Transferência em lote (17/12):** igual à individual — `_trocarResponsavel` (versão, `conversa.responsavel_alterado` com `motivo: 'transferida_em_lote'` às aplicações envolvidas, fecha transferência da automação em aberto) e, com a F07 ligada, início ao novo responsável. Pessoa → pessoa não envolve aplicação (nenhum evento), como na individual.
* **Conhecido e pendente:** setor da automação deve ficar com rodízio e alertas desligados (eles tratam a conversa como fila). Não há tela para o prazo, para a chave da intermediação nem botão de recusa no portal (só a API). Aceite/recusa pelo WhatsApp não existe (só pelo portal). Anexo do consultor pelo WhatsApp não é repassado. A presença real do atendente ainda não existe. A transferência em lote (inativação) só move conversas que já têm pessoa.

---

## 7. Provedor (interface interna, G6)

`backend/provedores/interface.js`: `ProvedorBase` (EventEmitter), `capacidades()`,
`iniciar()`, `parar()`, `estado()`, `enviar(envelope)`, `processarWebhook({ cabecalhos, rawBody })`.
Capacidades: `texto, formatacao, imagem, documento, audio, video, grupos, modelos, janela_24h, recibos { enviada, entregue, lida }, qr, max_midia_bytes, mimes_aceitos`.
Erros de envio: `ErroProvedor(tipo: temporario|permanente|desconhecido, codigo, mensagem)`.
Detalhes e regras da Meta: `docs/guia-antigravity.md` §5.

---

## 8. C8 — Atendimento (Fase 2): setores, conversas e fila

Combinado em 27/11/2026. Decisões do usuário: opções A e B; setor padrão por número;
distribuição manual; mensagem de fora do horário por setor, publicada desligada; setores
cadastrados pelo administrador da empresa e pela supervisão.

Servidor simulado: `backend/simulado/atendimento.js`.
Servidor real:
- C9: conversas e roteador.
- C10: setores e fila.
- C11: responder e mídia.

### 8.1 Uso do número (canal)

| Campo do canal | Valores |
|---|---|
| `uso` | `integracao` (padrão; Fase 1: só API, as mensagens recebidas não viram conversa) · `atendimento` (opção A: quem escreve vira conversa) · `compartilhado` (opção B: o número também é do IA Command; quem está autorizado no IA Command fica com ele, os demais viram conversa no Talk) |
| `atendimento` | `null` ou `{ empresa: { id, nome }, setor_padrao: { id, nome } }`. **Uma** empresa atende o número, e só ela vê as conversas, mesmo que outras empresas estejam vinculadas ao canal |

`PUT /canais/:id` aceita três campos:

| Campo | Regra | Quem pode mudar |
|---|---|---|
| `uso` | um dos valores acima | só a administração da plataforma |
| `atendimento_empresa_id` | empresa vinculada ao canal; padrão: a dona | só a administração da plataforma |
| `setor_padrao_id` | setor ativo da empresa que atende; obrigatório quando `uso` ≠ `integracao` | a plataforma ou quem tem `talk-setores` na empresa que atende |

* Cada mudança fica na auditoria como `canal.uso`.
* `recebimento_modo` continua valendo: em `teste`, só os números da lista viram conversa.
* `envio_modo` vale também para as respostas.
* **`compartilhado` (C9 parte 2, 27/11/2026):** a cada mensagem, o Talk pergunta ao IA Command (rota interna, 127.0.0.1 + segredo) se ela é dele. Só grava se a pessoa **não** é autorizada no IA Command ou está em atendimento humano. Se o IA Command não responde, não tem o número cadastrado ou está com a chave do canal desligada, o Talk **não grava** e avisa no Terminal (no máximo 1 vez a cada 10 min). A chave fica no IA Command (tela de canais: "Quem não está autorizado"), nasce **desligada**, e com ela desligada o IA Command funciona exatamente como antes.
* **"Estou vivo" (27/11, auditoria 2):** o Talk avisa o IA Command a cada minuto, por número compartilhado conectado. Sem sinal há mais de 3 min, o IA Command responde **como sempre**, mesmo com a chave ligada: ninguém fica sem resposta com o Talk parado. Quem estava em atendimento volta ao assistente, e quem pede "atendente" recebe "O atendimento com a equipe não está disponível agora…".
* **Decisão por mensagem:** o IA Command registra atomicamente o dono no seu banco por canal, telefone e ID da mensagem. O Talk guarda uma cópia pendente antes de consultar e só exibe a mensagem se o dono for o Talk; se o dono for o assistente, descarta a cópia. Após 8 s sem decisão, o IA Command registra a decisão pelo assistente. Pendentes são retomados no início e a cada minuto por até 30 minutos; após isso, permanecem guardados e geram aviso para análise.
* **Reconciliação:** ao iniciar e a cada 5 min, o Talk tenta sincronizar conversas abertas com atividade em 4 h e encerradas em 24 h, sem enviar mensagem automática. A sincronização preserva a hora real da atividade e o retorno explícito ao assistente; a fila é por pessoa no número.
* **Passagem:** a rota interna `talk/decisao` registra ou lê o dono antes da entrega. Um pedido de atendente usa a mesma decisão. Uma resposta perdida é consultada novamente pela fila persistente.
* **Marcar e desmarcar** (Talk → IA Command): fila por conversa, na ordem em que aconteceram, com 3 tentativas. Se falhar, fica um evento na conversa e um aviso no Terminal.
* **Remetente sem telefone** (código interno do WhatsApp não resolvido): sai do provedor como `de.tipo: 'lid'` e **nunca** vira conversa.
* **Dono de cada mensagem (27/11, protocolo final):** uma linha por mensagem no banco do IA Command (`talk_decisoes_mensagem`): canal, número e **ID final da mensagem** (`msg.id.id`, igual nas duas cópias; o `_serialized` traz o remetente e **nunca** é usado). Quem grava primeiro ganha, e os dois lados só agem depois de ler o dono. Sem ID final, não há decisão: o Talk não grava e o IA Command responde como sempre. O ID final aparece no log dos dois lados (6 últimos caracteres), para a conferência nos aparelhos reais antes de ligar a chave.
* **Banco falhando ao gravar o dono:** 3 tentativas, além da espera do SQLite. Sem conseguir, o IA Command responde como sempre e registra **erro** no monitor. É o único caso conhecido de resposta em dobro: risco aceito, nunca mensagem perdida.
* **Retomada pelo Talk:** se o assistente ficou com a mensagem de quem **não é autorizado** e não respondeu em 3 min (caiu antes do aviso), o Talk assume. Até lá a mensagem fica pendente, sem aparecer ao atendente. Pergunta de usuário do ERP nunca é assumida pelo Talk.
* **Passagem para o atendimento:** a pessoa autorizada escreve uma palavra fixa (`atendente`, `falar com atendente`…; a mensagem inteira) e o assistente avisa e fica em silêncio para ela. Ela volta ao assistente quando: o Talk encerra a conversa (o Talk manda "O atendimento foi encerrado. O assistente voltou a responder por aqui."), ela escreve `voltar ao assistente`, ou passam 4 h sem mensagem. Quando o Talk abre ou responde uma conversa com uma pessoa autorizada (chamado, resposta do atendente), marca o atendimento no IA Command, para a resposta dela ir ao atendente.
* Estes campos são aditivos: entram em `FORMAS.canal` quando o servidor real os tiver (C9).

### 8.2 Rotinas e quem vê o quê

| Rotina | Tela | Papéis |
|---|---|---|
| `talk-atendimento` | Central de atendimento (conversas, contatos) | admin_empresa, supervisor, atendente |
| `talk-setores` | Setores e respostas rápidas (cadastro) | admin_empresa, supervisor |

* **Atendente:** vê as conversas dos setores de que é membro e as que estão com ele. Conversa fora disso → **404** (nunca 403).
* **Supervisor e administrador da empresa:** veem todas as conversas da empresa.
* **Setores e respostas rápidas:** ler pede `talk-atendimento` ou `talk-setores`; criar e alterar pede `talk-setores`.
* **IA Gestão (IAHub › Permissões):** as duas rotinas entram na lista do IA Talk quando os menus forem publicados (C9).

### 8.3 Setores e respostas rápidas

| Rota | Detalhe |
|---|---|
| `GET /setores` | Forma `setor`. Filtros `situacao` (`ativo`\|`inativo`) e `busca` (nome, descrição) |
| `GET /setores/:id` | Forma `setor` |
| `POST /setores` | `{ nome, codigo?, descricao?, membros?: [usuario_id], horario?, fora_horario? }` → 201. `nome` de 1 a 60 caracteres, único na empresa (repetido → 409). `codigo`: 2 a 30 caracteres `a-z0-9-`, único (→ 409); sem ele, nasce do nome (`Fiscal e Tributos` → `fiscal-e-tributos`). `descricao` até 200 |
| `PUT /setores/:id` | `{ versao, nome?, descricao?, membros?, horario?, fora_horario?, situacao? }`. **O `codigo` não muda depois de criado** (→ 400), porque os sistemas de origem usam ele. Versão antiga → 409. Setor não é excluído: é inativado. Inativar setor com conversa aberta, ou que seja setor padrão de um canal → 409, e a mensagem diz o que fazer |
| `GET /respostas-rapidas` | Forma `respostaRapida`. Com `setor_id`, devolve as gerais (`setor: null`) **mais** as daquele setor, que é o que a Central oferece ao digitar `/`. Filtros `situacao` (`ativa`\|`inativa`) e `busca` |
| `POST /respostas-rapidas` | `{ atalho, titulo, texto, setor_id? }` → 201. `atalho`: `/` seguido de 2 a 30 caracteres `a-z0-9-`, único (repetido → 409). `titulo` até 60, `texto` até 1000 |
| `PUT /respostas-rapidas/:id` | Campos parciais e `situacao`. Resposta rápida não é excluída: é inativada |

Campos do `setor`:
- `membros: [{ id, nome }]`: usuários ativos.
- `horario: { ligado, fuso: 'America/Cuiaba', dias: [{ dia, inicio: 'HH:MM', fim: 'HH:MM' }] }`, com `dia` de 0 (domingo) a 6.
- `fora_horario: { ligado, texto }`: texto até 1000 caracteres; nasce **desligado**.
- `conversas_abertas`, `na_fila`, `versao`.

O texto da resposta rápida aceita `{nome_contato}` e `{nome_atendente}`. **A tela** faz a troca antes de enviar; o servidor envia o texto como recebeu.

### 8.4 Conversas

**Listas e leitura**

| Rota | Detalhe |
|---|---|
| `GET /conversas` | Forma `conversaResumo`. `visao`: `minhas` \| `fila` \| `abertas` (padrão) \| `encerradas` \| `todas`. Filtros: `setor_id`, `canal_id`, `contato_id`, `responsavel_id` (`nenhum` = sem responsável), `etiqueta`, `de`/`ate` (AAAA-MM-DD, pela última atividade `atualizada_em`) e `busca` (nome do contato, protocolo, prévia; com 4 ou mais dígitos, procura no final do telefone). Ordem padrão: na `fila`, prioridade `alta` primeiro e, dentro de cada prioridade, por `aguardando_desde` (quem espera há mais tempo vem primeiro); nas demais, por `atualizada_em`, da mais recente para a mais antiga |
| `GET /conversas/contadores` | Forma `contadoresAtendimento`: `minhas`, `fila`, `abertas` e `por_setor: [{ id, nome, abertas, na_fila }]`, só com os setores que a pessoa vê |
| `GET /conversas/:id` | Forma `conversaDetalhe`. Além do resumo: `contato` completo (forma `contato`), `motivo_encerramento` e `envio: { pode_responder, motivo, limite_caracteres }`. Quando não é possível responder, `motivo` explica em pt-BR (encerrada, com outra pessoa, envio desligado, canal desconectado, só números de teste); a tela desabilita o campo e mostra o motivo |
| `GET /conversas/:id/itens` | Página de `itemConversa`, **da mais recente para a mais antiga** (a tela inverte). Filtro `categoria` (vários valores com `\|`) |

**Ações**

| Rota | Detalhe |
|---|---|
| `POST /conversas/:id/assumir` | Conversa da fila passa a ser sua. Se já é sua → 200 sem mudar nada. Se está com outra pessoa → **409** (`"Bruno Lima já assumiu esta conversa."`). Assim, se dois atendentes clicam juntos, só um fica com ela |
| `POST /conversas/:id/devolver` | Volta para a fila do setor. Pode o responsável ou a supervisão |
| `POST /conversas/:id/transferir` | `{ setor_id?, responsavel_id?, nota? }`, com pelo menos um dos dois primeiros. Só setor → vai para a fila dele. Pessoa → precisa ser membro do setor de destino (senão 400 em `campos.responsavel_id`). `nota` vira nota interna. Auditoria `conversa.transferida` |
| `POST /conversas/:id/encerrar` | `{ motivo? }`, até 200 caracteres. Zera `nao_lidas` |
| `POST /conversas/:id/reabrir` | Só para conversa encerrada, e só se o contato não tiver outra aberta no mesmo canal (senão 409 com `detalhe.conversa_id`). Volta com você como responsável |
| `POST /conversas/:id/marcar-lida` | Zera `nao_lidas` |
| `PUT /conversas/:id/etiquetas` | `{ etiquetas: [texto] }`: até 10, com até 30 caracteres cada. Substitui a lista inteira |
| `POST /conversas/:id/notas` | `{ texto }` até 2000 caracteres → 201 `itemConversa` com `categoria: 'nota'`. **Nunca vai para o contato** |
| `POST /conversas/:id/responder` | `{ texto }` de 1 a 4096 caracteres → **202** `itemConversa` com `estado: 'aceita'` e `mensagem_id`. Detalhes abaixo |

`POST /conversas/:id/responder`:
- Passa pela fila de saída da C3, com os mesmos estados e o mesmo ritmo.
- Responder uma conversa da fila já faz você assumi-la.

| Situação | Resposta |
|---|---|
| Conversa encerrada ou com outra pessoa | 409 |
| Envio desligado no canal | 422 `envio_desligado` |
| Canal parado | 422 `canal_desconectado` |
| Contato fora da lista de teste | 403 `sem_permissao` |

Envio de mídia: C11.

**Contatos**

| Rota | Detalhe |
|---|---|
| `GET /contatos/:id` | Forma `contato`. O atendente só vê contato de conversa que ele vê. Histórico do contato: `GET /conversas?contato_id=…&visao=todas` |
| `PUT /contatos/:id` | `{ nome }` de 1 a 80 caracteres. O nome que vem do WhatsApp fica guardado em `nome_whatsapp` |

Campos do `conversaResumo`:

| Campo | Conteúdo |
|---|---|
| `protocolo` | número de exibição, ex.: `2026-000123` |
| `canal` | `{ id, nome, tipo }`, onde `tipo` é `institucional` ou `individual` |
| `contato` | `{ id, nome, telefone_mascarado }` |
| `setor` | `{ id, nome }` |
| `responsavel` | `{ id, nome }` ou `null` |
| `situacao` | `aberta` \| `encerrada` |
| `na_fila` | conversa aberta e sem responsável |
| `nao_lidas` | número de mensagens não lidas |
| `ultima_mensagem` | `{ previa, direcao, autor_tipo, em }` ou `null` |
| `aguardando_desde` | hora da 1ª mensagem do contato ainda sem resposta; `null` se já respondida. Numa conversa aberta pelo sistema de origem que ninguém respondeu, é a hora de abertura. É a base do tempo de espera |
| `etiquetas` | lista de textos |
| `prioridade` | `normal` ou `alta` |
| `referencias` | chamados ligados à conversa: `[{ sistema, id, titulo, link, aplicacao { id, nome } }]` (§8.9) |

Campos do `itemConversa`:

| Campo | Conteúdo |
|---|---|
| `categoria` | `mensagem` \| `nota` \| `evento` |
| `direcao` | `entrada` \| `saida` \| `null` |
| `autor` | `{ tipo, id, nome }`, com `tipo` = `contato` \| `atendente` \| `sistema` \| `ia` |
| `tipo` | texto ou mídia; só em mensagem |
| `texto` | conteúdo do item |
| `estado` | saída: os estados do §2; entrada: `recebida`; nota e evento: `null` |
| `mensagem_id` | a mesma do Histórico de mensagens; pode ser `null` em itens antigos |
| `em` | data e hora |

Os eventos do sistema (`categoria: 'evento'`) registram a história da conversa: aberta no setor, assumida, transferida, devolvida, encerrada, reaberta.

### 8.5 Socket.IO (Central)

| Direção | Evento | Corpo |
|---|---|---|
| cliente → servidor | `atendimento:assinar` | `{}`. Recebe `atendimento:contadores` na hora |
| cliente → servidor | `conversa:assinar` / `conversa:sair` | `{ conversa_id }`. Conversa que a pessoa não vê → `erro` `nao_encontrado` |
| servidor → cliente | `atendimento:contadores` | forma `contadoresAtendimento` |
| servidor → cliente | `conversa:atualizada` | forma `conversaResumo`. Vai quando a conversa é nova, muda de dono ou de setor, ou recebe mensagem |
| servidor → cliente | `conversa:saiu` | `{ id }`. A conversa deixou de ser visível para quem recebe (ex.: transferida para um setor de que a pessoa não é membro) |
| servidor → cliente | `conversa:item` | `{ conversa_id, item }`, só na sala da conversa |
| servidor → cliente | `conversa:item_estado` | `{ conversa_id, item_id, estado, em }` |

* No servidor real, cada aviso vai **só a quem pode ver** a conversa, por salas de setor e de pessoa.
* Como nas outras telas, o estado inicial vem pela API e o socket só atualiza. Sem socket, a tela consulta a cada 5 s.

### 8.6 Regras de entrada (C9, servidor real)

* **Contato sem conversa aberta naquele canal:** nasce uma conversa nova no setor padrão do canal, na fila.
* **Contato com conversa aberta:** a mensagem entra nela e `nao_lidas` aumenta em 1.
* **Conversa encerrada não reabre sozinha:** uma nova mensagem abre uma conversa nova, com protocolo novo. O histórico do contato liga as duas.
* **Grupos, status e listas de transmissão** não viram conversa.
* **Fora do horário do setor, com `fora_horario.ligado`:** sai **uma** mensagem automática por conversa a cada 12 h (item com `autor.tipo: 'sistema'`), respeitando `envio_modo`. Nenhuma outra mensagem é enviada sozinha.
* **Número `compartilhado`:** os números autorizados no IA Command continuam com ele, e o Talk não grava essas conversas. Os demais viram conversa.

### 8.7 Privacidade

* O texto das conversas fica no banco do Talk, porque ele é o atendimento. **Nunca vai para o log**, nem do canal nem do servidor.
* O texto só sai para quem pode ver a conversa: em `GET /conversas/:id/itens`, em `conversa:item` e no detalhe da mensagem.
* O telefone sai sempre mascarado. A busca usa o final do número (4 ou mais dígitos).
* **Guarda do texto (decidido em 27/11/2026):** parâmetro por empresa na IA Gestão com os dias de guarda do texto das conversas encerradas. **Vazio = não apaga nada.** A limpeza só roda quando o parâmetro tiver valor (C9).

### 8.8 Simulado

* **Dados da J2A:**
  - 3 setores: Suporte, Financeiro e Comercial;
  - 8 contatos;
  - 9 conversas: 3 na fila, 3 com responsável e 3 encerradas;
  - 5 respostas rápidas.

  O canal `cn_suporte` está em `compartilhado`, com o Suporte como setor padrão.
* **Números de teste:** Mariana e João usam números da lista de teste do `cn_suporte`. Só para eles a resposta sai; nas demais conversas aparece o motivo.
* **Visão de atendente:** com `?simular=atendente` (ou o cabeçalho `X-Talk-Simular: atendente`), o simulado responde como Carla Souza, atendente do Suporte.
* **Mensagem chegando:** `POST /simulado/receber { contato_id?, texto? }` simula uma mensagem do contato (essa rota só existe no simulado). Além disso, chega uma mensagem sozinha a cada 25 s.
* **Teste de falha:** uma resposta com a palavra "falha" termina no estado `falhou`.
* **Sistema de origem (§8.9):**
  - na API v1, qualquer token `tk_teste_…` fala como a aplicação "SoftExpert (simulado)";
  - as conversas da Mariana (chamado 036988) e do João (036990, prioridade alta) vieram de chamados;
  - há 2 retornos pendentes e 1 já confirmado.

### 8.9 API v1 do sistema de origem (chamado → fila, retornos com confirmação)

Decisões de 27/11/2026:
- Quem chama o Talk é o **sistema de origem** (ex.: SoftExpert), direto. O IA Service não entra nesta integração.
- O Talk **não manda a primeira mensagem** por padrão: o chamado entra na fila e o atendente decide quando escrever.
- O retorno fica guardado no Talk até o sistema de origem **buscar e confirmar** ("OK"). Só então sai da fila de retornos.

**Autenticação e escopos.** Mesmo token da API v1: `Authorization: Bearer tk_live_…`, criado na tela Aplicações. São dois escopos novos:
- `conversas:criar`: `POST /v1/conversas`;
- `conversas:ler`: `GET /v1/conversas`, `GET /v1/retornos` e `POST /v1/retornos/confirmar`.

O canal precisa estar em `canais_autorizados` da aplicação e ter `uso` ≠ `integracao`; senão → 422 `recurso_nao_suportado`. A tela Aplicações ainda precisa mostrar os dois escopos novos.

| Rota | Detalhe |
|---|---|
| `POST /v1/conversas` | Abre (ou acha) a conversa do chamado. Corpo abaixo |
| `GET /v1/conversas/:id` | Forma `v1Conversa`. Só conversa com chamado **desta** aplicação; as demais → 404 |
| `GET /v1/conversas?referencia=softexpert:036988` | Página de `v1Conversa` daquele chamado: a aberta e as anteriores, se ele já voltou à fila. Filtro `situacao` |
| `GET /v1/retornos?limite=50&tipo=` | Retornos **ainda não confirmados** desta aplicação, do mais antigo para o mais novo: `{ itens: [v1Retorno], tem_mais }`. `limite` de 1 a 200 |
| `POST /v1/retornos/confirmar` | `{ ids: [rt_…] }`, de 1 a 200 → `{ confirmados, desconhecidos }`. Confirmar de novo não muda nada |

**Corpo de `POST /v1/conversas`:**

```json
{ "canal": "cn_…",
  "contato": { "telefone": "5565999990000", "nome": "Mariana Oliveira" },
  "referencia": { "sistema": "softexpert", "id": "036988", "titulo": "Relatório lento", "link": "https://…/036988" },
  "setor": "suporte",
  "prioridade": "alta",
  "contexto": "Descrição do chamado…",
  "mensagem_inicial": "Olá, Mariana! …" }
```

| Campo | Regra |
|---|---|
| `contato.telefone` | obrigatório; só dígitos, com DDI e DDD (12 ou 13 dígitos) |
| `contato.nome` | opcional; até 80 caracteres |
| `referencia.sistema` | obrigatório; 2 a 30 caracteres `a-z0-9-` |
| `referencia.id` | obrigatório; até 64 caracteres |
| `referencia.titulo` | opcional; até 200 caracteres |
| `referencia.link` | opcional; precisa começar com `https://` |
| `setor` | opcional; o **código** do setor (§8.3). Sem ele, vai para o setor padrão do canal |
| `prioridade` | opcional; `normal` (padrão) ou `alta`. Alta passa na frente na fila |
| `contexto` | opcional; até 4000 caracteres. Vira **nota interna** com `autor.tipo: 'sistema'` e nunca vai ao contato |
| `mensagem_inicial` | opcional; até 4096 caracteres. Ver abaixo |

`Idempotency-Key` é opcional nesta rota: a própria referência do chamado já evita duplicar.

**O que acontece no `POST /v1/conversas`**, campo `resultado` da resposta:

| Situação | `resultado` | HTTP |
|---|---|---|
| O chamado já tem conversa **aberta** | `existente`: devolve a mesma, com `Idempotent-Replayed: true`. Reenviar é seguro | 200 |
| O contato já está em conversa aberta naquele número | `vinculada`: o chamado entra nela, com o evento "Chamado … vinculado". O `setor` pedido só vale para conversa nova | 200 |
| Nenhum dos dois casos acima, inclusive chamado reenviado depois de encerrado | `criada`: conversa nova, na fila do setor | 201 |

**`mensagem_inicial`:**
- Só é enviada em conversa `criada`, e respeita as regras do canal (`envio_modo`, lista de teste, canal conectado).
- Se não puder sair, a conversa fica na fila do mesmo jeito e a resposta diz por quê.
- Campo da resposta: `mensagem_inicial: null | { estado: 'aceita' | 'nao_enviada', motivo, item_id }`.

**Forma `v1Conversa`:**

| Campo | Conteúdo |
|---|---|
| `id`, `protocolo`, `situacao`, `na_fila` | identificação e situação da conversa |
| `canal` | id do canal |
| `setor` | `{ codigo, nome }` |
| `responsavel` | `{ id, nome }` ou `null` |
| `prioridade` | `normal` ou `alta` |
| `referencias` | só as desta aplicação: `[{ sistema, id, titulo, link }]` |
| `aberta_em`, `atualizada_em`, `encerrada_em`, `motivo_encerramento` | datas e motivo |
| `link` | endereço da conversa na Central |

O telefone nunca volta, nem mascarado.

**Forma `v1Retorno`:** `{ id, tipo, em, conversa: { id, protocolo, situacao }, referencias, dados }`.

| `tipo` | `dados` |
|---|---|
| `conversa.criada` / `conversa.vinculada` | `{ setor { codigo, nome }, na_fila, referencia { sistema, id } }` |
| `conversa.assumida` | `{ responsavel { id, nome } }` |
| `conversa.transferida` | `{ setor, responsavel \| null }` |
| `conversa.devolvida` | `{ setor }` |
| `conversa.encerrada` | `{ motivo, responsavel, encerrada_em }` |
| `conversa.reaberta` | `{ responsavel }` |

**Regras dos retornos:**
- Um retorno por aplicação que tem chamado ligado à conversa. Cada sistema só vê os seus, e conversa sem chamado não gera retorno.
- **Pelo menos uma vez:** o mesmo retorno volta em todo `GET` até ser confirmado. O sistema de origem processa, chama `confirmar` e só então o retorno sai da fila.
- Use o `id` do retorno para não gravar duas vezes.
- Retorno sem confirmação por 30 dias vence e aparece como pendência no Painel (C9).
- Webhook (C4) poderá avisar que há retorno novo, mas a confirmação continua sendo pelo `POST /v1/retornos/confirmar`.

---

## 9. C10 — Onda 1: atendimento profissional

Plano: `docs/plano-produto.md`. Tudo **nasce desligado** e liga por configuração do setor ou do canal.
Simulado: `backend/simulado/atendimento.js` + `backend/simulado/atendimento-onda1.js`.
Servidor real: C11 a C16. Bibliotecas puras: X1 a X4 (Codex).

### 9.1 Portal do atendente

| Item | Regra |
|---|---|
| URL | `/app/ia-talk/<apelido>/atendimento`, uma por empresa, pelo mesmo apelido da página de entrada. Serve `frontend/portal.html` (G15) |
| Sem sessão (ou sessão de outra empresa) | Redireciona para `/app/ia-talk/<apelido>?destino=atendimento`. Depois do código, o login devolve `redirecionar` para o portal |
| Login | O mesmo: celular + código no WhatsApp (`/api/publico`, §3.1). `POST /login/confirmar` aceita `destino: 'atendimento'` (único valor aceito; qualquer outro é ignorado) e devolve `redirecionar: /app/ia-talk/<apelido>/atendimento`, com o apelido da empresa do login |
| Quem entra | Quem tem a rotina `talk-atendimento` naquela empresa. Sem ela → página "Sem acesso ao atendimento" |
| API | A mesma do §8 (`/api/admin`), com o cookie da sessão |

O portal é a Central em tela cheia, sem o menu de administração. Funciona no celular, com som,
notificação do navegador e contador no título da aba. O link "Abrir a administração" só aparece
para quem tem outras rotinas.

### 9.2 Status do atendente (presença)

| Rota | Detalhe |
|---|---|
| `GET /atendentes/eu` | Forma `atendente` da pessoa da sessão |
| `PUT /atendentes/eu` | `{ status?, alertas_whatsapp? }`. `status` ∈ `disponivel` \| `ocupado` \| `ausente` |
| `GET /atendentes?setor_id=` | Página de `atendente` (supervisão e quem cadastra setores; atendente → 403) |

Forma `atendente`:

| Campo | Conteúdo |
|---|---|
| `usuario` | `{ id, nome }` |
| `status` | `disponivel`, `ocupado` ou `ausente` |
| `online` | Tem a Central aberta agora (socket conectado) |
| `conversas_abertas` | Conversas abertas com ele |
| `limite` | Maior limite entre os setores dele (rodízio) |
| `setores` | `[{ id, nome }]` |
| `alertas_whatsapp` | Recebe alerta no WhatsApp (escolha da pessoa) |
| `status_desde` | Desde quando está no status atual |

- Só recebe conversa no rodízio quem está **disponível e online**.
- **Ocupado:** vê a fila, mas não recebe rodízio nem alerta de "nova na fila".
- **Ausente:** não recebe nada.
- Fechar a Central não muda o status; só muda `online`.
- Socket: `presenca:atualizada` `{ usuario_id, status, online, em }`, vai para a sala do atendimento da empresa.

### 9.3 Menu de setores no WhatsApp (triagem)

**No setor**, campo novo `menu`:
- `aparece` (bool, padrão `true`);
- `ordem` (inteiro);
- `texto` (opcional; até 60 caracteres; sem ele, usa o nome do setor).

**No canal**, campos novos no `PUT /canais/:id`, com a mesma permissão do uso do número:

| Campo | Regra |
|---|---|
| `menu_ligado` | Bool, padrão `false` |
| `menu_saudacao` | Até 500 caracteres; padrão: "Olá! Para agilizar seu atendimento, escolha o setor:" |
| `menu_tempo_min` | 1 a 60, padrão 10 |
| `menu_tentativas` | 1 a 5, padrão 2 |

O canal devolve `atendimento.menu: { ligado, saudacao, tempo_min, tentativas }`.

**Como funciona:**
- Com o menu ligado, a **conversa nova** nasce em **triagem**, fora da fila de qualquer setor. O Talk manda o menu, que é um item de saída com `autor.tipo: 'sistema'`.
- **Resposta válida** (número ou nome da opção): a conversa vai para a fila do setor escolhido, com o evento "Escolheu o setor X".
- **Resposta inválida:** o menu é repetido, até `menu_tentativas` vezes. Depois disso, ou se passar `menu_tempo_min` sem resposta, a conversa vai para o **setor padrão** do canal, com o evento "Sem escolha: setor padrão".
- Com **um setor só** no menu, o menu não é mandado e a conversa vai direto para ele.
- **Pedido de "atendente"** de um usuário do IA Command (número compartilhado): também passa pelo menu.
- **Canal que não pode responder a este número** (envio desligado ou só números de teste): o menu não seria entregue, então a conversa vai direto para o setor padrão.
- **Conversa em triagem:** não pode ser assumida (409). A supervisão pode **transferir**, o que tira a conversa do menu.
- O vencimento do menu é conferido a cada minuto.

**Na conversa:**
- `triagem`: `{ desde, tentativas } | null`;
- visão nova `triagem` em `GET /conversas` (supervisão);
- contador `triagem` em `GET /conversas/contadores`.

A leitura da resposta vem da biblioteca X1 (`backend/lib/menu-setores`). A regra principal: **nunca escolher o setor por adivinhação**.

### 9.4 Distribuição no setor

**No setor**, campo novo `distribuicao`:
- `modo`: `fila_livre` (padrão) ou `rodizio`;
- `limite_por_atendente`: 1 a 50, padrão 5;
- `tempo_aceite_min`: 1 a 30, padrão 3.

**Fila livre (como hoje):** todos os disponíveis do setor são avisados, e o primeiro que **assumir** fica com a conversa.

**Rodízio:**
- O sistema **oferece** a conversa a um atendente: disponível, online, membro do setor e abaixo do limite.
- O critério é **menos conversas abertas**; no empate, quem recebeu há mais tempo (biblioteca X2).
- A conversa ganha `oferta: { para: { id, nome }, ate }`.
- Só essa pessoa (ou a supervisão) pode assumir. Assumir **aceita** a oferta.
- `POST /conversas/:id/recusar` (só quem recebeu a oferta) passa para o próximo.
- Se o tempo de aceite acabar, ou ninguém estiver apto, a conversa fica na fila do setor sem oferta, e o setor inteiro é avisado.

**Eventos na conversa:** "Oferecida a Fulana", "Fulana recusou" e "Sem aceite: voltou para a fila".

### 9.5 Alertas

**Na tela:** evento de socket `alerta`, só para a pessoa certa (sala por usuário). O alerta **nunca** traz texto do cliente.

```json
{ "id": "alr_…", "tipo": "nova_na_fila | oferta | espera_longa | sla_estourado | escalonamento",
  "conversa_id": "cv_…", "protocolo": "2026-000123", "setor": { "id": "set_…", "nome": "Suporte" },
  "mensagem": "Nova conversa na fila do Suporte (protocolo 2026-000123).", "em": "…" }
```

**Rotas:**
- `GET /alertas?limite=` devolve os da pessoa, mais recentes primeiro, com `lido_em`.
- `POST /alertas/lidos` com `{ ids: [...] }` ou `{ todos: true }`.

**No setor**, campo novo `alertas`:

| Campo | Regra |
|---|---|
| `whatsapp_ligado` | Bool, padrão `false` |
| `espera_min` | 1 a 120, padrão 5 |
| `escalonar_min` | 0 a 240, padrão 15 (0 = não escalona) |
| `escalonar_para` | `[usuario_id]`, padrão a supervisão do setor |

**No WhatsApp do atendente** (só com `whatsapp_ligado` e `alertas_whatsapp` da pessoa), quando:
- ninguém do setor está online;
- a conversa espera mais de `espera_min`;
- há escalonamento, depois de `escalonar_min`, para quem está em `escalonar_para`.

O texto tem protocolo, setor, tempo e link do portal, **sem texto do cliente**.

**Nunca repete:** um alerta por conversa, por tipo e por pessoa. Ninguém recebe alerta estando ausente ou fora do horário do setor. Quem alertar e quando vem da biblioteca X3.

### 9.6 SLA

**No setor** (ou na política da empresa, §9.10), bloco `sla`. Tudo configurável:

| Campo | Regra |
|---|---|
| `primeira_resposta_min` | 1 a 1440, padrão 10. Da abertura (ou da escolha no menu) até a primeira resposta de uma pessoa |
| `proxima_resposta_min` | 0 a 1440, padrão 0 (= não mede). Toda vez que o cliente manda mensagem e fica esperando |
| `resolucao_horas` | 0 a 720, padrão 0 (= não mede). Da abertura até encerrar |
| `atencao_pct` | 50 a 95, padrão 80. Ao passar dessa fração do prazo, a situação vira `atencao` |
| `so_horario_setor` | Bool, padrão `true`. O relógio só corre no horário de atendimento do setor (§8.6); com o horário desligado, corre sempre |
| `pausar_aguardando_cliente` | Bool, padrão `true`. Enquanto a última mensagem é da equipe, o relógio para |
| `prioridade_alta` | `{ primeira_resposta_min, proxima_resposta_min, resolucao_horas }`, cada um `null` (= igual ao normal) ou o valor próprio da prioridade alta |

**Na conversa:**
- `aguardando_cliente`: `true` quando a última mensagem é da equipe (atendente ou automática do atendimento) e o cliente ainda não respondeu.
- `sla`: o prazo **mais próximo de vencer** entre os que valem agora, ou `null` (encerrada, em triagem, ou nenhum prazo ativo):

```json
{ "alvo": "primeira_resposta | proxima_resposta | resolucao",
  "situacao": "ok | atencao | estourado | pausado",
  "prazo": "…",            // quando vence; null em "pausado"
  "restante_min": 12 }     // negativo depois de estourar; null em "pausado"
```

- `pausado`: aguardando o cliente (com a pausa ligada) ou fora do horário do setor (com `so_horario_setor`).
- Ao chegar em `atencao` e em `estourado`, gera alerta (§9.5). Cada estouro fica registrado (§9.11).
- Na Central, a fila pode ser ordenada pelo vencimento: `GET /conversas?visao=fila&ordenar=sla`.

### 9.7 Pesquisa de satisfação

**No setor**, campo novo `pesquisa`:
- `ligada` (padrão `false`);
- `pergunta` (até 300 caracteres); padrão: "Como você avalia este atendimento? Responda de 1 (ruim) a 5 (ótimo)."

**Como funciona:**
- **Ao encerrar,** a pergunta é enviada.
- A resposta do contato em até 24 h, quando é uma nota, é **registrada e não abre conversa nova**. Uma mensagem que não é nota abre conversa nova normalmente.
- A leitura da nota vem da biblioteca X4.

**Na conversa:** `pesquisa: { enviada_em, nota: 1–5 | null, comentario | null, respondida_em } | null`.

### 9.8 Painel ao vivo e relatórios

**`GET /atendimento/painel`** (supervisão) devolve:

| Campo | Conteúdo |
|---|---|
| `por_setor` | `[{ id, nome, na_fila, em_triagem, em_atendimento, maior_espera_ms, atendentes_online, sla_estourados }]` |
| `atendentes` | `[atendente]` |
| `hoje` | `{ conversas, encerradas, primeira_resposta_mediana_ms, satisfacao_media, respostas_pesquisa }` |
| `atualizado_em` | data e hora |

Socket: `atendimento:painel`, com o mesmo corpo, a cada mudança, só para a supervisão.

**`GET /atendimento/relatorio?de&ate&agrupar=setor|responsavel`** devolve:
- `{ periodo, total, abertas, na_fila, encerradas, primeira_resposta, espera_atual, duracao, satisfacao, grupos? }`;
- os campos `primeira_resposta`, `espera_atual` e `duracao` seguem a biblioteca L2;
- `satisfacao` é `{ media, respostas, distribuicao: { 1..5 } }`.

### 9.9 Encerramento por inatividade do cliente

**No setor** (ou na política da empresa), bloco `inatividade`. Nasce **desligado**:

| Campo | Regra |
|---|---|
| `ligada` | Bool, padrão `false` |
| `lembrete_min` | 0 a 10080, padrão 60 (0 = sem lembrete). Tempo aguardando o cliente até mandar o lembrete |
| `encerrar_min` | 5 a 10080, padrão 240. Tempo aguardando o cliente até encerrar. Precisa ser maior que o lembrete |
| `texto_lembrete` | 1 a 500 caracteres. Padrão: "Ainda precisa de ajuda? Se não recebermos sua resposta, este atendimento será encerrado." |
| `texto_encerramento` | 1 a 500 caracteres. Padrão: "Encerramos este atendimento por falta de retorno. Se precisar, é só mandar uma nova mensagem." |
| `enviar_pesquisa` | Bool, padrão `false`. Manda a pesquisa (§9.7) também no encerramento por inatividade |
| `reabrir_horas` | 0 a 168, padrão 24. Resposta do cliente até esse tempo depois do encerramento **reabre a mesma conversa** (volta ao último setor, sem responsável). 0 = sempre abre conversa nova |

**Como funciona:**
- Só conta enquanto a conversa está **aguardando o cliente** (`aguardando_cliente: true`). O tempo é corrido (o cliente não tem horário).
- O cliente respondeu → o relógio zera.
- Lembrete e encerramento são mensagens automáticas (`autor.tipo: 'sistema'`) e respeitam as regras de envio do canal. Se o canal não pode enviar, o encerramento acontece sem a mensagem.
- Encerramento com `motivo_encerramento: 'Encerrada por inatividade do cliente'` e evento na conversa. No número compartilhado, devolve o contato ao assistente como no encerramento manual.

### 9.10 Política de atendimento da empresa (padrão para todos os setores)

Uma configuração única da empresa vale para **todos os setores**. Cada setor pode **personalizar** bloco a bloco ou voltar a seguir a política.

- Blocos que seguem a política: `distribuicao`, `alertas`, `sla`, `inatividade`, `pesquisa`. O `menu` é sempre do setor.
- Valor efetivo = padrões do sistema ← política da empresa ← personalização do setor.
- Personalizar copia o valor efetivo daquele momento; depois disso, mudar a política **não** muda o bloco personalizado.

| Rota | Detalhe |
|---|---|
| `GET /atendimento/politica` | Forma `politicaAtendimento` (rotina `talk-atendimento` ou `talk-setores`) |
| `PUT /atendimento/politica` | `{ versao, distribuicao?, alertas?, sla?, inatividade?, pesquisa? }` (rotina `talk-setores`). Blocos parciais, mesma validação do setor (400 com `campos.<bloco>`). Versão diferente → 409. Auditoria `politica.alterada`. A primeira gravação usa `versao: 0` |

Forma `politicaAtendimento`: os cinco blocos (valores efetivos), `uso` e `versao`, `atualizado_em`.
`uso` é `{ <bloco>: { seguem, personalizados } }`, com a contagem dos setores ativos (para a tela mostrar "3 setores seguem este padrão").

**No setor:**
- Os blocos vêm com os valores efetivos e o campo novo `personalizados: ['sla', …]`.
- `PUT /setores/:id` com `{ sla: { … } }` personaliza (parcial, junta com o efetivo).
- `PUT /setores/:id` com `{ sla: null }` volta a seguir a política.

### 9.11 Registro de violações de SLA

Cada estouro de prazo (§9.6) grava **uma** linha que não muda depois (é a base para cobrar a equipe):
conversa, protocolo, setor, responsável naquele momento, `alvo`, `prazo`, `estourou_em` e `excedeu_min` (atualizado até a resposta chegar ou a conversa encerrar).

| Rota | Detalhe |
|---|---|
| `GET /atendimento/sla/violacoes?de=&ate=&setor_id=&responsavel_id=&alvo=` | Página de violações, mais recentes primeiro. Só supervisão |
| `GET /atendimento/relatorio` | Ganha `sla: { dentro_pct, violacoes, por_alvo: { primeira_resposta, proxima_resposta, resolucao } }` por grupo |


### 9.12 O que o servidor já executa

`GET /atendimento/recursos` (rotina `talk-atendimento` ou `talk-setores`) devolve booleanos: `menu`, `midia` (§10), `status_atendente`, `rodizio`, `alertas_tela`, `alertas_whatsapp`, `escalonamento`, `pesquisa`, `inatividade`, `sla`.

- As telas **não escondem** a configuração do que está `false`: mostram o selo "Ainda não ativo" e um texto curto ("Já pode configurar; passa a valer numa próxima atualização.").
- Cada etapa liga o seu item quando fica pronta. O simulado devolve a mesma lista do servidor real.


## 10. P1 — Mídia no atendimento e na API (áudio, imagem, documento)

Primeira etapa do piloto (replanejamento de 28/11/2026). Recurso `midia` em `GET /atendimento/recursos`
(§9.12): enquanto estiver `false`, a tela mostra os anexos recebidos que existirem, mas o botão de anexar
fica desabilitado com o selo "Ainda não ativo".

### 10.1 Guarda dos arquivos

| Regra | Detalhe |
|---|---|
| Onde | Pasta de dados do IA Talk, por empresa. **Cifrado no disco** com a chave mestra (a mesma dos segredos); quem copia a pasta sem a chave não abre nada |
| Tipo real | Conferido pelo **conteúdo** (biblioteca G4, `lib/midia`), nunca pelo nome ou pelo que o remetente declarou |
| Tamanho | Até 16 MB por arquivo (limite do canal, `max_midia_bytes`) |
| Tipos aceitos | **Envio:** os de `mimes_aceitos` do canal: imagem (PNG, JPEG, WEBP), PDF, Word, Excel, CSV, texto, áudio (OGG, MP3). **Guarda do que chega:** esses e mais vídeo MP4, áudio M4A, GIF e PowerPoint (sempre pelo conteúdo). Guardar um vídeo recebido não habilita enviar vídeo |
| Prazo | Sem expiração automática para mídias ainda disponíveis e texto. Arquivos anteriormente apagados não podem ser recuperados por esta alteração. |

### 10.2 Na conversa

Item de mensagem com `tipo` ∈ `texto` | `imagem` | `documento` | `audio` | `video` e o campo novo `midia`:

```json
"midia": { "id": "md_…", "nome": "comprovante.pdf", "mime": "application/pdf", "tamanho": 183422,
           "voz": false, "disponivel": true, "motivo": null, "expira_em": null }
```

- `texto` do item é a **legenda** (pode ser `null`).
- `voz: true` = áudio gravado no WhatsApp (mensagem de voz).
- `disponivel: false` com `motivo`:
  - `expirado`: arquivo apagado antes, pela regra antiga de prazo de guarda (não acontece mais);
  - `ausente`: a descrição existe, mas o arquivo não está no armazenamento do servidor;
  - `grande`: acima de 16 MB, não foi baixado;
  - `recusado`: tipo não aceito por segurança (ex.: executável), não foi guardado;
  - `falhou`: o WhatsApp não entregou o arquivo, o download passou de 60 s ou o servidor não conseguiu gravá-lo.
- `motivo_texto` (novo, sempre preenchido quando `disponivel: false`): a explicação em pt-BR para a tela. Nunca diz que o conteúdo foi preservado quando não foi. Vem de `midias.motivo_detalhe` (`acima_do_limite`, `tipo_nao_suportado`, `arquivo_vazio`, `download_falhou`, `tempo_esgotado`, `erro_armazenamento`).
- Todo anexo recebido e não guardado também gera uma ocorrência `midia_nao_guardada` (§16.1).

  Nesses casos a mensagem aparece assim mesmo, com a explicação.
- `midia: null` em itens de texto.
- `ultima_mensagem.previa` da conversa: com legenda, a legenda; sem legenda, "📎 Imagem", "📎 Documento" ou "🎤 Áudio".

### 10.3 Ver e baixar

| Rota | Detalhe |
|---|---|
| `GET /midias/:id` | O arquivo, para quem pode ver a conversa (mesma regra da Central) ou tem `talk-mensagens`. Imagem, áudio e PDF abrem no navegador; os demais baixam. `?baixar=1` força o download. Expirado → 410 `midia_expirada`. Outra empresa → 404 |

O arquivo sai com o tipo real conferido, `X-Content-Type-Options: nosniff` e `Content-Security-Policy: sandbox`
(um arquivo nunca roda código no IA Talk).

### 10.4 Enviar pela Central

| Rota | Detalhe |
|---|---|
| `POST /conversas/:id/anexos?nome=<nome>&legenda=<opcional>` | Corpo = o arquivo em binário (`Content-Type: application/octet-stream`), até 16 MB. Mesmas regras de `responder` (quem pode, conversa aberta, regras do canal). 202 com o `itemConversa` (estado `aceita`). Erros: 413 `arquivo_grande`, 422 `tipo_nao_suportado`, 400 em `campos.legenda` (até 1024 caracteres) |

- O tipo da mensagem (`imagem`, `documento` ou `audio`) é deduzido do tipo real do arquivo.
- Uma mensagem por arquivo. Para vários arquivos, a tela envia um de cada vez, na ordem escolhida.

### 10.5 API v1 (C3b)

`POST /v1/mensagens` com `tipo` ≠ `texto` passa a aceitar `arquivo` com **exatamente um** entre:
- `base64` (até 16 MB depois de decodificar);
- `url`: só HTTPS público, baixada pelo IA Talk com a proteção contra acesso à rede interna da G4.

O `nome` é opcional. `legenda` é opcional em `imagem` e `documento`. `midia_id` fica para depois (422).
Erros: 413 `arquivo_grande`, 422 `tipo_nao_suportado`, 422 `url_invalida` / `destino_bloqueado` / `falha_download`.

### 10.6 Recebimento

- Mensagem com mídia num número em atendimento: o IA Talk **baixa e guarda** o arquivo antes de gravar a mensagem.
- Se baixar falhar ou demorar mais de 60 s, ou se o disco recusar a gravação, a mensagem é gravada assim mesmo, com `disponivel: false`, o `motivo` e o `motivo_texto`.
- Grupos corporativos seguem as mesmas regras de guarda e de motivo.
- Figurinhas viram `imagem`. Localização, contato compartilhado e enquete viram texto descritivo (ex.: "📍 Localização: -15.60, -56.09").
- Número em `integracao` continua sem gravar a entrada (C4).

### 10.7 Simulado

- A semente tem uma imagem, um PDF e um áudio de voz na conversa `cv_ex01`, e um áudio expirado na `cv_ex07`.
- `POST /conversas/:id/anexos` guarda em memória e valida com a mesma biblioteca.
- `POST /simulado/receber` aceita `midia: { nome, base64 }` para simular o cliente mandando arquivo.

## 11. P2 — Mensagens recebidas com o canal fora do ar

- Cada canal guarda até quando já recebeu (`recebido_ate`, só avança).
- O ponto só avança depois que a mensagem tem destino gravado (§16.2).
- Na conexão, o canal procura as **conversas individuais com mensagens não lidas** e recupera as que chegaram depois desse ponto, com 10 min de margem (mensagem represada no WhatsApp chega depois com o horário original). Limites: 24 h, 200 conversas, 50 mensagens por conversa. Passar de um limite gera lacuna (§16.1).
- As conversas com **atendimento aberto** no Talk são revistas mesmo sem não lidas (até 50 mensagens), inclusive as respostas feitas pelo celular (§16.3).
- Grupos corporativos revêem a partir do ponto de cada grupo, nunca antes da classificação, até 1.000 mensagens por grupo.
- Elas passam pelo mesmo caminho de uma mensagem nova (regras do canal, atendimento, mídia). O que já foi gravado é ignorado pelo identificador da mensagem, então nada aparece em dobro.
- **Número novo** (sem ponto de controle): nada antigo é importado; vale o que chegar dali em diante.
- **Fora do escopo:**
  - mensagens que alguém já **leu no celular** com o canal fora (deixam de ser "não lidas");
  - mensagens enviadas pelo próprio aparelho fora de um atendimento aberto do Talk;
  - edições e exclusões.
- O Terminal do canal mostra quantas mensagens foram recuperadas.

## 12. P3 — Identidade do atendente

- **Papel Atendente** = só a rotina `talk-atendimento`. Ele usa o **portal** (`/app/ia-talk/<apelido>/atendimento`), nunca a administração.
- **Login** (`POST /login/confirmar`): quem só tem o atendimento volta com `redirecionar` para o portal da empresa do login, mesmo sem `destino`.
- **Telas da administração** (`/app/ia-talk/`, `*.html` exceto `portal.html`, `entrar.html` e `guia.html`) abertas por quem só tem o atendimento → 302 para o portal. A API da administração já recusa (403) pelas rotinas.
- **Código de login**, nesta ordem:
  1. WhatsApp do próprio IA Talk: canal conectado da empresa com envio ligado, o do atendimento dela primeiro. Sai **direto pelo canal**, sem fila e sem gravar o código. A lista de números de teste não barra, porque o destino é um usuário cadastrado;
  2. canal do IA Command da empresa (reserva);
  3. e-mail de envio.
- **Celular** no cadastro e no login: só DDD + número (10 ou 11 dígitos) ganha o 55.
- **Número não cadastrado:** a resposta da tela é igual, e a Auditoria da empresa registra `login.numero_nao_cadastrado` com o número mascarado.

## 13. Transferência em lote antes da inativação

Regra aprovada: ninguém é inativado com atendimento em andamento. A supervisão transfere em lote,
para uma pessoa por vez (lotes seguidos podem ir para pessoas diferentes). Servidor: `backend/atendimento/transferencia-lote.js`.

| Rota | Detalhe |
|---|---|
| `GET /usuarios/:id/atendimentos-em-andamento` | Rotina `talk-usuarios` **e** supervisão (admin_empresa, supervisor, `talk-setores` ou plataforma), senão 403. Pessoa de outra empresa → 404. Corpo `atendimentosEmAndamento`: `usuario { id, nome, situacao }`, `itens` (`conversaResumo` + `numero { tipo: 'institucional'\|'individual' }` + `aviso` com o motivo de o canal não enviar agora, ou `null`), `total`, `destinatarios [{ id, nome, setores [{ id, nome }] }]` (membros ativos, menos a própria pessoa) |
| `POST /usuarios/:id/transferir-atendimentos` | `{ destino_id, conversa_ids: [id], conferir? }`, até 200 ids sem repetição. `conferir: true` só confere (nada gravado). Sem pendência → 200 `transferenciaLote` `{ transferidos: [conversaResumo], destino: { id, nome }, conferido? }`. **Qualquer pendência → 409 `conflito`, nada transferido**, com `detalhe { motivo: 'lote_com_pendencias', pendencias: [pendenciaTransferencia] }`. Mudou durante a gravação → 409 com `detalhe.motivo: 'lote_alterado'` (nada gravado) |

- **Tudo conferido no servidor, na mesma transação da gravação** (trava de escrita antes de ler): empresa da sessão, supervisão de quem transfere, atendimento aberto e ainda com a pessoa, destinatário ativo na empresa e membro do setor (ativo) do atendimento, e meio de continuidade.
- **Motivos** (`pendenciaTransferencia.motivos`, `MOTIVOS_PENDENCIA_TRANSFERENCIA`): `atendimento_nao_encontrado` (inclui outra empresa: nunca revela), `responsavel_diferente`, `atendimento_nao_aberto`, `destino_inativo`, `destino_fora_do_setor`, `sem_meio_autorizado`. `mensagens` traz o texto de cada um.
- **Meio de continuidade:** número institucional (todos os de hoje) → o substituto continua pelo mesmo número enquanto ele atender a empresa. Número individual (quando existir `tipo_numero`, especificação §1.5) → o substituto precisa **já ter** autorização de ver e enviar naquele número. **Transferir nunca concede autorização** e não mexe na sessão do número (política de desconectar/trocar titular ainda não decidida).
- **Efeitos por atendimento:** sai da triagem, muda só o responsável (setor e número continuam), evento na linha do tempo, retorno `conversa.transferida` para o sistema de origem e auditoria `conversa.transferida`, tudo na transação. `conversa:item` e `conversa:atualizada`/`conversa:saiu` só depois de gravado.
- **Inativação** (`PUT /usuarios/:id` com `situacao: 'inativo'`): com atendimento em andamento → **409** `conflito`, `detalhe { motivo: 'atendimentos_em_andamento', total, caminho }`, nada alterado. A contagem é feita na mesma transação da inativação (atribuição que chegar antes bloqueia; depois de inativada, a pessoa não recebe nada: a transferência individual exige membro ativo e a sessão dela cai).
- **Número individual que quem transfere não vê** (modelo híbrido, §14): o item vem com `restrito: true`, `contato: null` e sem prévia de mensagem, na lista e no resultado. Os demais itens trazem `restrito: false`.
- **Corrida com a atribuição:** assumir (também pelo responder/anexar), reabrir e a transferência individual conferem a pessoa que recebe (usuário ativo, vínculo ativo na empresa) **dentro** da transação que grava. Se a inativação vencer, nada é gravado (403 `sem_permissao` para quem assume/reabre; 400 em `campos.responsavel_id` na transferência).
- Histórico preservado; ninguém é tirado de grupo do WhatsApp. Servidor simulado: ainda sem estas rotas.

## 14. Modelo híbrido: número institucional, individual ou os dois

Implementado pela migration 16, pelas regras de `backend/atuacao/index.js` e pelas rotas e tela de Canais. Canais existentes passam a institucionais sem ganhar titular ou autorização.

Antes da homologação, uma **cópia** do banco pode ser inspecionada sem escrita por `node backend/cli/preflight-homologacao.js <caminho-da-copia.db>`. A versão de grupos exige a migration 18: quando pendente, aplique-a somente em uma cópia isolada e inspecione novamente. Saída 0 significa pronta; 2 indica bloqueios de dados ou migration; 1 indica erro de execução. O comando nunca aplica migration nem corrige registros.

- **Institucional:** atende quem é dos setores do número (`canal_setores`; sem linha = todos os setores da empresa, como hoje). A lista precisa incluir o setor padrão. Transferência para setor que não atende pelo número → 400 `campos.setor_id`. Número compartilhado com o IA Command é sempre institucional.
- **Individual:** `canais.tipo_numero = 'individual'` + `titular_usuario_id` (usuário ativo da empresa). O titular ganha ver+enviar (`origem: 'titular'`). **Na Central**, terceiro só com autorização explícita; papel não dá acesso. Ver não é enviar. Só envia e assume quem tem as duas.
- **D11 (decidida em 2026-11-29):**
  - quem tem a rotina **Histórico de mensagens** (`talk-mensagens`) consulta o histórico da empresa inteira, inclusive de número individual: lista, detalhe, exportação, prévia e mídia (`GET /midias/:id`);
  - essa rotina **não** dá direito de enviar nem de abrir a conversa na Central;
  - **administrar números e autorizações** (`definirNumero`, `autorizar`, `revogar`, `configuracaoDoCanal`, `atuacaoDoUsuario`) exige a rotina **Canais** (`talk-canais`), não o papel;
  - as rotinas vêm dos direitos de acesso do IAHub (IA Gestão › Usuários › Permissões, por usuário e empresa, `sessoes.rotinas_hub`) ou do papel do Talk; **nenhuma rotina nova**;
  - o isolamento é sempre pela empresa da sessão.
- **Lote (§13):** o item de número individual vem completo para quem vê na Central ou tem o Histórico, e `restrito` para os demais.
- **Menu de setores (§9.3):** só oferece e só aceita os setores habilitados no número institucional. Sem lista, todos os setores ativos (como hoje). Setor inativo sai do menu. A mudança da lista vale na próxima resposta do contato. Sem opção, o contato vai para o setor padrão.
- **`canal_autorizacoes` por empresa:** chave `(empresa_id, canal_id, usuario_id)`. Toda leitura confere a empresa da conversa e o vínculo ativo da pessoa nessa empresa. Conceder, revogar e inativar numa empresa não mexe na outra. A inativação revoga só as autorizações da empresa em que a pessoa foi inativada.
- **Celular de login ≠ número conectado:** cadastrar usuário nunca cria canal. Classificar um número nunca liga a sessão, troca o número ou lê QR.
- **Recusado** (409): individual em número usado por mais de uma empresa; trocar o titular; trocar o tipo com conversa aberta; tornar individual um canal autorizado para aplicação integrada. Aplicações só podem cadastrar e usar canais institucionais.
- **Cadastro:** `GET /canais/:id/atuacao` devolve `{ canal, setores, usuarios }`; `PUT /canais/:id/atuacao` recebe `{ tipo: 'institucional', setor_ids }` ou `{ tipo: 'individual', titular_id }`; `PUT /canais/:id/atuacao/autorizacoes/:usuarioId` recebe `{ pode_ver, pode_enviar }`; `DELETE` na mesma rota revoga o terceiro. Todas exigem `talk-canais`, usam exclusivamente a empresa da sessão e registram as alterações na auditoria. `atuacaoDoUsuario` descreve o cenário `institucional`, `individual`, `combinado` ou `nenhum`, com `celular_login_mascarado` separado de `numero_mascarado`.

## 15. Grupos corporativos

Implementado pela migration 17, pelo módulo `backend/grupos-corporativos/index.js` e pelas rotas de `backend/rotas/grupos.js`. A tela fica na aba **Grupos corporativos** do detalhe do canal. Nenhum grupo, autorização ou participante nasce da migration.

### 15.1 Modelo
- **`conversas_whatsapp`** (mesmo esquema da prova). Para grupo, guarda `grupo_ref` (`<dígitos>[-<dígitos>]@g.us`), `nome`, `importacao` e `situacao`.
  - `importacao = 'corporativa'` é grupo cadastrado; `'ignorada'` é classificação removida, com o histórico mantido.
  - `situacao = 'ativa'` grava conteúdo novo; `'inativa'` não grava.
  - Grupo sem classificação corporativa nunca fica ativo (CHECK).
  - **Um grupo ativo pertence a uma única empresa**: índice único em `grupo_ref` para os ativos.
- **`conversa_canais`:** números que observam o grupo.
  - `observa`: habilitado pelo administrador.
  - `participa`: o número está hoje no grupo, segundo o provedor.
  - `recebido_ate` e `recebido_ate_id`: ponto de recuperação por grupo e canal.
  - Um gatilho recusa canal que não seja da empresa do grupo (dona ou vinculada).
- **`grupos_detectados`:** grupos que a sessão encontrou. Guarda só nome, quantidade de participantes e se ainda participa, **nunca conteúdo nem a lista de participantes**.
- **`grupo_setores`** e **`grupo_autorizacoes`:**
  - têm chaves compostas com a empresa: setor, pessoa (`membros`) e grupo precisam ser da **mesma** empresa;
  - `pode_enviar = 1` exige `pode_ver = 1` (CHECK);
  - revogar preenche `revogada_em` e não apaga a linha.
- **`grupo_participantes`:** telefone (`@c.us`) **ou** código interno (`@lid`), nunca os dois.
- **`conversa_mensagens`, `mensagem_observacoes`, `observacoes_sem_identificador` e `grupo_sinais`** seguem a prova §1.3, com dois acréscimos:
  - `midia_id` passa a ser chave estrangeira de `midias`;
  - `conversa_mensagens` ganha a associação com o atendimento: `atendimento_id`, `associacao` (`pendente`, `ambigua`, `automatica`, `manual` ou `sem_atendimento`), `associada_por` e `associada_em`.
  - A deduplicação entre sessões continua pendente (D1). `possivel_duplicata_de` só marca o indício.
- **Gatilhos do banco:**
  - recusam mensagem e participante em grupo não cadastrado ou inativo (`grupo_nao_corporativo`);
  - recusam atendimento (`conversas.conversa_whatsapp_id`) de outra empresa;
  - recusam associar mensagem a atendimento de outra conversa.
- **`conversa_itens.conversa_mensagem_id`:** o item da linha do tempo que espelha a mensagem canônica.

### 15.2 Rotas (prefixo `/api/admin`)

**Rotas de administração** (exigem `talk-canais`; grupo de outra empresa responde 404):

| Rota | O que faz |
|---|---|
| `GET /canais/:id/grupos` | Lista `{ itens: grupoDetectado[], empresas_responsaveis }` do número. `estado` é `detectado`, `corporativo`, `desativado` ou `ambiguo` (ativo como corporativo em **outra** empresa; não revela qual). |
| `GET /grupos` | Corporativos da empresa (`grupo[]`), ativos e desativados. |
| `GET /grupos/:id` | `grupo` mais `setores`, `autorizacoes` e `opcoes` (`setores`, `usuarios` e `canais` da empresa que encontraram o grupo). |
| `POST /grupos` | Corpo `{ canal_id, grupo_ref, empresa_id?, nome? }`. Só grupo que o número encontrou. Se a classificação tinha sido removida, retoma o mesmo histórico. Recusa com 409 quando já está cadastrado ou ativo em outra empresa. `empresa_id`, se diferente da sessão, precisa ser uma empresa que a sessão administra e que usa o número. |
| `PUT /grupos/:id` | Corpo `{ nome?, setor_ids?, canal_ids? }`. Setores ativos da empresa; números da empresa que encontraram o grupo. Número retirado fica com `observa = 0`, sem apagar nada. |
| `PUT /grupos/:id/autorizacoes/:usuarioId` | Corpo `{ pode_ver, pode_enviar }`. Pessoa ativa da empresa. Enviar exige ver. |
| `DELETE /grupos/:id/autorizacoes/:usuarioId` | Revoga a autorização da pessoa. |
| `POST /grupos/:id/ativar` | Recusa com 409 se o grupo estiver ativo em outra empresa. |
| `POST /grupos/:id/desativar` | Desativa o grupo. |
| `GET /grupos/:id/participantes` | Telefone mascarado ou código interno mascarado. |
| `DELETE /grupos/:id/classificacao` | Remove só a classificação: para de gravar e revoga as autorizações. Mensagens, observações e participantes ficam. |

**Rotas da Central** (exigem `talk-atendimento` e autorização no grupo):

| Rota | O que faz |
|---|---|
| `GET /conversas/:id/grupo` | Devolve `{ grupo: null }` (não é de grupo); `{ grupo, restrito: true }` (sem autorização: só o nome); ou `{ grupo, restrito: false, permissao, canais_envio, mensagens, atendimentos, pendentes }`. Cada mensagem traz `item_id`, `autor` (nome e identificação mascarada), `canal` e `associacao`. Atendimento de outra empresa responde 404. |
| `PUT /grupos/:id/mensagens/:mensagemId/atendimento` | Corpo `{ atendimento_id }` ou `{ atendimento_id: null }`. Exige ver o grupo. O destino tem de ser atendimento **aberto** do mesmo grupo. O item da linha do tempo acompanha a mensagem. `null` marca `sem_atendimento` e o item fica onde está. |

- **Auditoria:** toda ação (`grupo.cadastrado`, `grupo.alterado`, `grupo.autorizacao_alterada`, `grupo.autorizacao_revogada`, `grupo.ativado`, `grupo.desativado`, `grupo.classificacao_removida`, `grupo.associacao_corrigida`) registra o antes → depois no resumo, com `alvo_tipo = 'grupo'`.
- **Sessão do WhatsApp:** nenhuma dessas rotas conecta, desconecta ou troca a sessão.

### 15.3 Permissões
- **Administrar** (`talk-canais`) **não** dá leitura nem envio.
- **Ver e enviar:** só `grupo_autorizacoes` dá, e é conferida a cada chamada. A pessoa precisa estar ativa, ter vínculo ativo e a empresa precisa estar ativa.
- **Grupo desativado:** quem vê continua vendo o histórico, mas não envia.
- **Classificação removida:** ninguém vê nem envia.
- **Enviar** (`canaisDeEnvio`) exige:
  - `pode_enviar` no grupo;
  - número com `participa = 1` e `observa = 1`, da empresa;
  - se o número for individual, também `canal_autorizacoes.pode_enviar` nesse número (§14).
- **Setores autorizados** delimitam onde o atendimento do grupo pode correr. Ser de um setor não dá leitura.

### 15.4 Simulado
O simulado tem os casos fixos abaixo e as mesmas rotas e regras (isolamento, enviar exige ver, ambiguidade 409, auditoria).

**Grupos:**

| Grupo | Situação |
|---|---|
| "Obra Centro" | Corporativo ativo |
| "Compras" | Desativado |
| "Família Silva" | Detectado e não classificado |
| "Fornecedor Aço" | Ativo na Horizonte (ambíguo para a J2A) |
| "Diretoria Horizonte" | Da outra empresa |

**Pessoas:** Bruno tem leitura; Carla (`?simular=atendente`) tem leitura e envio; Ana administra (`talk-canais`) sem autorização, então na Central vê "Conteúdo restrito".

**Associação ambígua:** com `?simular=grupos`, a Central ganha dois atendimentos abertos de "Obra Centro" (`cv_grp01`, `cv_grp02`) e uma mensagem `ambigua` (`cm_g4`). Sem esse cenário, os contadores da Central ficam como antes.

### 15.5 O que o processamento do WhatsApp consome (área do Codex)
Funções de `backend/grupos-corporativos`, todas síncronas e sobre o mesmo `db`:
- **`destinoDoGrupo(db, canalId, grupoRef)`**
  - Devolve `{ conversa }` só com grupo cadastrado e ativo, número da empresa e número habilitado.
  - Senão devolve `{ estado }` (`invalido`, `nao_corporativo`, `canal_fora_da_empresa` ou `canal_nao_habilitado`), e **nada do conteúdo é gravado**, só a contagem do canal.
  - Substitui o `_destino` da prova; não há mais estado "ambígua", porque o banco impede dois ativos.
- **`registrarDetectados(db, canalId, [{ grupoRef, nome, participantes }], { completa })`**
  - Recebe a lista de grupos da sessão (nome e quantidade, sem participantes).
  - `completa: true` marca como "saiu" quem não veio e atualiza `conversa_canais.participa`.
- **`registrarParticipante(db, conversaId, { telefone | lid, nome, administrador, saiu })`:** só em grupo ativo.
- **`pontoDeRecuperacao(db, conversaId, canalId)`** e **`avancarPonto(db, conversaId, canalId, { ate, id })`:** o ponto nunca recua.
- **`permissoes(db, { empresaId, usuarioId, conversaId })`** e **`canaisDeEnvio(db, ctx)`:** conferir de novo no envio, na hora de executar.
- **Ao gravar `conversa_mensagens`:**
  - `associacao` nasce `pendente` (padrão);
  - o processamento grava `atendimento_id` + `automatica` quando a regra escolhe um atendimento só;
  - grava `ambigua` quando há mais de um candidato e não escolhe.
- **Atendimento de grupo:** `conversas.conversa_whatsapp_id` aponta o grupo; o item da linha do tempo leva `conversa_mensagem_id`.
- **Rotas de atendimento:** precisam negar o conteúdo do atendimento de grupo a quem não tem `permissoes(...).ver`. A Central só esconde o conteúdo; quem garante é o servidor.

## 16. Auditoria de mensagens: falhas, lacunas e limpeza manual

Migração 20 (só acrescenta), módulos `backend/recebimento` e `backend/limpeza`, rotas em `backend/rotas/auditoria-mensagens.js`.

### 16.1 Ocorrências do recebimento (consultáveis)

| Rota | Detalhe |
|---|---|
| `GET /recebimento/ocorrencias?canal_id=&situacao=abertas\|resolvidas\|todas&tipo=&limite=` | Rotina `talk-canais`. Só a empresa da sessão; canal de outra empresa = 404. `{ itens: ocorrencia[], total }` |

`ocorrencia`: `{ id, canal_id, canal_nome, conversa_whatsapp_id, grupo_nome, escopo: 'individual'|'grupo'|'canal', tipo, motivo, detalhe, mensagem_em, periodo_de, periodo_ate, quantidade, criada_em, atualizada_em, resolvida_em, resolucao }`. **Nunca** traz conteúdo nem identificador em claro (só um SHA-256 interno, fora da resposta).

| `tipo` | Quando |
|---|---|
| `falha_gravacao` | A mensagem chegou e não foi gravada. Individual de canal de atendimento: vai para a fila de nova tentativa (a cada minuto). Grupo: a recuperação revê a partir dela. `resolucao`: `gravada`, `apagada` (limpeza manual) ou `fora_da_janela` (individual com mais de 24 h: vira lacuna) |
| `lacuna` | O WhatsApp não devolve parte do histórico. `motivo`: `janela_excedida` (canal fora mais de 24 h), `limite_conversas` (mais de 200 conversas com não lidas), `limite_por_conversa` (mais de 50 não lidas), `limite_mensagens` (grupo com mais de 1.000 desde o ponto), `falha_recuperacao` (o WhatsApp não devolveu o histórico) |
| `midia_nao_guardada` | Anexo não guardado; `motivo` = `motivo_detalhe` da mídia (§10.2) |
| `saida_nao_vinculada` | Resposta própria que não pôde ser ligada com segurança a um atendimento (§16.3); o conteúdo não foi gravado |

### 16.2 Ponto de controle e durabilidade

- `canais.recebido_ate` significa "tudo até aqui tem destino gravado". Avança só depois de: item na conversa, linha na fila de decisão do número compartilhado, linha na fila de nova tentativa, ou descarte pela regra do canal (modo teste, grupo não corporativo).
- Sem destino durável (nem a fila de nova tentativa gravou), a mensagem vira **piso**: o ponto não passa dela enquanto o processo estiver no ar, e a ocorrência guarda o horário.
- No início do canal, a recuperação começa no menor entre o ponto e a falha aberta mais antiga.
- O processo do canal trata as mensagens recebidas **uma de cada vez, na ordem de chegada** (mídia lenta não deixa a mais nova passar à frente).
- Repetição (evento + recuperação, reinício, duas tentativas) é eliminada pelo identificador da mensagem no banco. Nada aparece em dobro.

#### Pendências de decisão e de gravação (N8)

A migração 202 fixa a empresa de atendimento na entrada e dá à pendência uma referência aleatória. Para a fila anterior, a única informação disponível é a empresa vinculada ao canal no momento da migração. Confira canais que mudaram de empresa antes da implantação. Enquanto houver pendências, a alteração de empresa de atendimento ou de uso do canal é recusada. Resolva a fila antes de reconfigurar o canal.

Em **Canais → Mensagens sem decisão**, a consulta administrativa usa GET `/recebimento/pendentes-decisao`. O campo `mensagem_id` é uma referência opaca válida apenas para aquela pendência. Envie o par `canal_id` e `mensagem_id` da listagem nos POSTs de exclusão e nova tentativa. Após atualizar a versão, recarregue a lista. A API não devolve o identificador do provedor.

O período e a indicação da mensagem mais antiga usam o recebimento, com a criação da pendência como alternativa quando o instante original não está disponível. Os 30 minutos de espera contam da entrada na fila. Ao excluir, a remoção física de mídia órfã usa a mesma fila durável da limpeza manual. A reentrega sem ID é identificada por assinatura privada dos campos disponíveis, sem guardar o conteúdo na ocorrência.

### 16.3 Resposta feita pelo celular (atendimento individual)

- Mensagem própria em conversa individual que **não** saiu pela fila do Talk vira item `direcao: 'saida'`, `autor { tipo: 'atendente', id: null, nome: 'Pelo celular (fora do IA Talk)' }`, `estado: 'enviada'` e o campo novo `fora_da_central: true` no `itemConversa`.
- Só entra com **atendimento aberto** do Talk para o contato naquele número. Sem isso, nada é gravado.
- O envio da própria fila é reconhecido pelo identificador devolvido ao enviar. O supervisor espera 15 s, e adia enquanto houver envio em andamento para o mesmo número.
- **Número compartilhado:** só entra se o IA Command confirmar que a pessoa não é autorizada lá ou está em atendimento humano, e se não houver decisão pendente do contato. Sem confirmação (inclusive IA Command fora do ar), nada é gravado e fica a ocorrência `saida_nao_vinculada`. Conversas só do IA Command nunca entram.

### 16.4 Limpeza manual definitiva

| Rota | Detalhe |
|---|---|
| `POST /limpeza/previa` | `{ escopo: 'individuais'\|'grupos'\|'tudo', de, ate, grupo_id? }`. Datas ISO com fuso; `ate` não pode estar no futuro; `grupo_id` só com `grupos` (outra empresa = 404). 201 `limpeza` com `previa { atendimentos, mensagens_de_atendimento, mensagens_de_grupo, mensagens_avulsas, arquivos, protegidas: { motivo: quantidade } }` e `confirmacao: 'APAGAR'`. **Nada é apagado** |
| `POST /limpeza/:id/executar` | `{ confirmacao: 'APAGAR' }`. Mesma pessoa e empresa da prévia, em até 15 min. A seleção é refeita na mesma transação: se mudou → 409 `detalhe.motivo: 'previa_desatualizada'`, nada apagado. Prévia já usada → 409 `previa_usada`; vencida → 409 `previa_expirada` |
| `GET /limpeza` | Limpezas executadas: quem (`executada_por`), quando, filtro e resultado. `resultado.arquivos_pendentes_no_disco` = arquivos daquela limpeza que ainda serão removidos (contagem atual) |

- **Quem:** administrador da empresa (papel `admin_empresa`) ou da plataforma, **sempre na empresa da sessão**. Os demais → 403.
- **O que sai:**
  - atendimentos individuais **encerrados** inteiramente dentro do período (itens, notas, eventos, anexos, envios finalizados ligados);
  - envios avulsos da API em estado final;
  - mensagens de grupos corporativos no período (todos ou um), com os itens de atendimento que as espelham e os atendimentos de grupo encerrados no período.
- **Protegidas** (contadas na prévia, nunca apagadas): `atendimento_aberto`, `atendimento_fora_do_periodo`, `envio_pendente` (aceita, aguardando, encaminhada ou desconhecida), `retorno_pendente` (retorno ao sistema de origem não confirmado), `associada_a_atendimento_aberto`, `atendimento_protegido` (mensagem de grupo ligada a atendimento não selecionado), `entrada_aguardando_decisao`.
- **Banco e arquivos:**
  - tudo do banco sai numa transação, junto com o registro da limpeza e a auditoria `limpeza.executada` (resumo só com quantidades);
  - os arquivos cifrados saem do disco depois da confirmação;
  - um arquivo que falhar fica em `midias_remover` e é tentado de novo a cada hora (`arquivos_pendentes_no_disco` no resultado).
- **Não reimportar:** fica só o SHA-256 dos identificadores técnicos (`mensagens_apagadas`). A recuperação e os eventos reconhecem e descartam a mensagem (individual pelo identificador do canal; grupo também pelo id final, valendo para qualquer número do grupo).
- **Backups** não são tocados. Restaurar um backup antigo traz de volta o que ele contém.

### 16.5 Guarda sem expiração e retorno de versão

- Mensagens e anexos não expiram. A migração 19 tira o vencimento e cria gatilhos que valem também para gravações de versões antigas.
- No retorno de versão do pacote do Talk (`deploy/ia-talk/3-atualizar.ps1` em falha e `4-restaurar.ps1`), `preservar-midias.js` protege o banco restaurado **antes** de religar o serviço; se falhar, o serviço fica parado.
- Backup completo (`cli/backup.js --completo`): montado em `<nome>.parcial` e renomeado só no fim (cópia interrompida nunca entra na retenção). Anexo ausente já na origem vira AVISO; anexo existente e não copiado impede o backup.

### 16.6 Participantes do grupo × usuários autorizados

- `GET /canais/:id/grupos/:grupoId/participantes-atuais` (rotina `talk-canais`): quem está **no grupo do WhatsApp** hoje. Mostra o telefone completo quando disponível ou uma identificação interna mascarada, além de `origem: 'whatsapp'` e `observacao`.
- Isso **não** dá acesso no Talk. Ler e enviar pelo Talk dependem só de `grupo_autorizacoes` e das regras do canal (§15.3).
- As duas listas são independentes: alguém pode estar no grupo sem ver nada no Talk, e alguém autorizado no Talk não precisa estar no grupo.

### 16.7 Telas e simulado

- **Limpeza manual:** aba **Limpeza manual** do Histórico de mensagens (`mensagens.html?aba=limpeza`, `js/telas/limpeza-manual.js`).
  - Só aparece para `papel = admin_empresa` ou administrador da plataforma (`GET /sessao`). Os demais caem na aba Conversas, e a API recusa com 403.
  - Fluxo: filtro (dia local → ISO; o fim é limitado a agora), prévia, campo "Digite APAGAR", resultado e histórico.
  - Os 409 `previa_desatualizada`, `previa_expirada` e `previa_usada` levam a "Gerar nova prévia".
- **Ocorrências:** aba **Recebimento** do detalhe do canal (`js/telas/ocorrencias-recebimento.js`), com filtro por situação e tipo, explicação por tipo e motivo e o quadro das limitações do WhatsApp.
- **Mensagens:**
  - o anexo indisponível mostra `motivo_texto`;
  - o item com `fora_da_central` mostra o selo "Enviada pelo celular", na Central, no portal e no Histórico.
- **Grupos:** o aviso "Duas listas independentes" separa os **Usuários autorizados no IA Talk** dos **Participantes do grupo no WhatsApp**.
- **Simulado:** `backend/simulado/auditoria-mensagens.js`, com as mesmas rotas e regras e dados fictícios (nada é apagado de fato). Cenários do `?simular=` / `talk_simular`:
  - `supervisor`: sessão do Bruno, sem a plataforma;
  - `limpeza_desatualizada` e `limpeza_expirada`: a execução responde o 409 correspondente;
  - `arquivos_pendentes`: o resultado informa 2 arquivos pendentes;
  - `vazio`.

## 17. Mensageria: modelos de mensagem e lotes da API v1

Envio genérico de mensagens por sistemas de origem (ex.: SoftExpert), por telefone ou grupo
corporativo, com conteúdo pronto ou montado por modelo. Servidor: `backend/mensageria/lotes.js`,
`backend/lib/modelos-mensagem/`, `backend/rotas/mensageria.js` (telas), `backend/rotas/v1.js`
(API). Migrações 21 e 22. Telas: `modelos.html` (rotina `talk-modelos`), `envios-api.html`
(rotina `talk-envios-api`) e a seção "Envio pela API" do grupo em Canais (rotina `talk-canais`).
Especificação de máquina: `docs/openapi-v1.yaml` (`/lotes`).

**Responsabilidade.** O sistema de origem decide o conteúdo, os destinatários e o motivo do envio.
O IA Talk valida, monta (modelo), enfileira, envia e registra o que consegue comprovar. Ele não
consulta o sistema de origem e não interpreta `id_mensagem` nem `desc_lote`.

### 17.1 Autenticação e tipos de token

Sempre `Authorization: Bearer <token>`. A empresa vem do token, nunca do corpo ou da URL.

| Token | Onde é gerado | Pode |
|---|---|---|
| **Geral** da aplicação (`tk_live_…`) | Aplicações e tokens → aplicação → Tokens de API | Toda a API v1 dentro dos escopos e canais da aplicação. Em `/v1/lotes`: texto pronto ou qualquer modelo **ativo** da empresa. `POST /v1/lotes` exige o escopo `mensagens:enviar`; `GET /v1/lotes…` exige `mensagens:ler`. |
| **Do modelo** (`tk_live_…`) | Modelos de mensagem → modelo → aba Tokens (um por sistema, com apelido) | Só `/v1/lotes`, e só o próprio modelo (item com outro modelo ou com texto pronto = `token_nao_autorizado`). Usa o canal do modelo. Qualquer outra rota = 403 `token_nao_autorizado`. Modelo inativo = 403. |

O token completo aparece uma única vez, na geração; o banco guarda só o hash. Revogado = 401.
Cada token só consulta os lotes que ele mesmo enviou (o geral vê os da aplicação).

### 17.2 Modelos de mensagem

- Código `^[a-z][a-z0-9_]{1,59}$`, único por empresa, **imutável** (os sistemas de origem dependem dele).
- Texto até 4096 caracteres, com `{{variavel}}` (nome `^[a-z][a-z0-9_]{0,39}$`). Toda variável usada no
  texto precisa estar declarada, e toda declarada precisa aparecer no texto (senão 400 `requisicao_invalida`).
- Até 30 variáveis: `{ nome, obrigatoria, se_vazia: remover_linha | deixar_em_branco, descricao?, exemplo? }`.
  Valor até 1024 caracteres. Obrigatória ausente ou vazia recusa o item (`campos["variaveis.<nome>"]`).
  Opcional vazia: `remover_linha` tira a linha inteira; `deixar_em_branco` mantém o resto da linha.
- Canal: um número **institucional** da empresa (individual nunca).
- Mudar texto, variáveis ou canal gera uma **versão nova e imutável**. Cada item do lote guarda o código e a
  versão usados; editar o modelo depois não muda o que já foi aceito. A base guarda só as **10 últimas
  versões** de cada modelo (decisão do usuário, 2026-12-03): ao gravar uma nova, as anteriores a ela − 10 são
  apagadas, com registro na auditoria. O item do lote não depende delas (guarda o texto montado e o número da
  versão, sem chave estrangeira).
- Situação `ativo | inativo`. Inativo: a API recusa itens desse modelo.
- Modelos prontos do catálogo (`backend/mensageria/modelos-prontos.js`, hoje `msg_se_chamado`): a empresa
  cria com um clique, escolhendo o canal. Nada é gravado sozinho.

Rotas da tela (prefixo `/api/admin`, rotina `talk-modelos`): `GET /modelos/opcoes`, `GET /modelos`,
`GET /modelos/:id` (com `versoes`), `DELETE /modelos/:id` (rotina `talk-modelos`; exclui somente sem tokens, envios ou autorizações de grupo registrados; a pessoa deve verificar uso em sistemas externos), `POST /modelos` (`{ codigo, nome, descricao?, canal_id, texto, variaveis }`
ou `{ pronto, canal_id }`), `PUT /modelos/:id` (sem `codigo`; aceita `situacao`), `POST /modelos/previa`
(`{ texto, variaveis, valores }` → `{ texto }`, sem salvar nem enviar), `GET|POST /modelos/:id/tokens`
(`{ apelido }`, único entre os tokens ativos do modelo), `DELETE /modelos/:id/tokens/:tokenId`.
`POST /modelos/:id/enviar-teste` (`{ destino, variaveis, desc_lote?, id_mensagem? }`): envio **real** do modelo
salvo pelo mesmo `receberLote` da API, com as regras do token do modelo e sem token (sessão). Sempre disponível
para a rotina `talk-modelos` (decisão do usuário, 2026-12-03: sem chave na IA Gestão).
O lote grava `teste_usuario_id` (migração 24) e aparece como "Teste pela tela · usuário"; auditoria
`modelo.teste_enviado` com o destino mascarado; até 10 testes por minuto por usuário. Responde **sempre 200**
com `{ ok: true, resultado }` (corpo do 202 da API) ou `{ ok: false, erro }` (com `detalhe.itens` quando o lote
é recusado), porque o IIS da produção troca o corpo dos 4xx pela página "Bad Request".
Rotas da tela Envios por API (rotina `talk-envios-api`): `GET /lotes` (filtros `referencia`,
`desc_lote`, `de`, `ate`, cursor) e `GET /lotes/:id` (com `conteudo` e `arquivos` de cada item).

### 17.3 Destinos

- `{ "tipo": "telefone", "numero": "+5565999990000" }`: padrão internacional do WhatsApp (Meta), com DDI e DDD (12 ou 13 dígitos, só Brasil nesta versão); `+`, espaços, parênteses e traços são ignorados; com ou sem o nono dígito é o mesmo número. Sem o DDI → `requisicao_invalida` com `repetir: corrigir`.
- `{ "tipo": "grupo", "codigo": "suporte_cliente_alfa" }` ou `{ "tipo": "grupo", "id": "<id do grupo>" }`
  (exatamente um dos dois). Grupo de outra empresa ou inexistente = `nao_encontrado`.

### 17.4 Grupos na API: liberação e autorização por credencial

Um item para grupo só é aceito (e, de novo, só sai do despachante) com **todas** as condições:

1. Grupo corporativo **ativo** da empresa do token.
2. **Chave geral** do grupo: envios pela API ligados/pausados (tela: "Ligar envios"/"Pausar envios"; campo `api_liberado`) + código (`^[a-z0-9][a-z0-9_-]{1,59}$`, único por empresa).
3. **Credencial autorizada no grupo** (migração 22, tabela `grupo_api_autorizacoes`):
   - token geral → a **aplicação** precisa estar autorizada (vale para todos os tokens gerais dela, mesmo enviando por modelo);
   - token do modelo → o **modelo** precisa estar autorizado (vale para todos os tokens daquele modelo).
   Autorizar a aplicação não autoriza o modelo, e vice-versa. Nada é autorizado automaticamente.
4. O número institucional do canal participa do grupo e observa o grupo.
5. O canal está com envio **"qualquer número"**. Em modo de teste (`envio_modo = teste`) **grupos não
   recebem pela API**, porque a lista de teste só tem pessoas. Recusa no aceite: 403 `sem_permissao` com
   `campos.destino`. Se o canal voltar a teste depois do aceite, o envio fica `falhou` com o motivo.
   A resposta de um atendente no grupo pela Central **não muda** (segue as regras de §15).

Faltou 1–4 no aceite: 403 `sem_permissao` (`campos["destino.codigo"]` ou `campos["destino.id"]`), `repetir: nao_repetir`.
Revogar a autorização, retirar a liberação ou desativar o grupo vale também para envios já aceitos que
ainda não saíram: no despacho eles ficam `falhou` ("A autorização de envio neste grupo ou número não
está mais disponível."), e as partes seguintes do item não saem.

Rotas da tela (rotina `talk-canais`, empresa da sessão; outra empresa = 404), todas auditadas
(`grupo.api_alterado`, `grupo.api_autorizado`, `grupo.api_revogado`):

| Rota | Detalhe |
|---|---|
| `GET /grupos-integracao` · `GET /grupos-integracao/:id` | `{ id, nome, situacao, api_liberado, codigo_integracao, autorizacoes: [{ id, tipo: aplicacao\|modelo, alvo_id, nome, situacao, concedida_em, concedida_por }] }` (só as ativas) |
| `GET /grupos-integracao/opcoes` | `{ aplicacoes: [{ id, nome, situacao }], modelos: [{ id, codigo, nome, situacao }] }` da empresa (sem token) |
| `PUT /grupos-integracao/:id` | `{ api_liberado?, codigo? }`. Liberar exige grupo ativo (409) e código (400). Código repetido na empresa = 409 |
| `POST /grupos-integracao/:id/autorizacoes` | `{ aplicacao_id }` **ou** `{ modelo_id }` da mesma empresa → 201 com o grupo. Os dois ou nenhum = 400; de outra empresa = 404; já autorizado = 409. O banco recusa credencial de outra empresa (gatilho `credencial_fora_da_empresa`) |
| `DELETE /grupos-integracao/:id/autorizacoes/:autorizacaoId` | Revoga (a linha fica, com quem e quando) → 200 com o grupo |
| `GET /modelos/:id/grupos` | Rotinas `talk-modelos` **e** `talk-canais`. `{ modelo, canal, itens: [{ id, nome, codigo, grupo_situacao, canais, situacao: nao_autorizado|pronto|pendente, pendencias: [{ codigo, mensagem }], autorizado_em, autorizado_por }] }`. Pendências (mesmas regras do aceite, pelo canal do modelo): `grupo_inativo`, `sem_codigo`, `envios_pausados`, `canal_fora_do_grupo`, `canal_envio_desligado`, `canal_em_teste` |
| `POST /modelos/:id/grupos/autorizar` · `POST /modelos/:id/grupos/revogar` | `{ grupos: [ids] }` (1 a 200). Tudo ou nada: grupo inexistente ou de outra empresa = 404 e nada é gravado. Já autorizado/não autorizado é ignorado. Uma linha de auditoria por grupo. Resposta: `{ autorizados|revogados, ja_estavam?, itens }` |

O detalhe do grupo (`GET /grupos-integracao/:id`) traz também `canais: [{ id, nome, no_grupo, envio_modo }]` e, em cada autorização de modelo, `pendencias` do número do modelo.

Estado em grupo: o que o WhatsApp informar. "Entregue" e "lida" podem não vir, ou vir de só parte dos participantes.

### 17.5 `POST /v1/lotes`

Cabeçalho obrigatório `Idempotency-Key`, com registro próprio desta rota. Corpo:

```json
{
  "desc_lote": "SE-RODADA-0930",
  "mensagens": [
    { "id_mensagem": "SE-36901-1", "modelo": "msg_se_chamado",
      "destino": { "tipo": "telefone", "numero": "+5565999990000" },
      "variaveis": { "chamado": "36901", "cliente": "Empresa Exemplo", "usuario": "Maria Silva", "descricao": "Erro ao acessar o sistema" } },
    { "id_mensagem": "ERP-77", "canal": "cn_suporte", "destino": { "tipo": "grupo", "codigo": "suporte_cliente_alfa" },
      "texto": "Pedido 77 faturado.", "arquivos": [{ "nome": "nota.pdf", "base64": "<conteúdo em base64>" }] }
  ]
}
```

- Item: `modelo` **ou** `texto` (nunca os dois). Com `modelo`, o canal é o do modelo (não informe `canal`) e
  `variaveis` é um objeto. Com `texto` (até 4096), `canal` é obrigatório e precisa estar autorizado na aplicação.
  Campo fora do contrato = 400. Item sem texto, sem modelo e sem arquivo = recusado.
- `id_mensagem` (de cada mensagem, ex.: o envio do chamado) e `desc_lote` (do pedido inteiro): texto livre de 1 a 128 caracteres, opcionais, só para correlação e busca; o IA Talk devolve o `id_mensagem` em cada item da resposta. Não confundir com `item_id`/`lote_id`, que são gerados pelo IA Talk.
- **Arquivos:** até 5 por item, cada um com **exatamente um** entre `base64` e `url` (HTTPS público, com a
  proteção contra rede interna de §10.5); `nome` opcional; `midia_id` ainda não (422 `recurso_nao_suportado`).
  Até 16 MB por arquivo. O tipo vem do conteúdo real: PNG, JPEG, WebP, PDF, XLSX, DOCX, CSV, TXT, OGG e MP3.
  Vídeo = 422 `tipo_nao_suportado`. No lote inteiro, até 10 arquivos por `url`.
- **Limites:** de 1 a 50 itens; até 150 envios (partes) no lote; até 500 mensagens esperando por canal
  (acima disso o item é recusado com 429 `fila_cheia`, `tentar_depois`).
- **Partes e ordem:** o texto vira legenda do primeiro anexo quando cabe (até 1024) e o anexo não é áudio;
  senão o texto sai antes, sozinho. Cada parte é uma mensagem da fila. Uma parte só sai depois que o WhatsApp
  aceitou a anterior; se uma parte falhar ou ficar `desconhecida`, as seguintes do item não saem.
- **Aceite parcial:** cada item é aceito ou recusado sozinho. Com pelo menos um aceito → **202**. Nenhum aceito →
  **422** `lote_recusado` com os itens em `itens` (raiz), e nada fica gravado (pode corrigir e repetir com a mesma chave).
  Erro de estrutura (chave ausente, lista vazia ou grande demais, campo fora do contrato) → 400 para o lote inteiro.
- **Idempotência:** a chave vale 24 h por credencial (token geral = aplicação; token do modelo = o próprio token).
  Mesma chave e mesmo corpo → a mesma resposta, com `Idempotent-Replayed: true`, sem novo envio e sem baixar
  arquivos de novo. Mesma chave e corpo diferente → 409 `idempotencia_conflito`. Vencidas as 24 h, a chave é liberada.

**Estrutura única (2026-12-04):** toda resposta do `POST /v1/lotes` — 202 e qualquer erro (400, 401, 403, 409, 422,
429, 5xx) — tem os mesmos campos: `ok`, `lote_id`, `desc_lote`, `criado_em`, `resumo`, `itens`, `aviso`, `erro`.
Sucesso: `ok: true`, `erro: null`. Erro: `ok: false`, `lote_id`/`criado_em` nulos, `erro { codigo, mensagem, campos?, repetir }`;
lote recusado traz os itens em `itens` (não há mais `erro.detalhe.itens`); erro do pedido inteiro vem com `itens: []` e
`resumo` zerado. Com **uma mensagem só**, o `erro` principal é o motivo dela (`erro.codigo` = o código do item);
com várias, `erro.codigo` = `lote_recusado`. Os códigos HTTP não mudam. As outras rotas da v1 seguem com `{ erro }`. O "Enviar teste" da Prévia
devolve `{ ok, http, resultado }`, onde `resultado` é exatamente esse corpo.

Resposta 202 (resumida):

```json
{ "ok": true, "lote_id": "lt_…", "desc_lote": "SE-RODADA-0930", "criado_em": "…",
  "resumo": { "itens": 2, "aceitos": 1, "recusados": 1 },
  "itens": [
    { "indice": 0, "id_mensagem": "SE-36901-1", "situacao": "aceito", "item_id": "lti_…", "mensagem": "…",
      "envios": [{ "id": "msg_…", "parte": 1, "tipo": "texto", "estado": "aceita" }] },
    { "indice": 1, "id_mensagem": "ERP-77", "situacao": "recusado", "mensagem": "Recusado: …",
      "erro": { "codigo": "sem_permissao", "mensagem": "…", "campos": { "destino.codigo": "…" }, "repetir": "nao_repetir" } }
  ] }
```

### 17.6 Consulta e estados

- `GET /v1/lotes/:id` → o lote com cada item: `resultado` (`em_andamento | enviado | parcial | falhou | incerto |
  recusado | removido`), `mensagem`, `destino` (telefone mascarado ou grupo `{ id, codigo, nome }`),
  `modelo { codigo, versao }`, `partes` e `envios` com `estado`, `ultimo_erro` e `historico_estados`.
  A API **não** devolve o conteúdo; a tela Envios por API devolve (`conteudo`, `arquivos`).
- `GET /v1/lotes?desc_lote=…` → até 50 lotes do token com essa referência, mais recentes primeiro
  (para achar o lote quando a resposta do POST se perdeu).
- Estados de cada envio: os de §2 (`aceita → aguardando → encaminhada → enviada → entregue → lida`, `falhou`,
  `desconhecida`). "Enviado" só com prova do WhatsApp; `desconhecida` nunca é reenviada sozinha: confira com o
  destinatário antes de mandar de novo. Envio que não sai em 24 h (canal parado ou envio desligado) vira `falhou`.

### 17.7 Validação

Limites e fluxos validados com testes automatizados e o provedor simulado (`tests/m1-*`, `tests/m2-*`,
`tests/telas/m3-*`). Ainda **sem envio real ao WhatsApp**.

### 17.8 Erros e o campo `repetir`

Todo erro da API v1 traz `repetir`:
- `corrigir`: dado errado; repetir igual não adianta.
- `tentar_depois`: passageiro (`canal_desconectado`, `fila_cheia`, `limite_excedido`, `indisponivel`, `erro_interno`,
  `falha_download`); repetir com a mesma chave e o mesmo corpo.
- `nao_repetir`: `nao_autenticado`, `sem_permissao`, `canal_nao_autorizado`, `token_nao_autorizado`, `envio_desligado`;
  precisa de ação de uma pessoa no IA Talk.
