# Prompt de desenvolvimento — Estabilização do chamado pelo WhatsApp (IA Command · IA Talk · Jaade · SoftExpert)

> Consolidação de duas auditorias independentes (Claude e Antigravity) feita em 23/12/2026 sobre a branch `feature/ia-talk` (HEAD `d3e385dd`). As causas raiz abaixo foram conferidas no código. Onde algo ainda precisa ser confirmado, o texto diz **"validar antes"**: não presuma.

---

## 0. Papel e regras que não podem ser quebradas

Você é o desenvolvedor sênior responsável por estabilizar, de ponta a ponta, a abertura de chamado pelo WhatsApp. O objetivo de produto é:

> **Uma máquina de estados rígida, que nunca perde a etapa nem mistura texto no relato, combinada com uma IA que conversa com o cliente de forma natural, empática e inteligente, sem economia de tokens, mas sempre dentro dos trilhos.**

Regras do repositório (CLAUDE.md), obrigatórias:

1. Toda interface e toda mensagem ao cliente em **português do Brasil**.
2. **O IA Command está em produção em três empresas.** Toda mudança nele precisa ser retrocompatível, ficar atrás de uma chave **desligada por padrão** e ter teste de regressão.
3. **Recurso novo sai desligado** e é ligado por botão ou parâmetro (IA Gestão › Parâmetros por Empresa, ou a tela própria do app).
4. **Migração de banco, commit, push, pacote e publicação só com pedido explícito do usuário.** Apresente a migração antes de criá-la.
5. **Chaves e tokens nunca ficam no código** nem em arquivos de configuração versionados. Eles são cadastrados no sistema e guardados cifrados.
6. Não invente função, tabela, coluna ou rota. Antes de usar, confira com `Grep`. Os nomes marcados como **(proposta)** podem ser trocados se houver um padrão melhor no código, desde que isso seja justificado no relatório.
7. Reaproveite os padrões existentes: telas, grades no padrão `docs/padrao-telas-listagem.md`, cifra, parâmetros, fila e idempotência.
8. Pacote único: `deploy\0-gerar-pacote.ps1` e `deploy\3-atualizar.ps1`. Nunca crie script de publicação por app.
9. No `.env` local mantenha `IA_SERVICE_BLOQUEAR_TDN=1` e `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`.

---

## 1. Decisões já tomadas (não reabrir)

| # | Decisão |
|---|---|
| D-1 | A grade de anexos do SoftExpert **aceita** imagens, `.pdf`, `.zip`, `.doc/.docx`, `.xls/.xlsx`, `.txt`, `.log` e `.mp4`, **acima de 5 MB** (até 16 MB, o limite do WhatsApp). |
| D-2 | **O IA Talk deve ser independente do IA Command.** A transcrição de áudio é configurada e executada **no próprio IA Talk**, com chaves cadastradas nele, para o dia em que o Talk funcionar sem o IA Command. O IA Command mantém a transcrição dele **apenas** para decidir o roteamento no número compartilhado. Transcrever o mesmo áudio duas vezes é aceito. |
| D-3 | Se o anexo falhar **depois** da confirmação: **o chamado abre sem o anexo**, o anexo ganha uma situação própria com novas tentativas automáticas (pelo `anexarExtra`, que já existe), e a falha aparece na tela "Solicitações WhatsApp" com aviso à equipe e ao cliente. **Nunca** marcar `dispensado` quando havia arquivo, e nunca travar a fila. |
| D-4 | O ambiente é **sempre `producao`**. A Jaade nunca pergunta e nunca deduz o ambiente pelo texto. |
| D-5 | No máximo **1 anexo** por chamado, até 16 MB, nos tipos de D-1. |
| D-6 | A abertura de chamado é **exclusiva** do fluxo Jaade → SoftExpert. O IA Command **nunca** simula, promete ou anuncia um chamado. |

---

## 2. Causas raiz confirmadas

IDs de rastreio: A = áudio/roteamento, B = etapas no consumidor, C = orquestrador/intenções, D = anexo, E = fila, F = assunto, G = consultor.

### A. Áudio e roteamento
- **A1 (P0)** `apps/IA Command/modules/whatsapp/service.js:4331`: `desvioAutorizado(...)` recebe `''` quando a mensagem não é texto. A transcrição só acontece depois, em `_handleAudio` (`:4517`), já dentro do `_pipeline`. Por isso "quero abrir um chamado" por voz nunca vai para a Jaade, e a IA genérica inventa "Assunto / Descrição / Prioridade / Chamado registrado com sucesso".
- **A2 (P0)** O `_pipeline` do IA Command não tem nenhuma regra que impeça respostas como "chamado registrado/aberto/criado" nem que leve um pedido de chamado transcrito para a Jaade.
- **A3 (P0)** `apps/IA Talk/backend/atendimento/servico.js:409-417` (`_eventoMensagemRecebida`): o webhook `mensagem.recebida` envia `midia:{id,nome,mime}` **sem `voz`, `disponivel`, `tamanho` ou `motivo`**. A Jaade não consegue distinguir nota de voz de arquivo, e o consumidor (`jaade-talk-consumidor.js:184-222`) transforma o áudio em **anexo do chamado**.
- **A4 (P1)** `servico.js:267` (`_tentarComandoConsultor`): só `imagem` e `documento` são repassados. A parte `|| !!m.midia` parece não existir na mensagem normalizada (**validar antes**). Áudio e vídeo do consultor são descartados sem aviso.
- **A5 (P1)** `apps/IA Talk/backend/provedores/wweb.js:80`: os nomes padrão (`imagem`, `audio`, `video`, `documento`) não têm extensão.

### B. Etapas no consumidor (`apps/IA Service/backend/services/jaade-talk-consumidor.js`)
- **B1 (P0)** `:39`: a etapa atual fica **só na memória** (`Map sessoes`, com `aguardandoSistemaInicial`, `sistemaInicial`, `aguardandoAnexos`, `etapaAnexosConcluida`, `anexosPendentes` e `saudou`). Um reinício ou o prazo de 15 min apagam a etapa. O snapshot salvo cobre só o orquestrador.
- **B2 (P0, grave)** `:197-205`: na pergunta "deseja enviar um arquivo?", **o orquestrador já está em `AGUARDANDO_CONFIRMACAO`**. Se o cliente responde "sim" (querendo enviar), a regra não reconhece, apaga a marca da etapa e repassa o texto. O orquestrador lê "sim" como confirmação (`jaade-conversa/intencoes.js:126`), e o **chamado é confirmado sem o cliente ter visto o resumo**. O mesmo acontece com "1" depois de um reinício.
- **B3 (P0)** `:182`: uma escolha de sistema inválida apaga `s.aguardandoSistemaInicial`.
- **B4 (P0)** `:210-212`: um anexo enviado na confirmação responde só `emRascunho.resposta` e **não envia `emRascunho.resumo`**. Quando o limite de anexo já foi atingido, também não há resumo.
- **B5 (P1)** `:240-243`: ao confirmar, o código não limpa `sistemaInicial` nem `etapaAnexosConcluida`. Um segundo chamado na mesma sessão **herda o sistema** e **pula a pergunta do anexo**.
- **B6 (P1)** `:207-222`: qualquer mídia recebida fora da etapa de anexo (inclusive áudio) vira anexo pendente.
- **B7 (P2)** `:116-121`: textos enviados antes da identificação são acumulados como relato, sem filtro.

### C. Orquestrador e intenções (`apps/IA Service/backend/services/jaade-conversa/`)
- **C1 (P0, causa raiz da mistura no relato)** `orquestrador.js:1207-1210`: quando a intenção é ambígua ("cadê o resumo", "3", "não entendi"), a conversa **sai de `AGUARDANDO_CONFIRMACAO`** para `EM_ATENDIMENTO`, e a Jaade responde "me conta o que está acontecendo". A frase seguinte é **somada ao relato** (`:1074-1077`).
- **C2 (P0)** `intencoes.js:200` (regra 14): durante a coleta, qualquer texto com 2 ou mais caracteres vira `NOVA_SOLICITACAO` e é anexado ao relato.
- **C3 (P1)** `orquestrador.js:926-930`: uma correção sem sistema ou ambiente identificado **substitui o relato inteiro** pela frase da correção ("quero mudar o sistema" vira o relato).
- **C4 (P1)** `intencoes.js:100`: "voltar" significa "retomar", não "voltar uma etapa". O menu de confirmação não tem "3 - Corrigir", nem existe "trocar anexo". O "3" acaba caindo em C1.
- **C5 (P1)** `intencoes.js:55`: a palavra "teste(s)" no relato define o ambiente como **Homologação**, contrariando D-4. O mesmo acontece pela escolha "2" de ambiente em `orquestrador.js:643`.
- **C6 (P1)** `jaade-talk-consumidor.js:153`: o consumidor não passa `consultarChamadoReal`, então a consulta sempre responde "ainda não consigo consultar". "Cadê o número do chamado" não é reconhecido como consulta (regra 9 de `intencoes.js`), e depois de 15 min a conversa volta à saudação.
- **C7 (P1)** `interpretacao.js`: a IA **só classifica** a mensagem (4 rótulos, prazo de 3,5 s, depende do parâmetro `iatalk.jaade.interpretacao`). **Nenhuma resposta ao cliente é escrita por IA.**

### D. Anexo até o SoftExpert: três falhas independentes, e qualquer uma basta
- **D1 (P0)** `servico.js:415`: o IA Talk envia `midia.id` **também para mídia que não conseguiu guardar** (`armazem.registrarIndisponivel` cria o id sem arquivo). A Jaade aceita como anexo, e o job recebe "não encontrado".
- **D2 (P0)** `jaade-whatsapp-se.js:362-364`: a falha de `baixarMidia` vai só para `console.error`, e o chamado abre com `arquivo:null`. Em `softexpert-abertura-service.js:534-535` o anexo vira `resultado:'dispensado'`, e `divergenciasConclusao` (`:261`) **não exige anexo**. O chamado é dado como concluído sem anexo e sem aviso.
- **D3 (P0, decisiva para imagem/PDF/zip)** `softexpert-soap-client.js:26-27`: `ARQUIVO_ABERTURA = /^[A-Z0-9][A-Z0-9_-]{0,120}\.(LOG|TXT)$/` e `MAX_ANEXO_ABERTURA = 5 MB` foram feitos para o canal Error.log. Para o WhatsApp, `montarAnexoGradeAbertura` falha **fora do `_enviar`** com qualquer imagem, PDF, zip, doc ou mp4, com nome em minúsculas (`037493_erro.TXT`), com espaço ou com acento. Nesse momento **o chamado já foi criado no SoftExpert**, a abertura fica `criada`, a solicitação vai para `revisar`, o cliente não recebe o número e **cada nova tentativa repete o erro**. O `anexarExtra` (`:768`) usa a mesma validação.
  - *Correção da auditoria anterior:* não é que a imagem "segue sem extensão no SOAP". Ela **nem é enviada**, porque a validação rejeita antes. Corrigir só a extensão **não resolve**.
- **D4 (P1)** O nome chega sem extensão (A5) e precisa ser derivado do `mime`.
- **D5 (P1)** `iatalk-envio-service.js:283-298` (`baixarMidia`): prazo de 20 s (`TIMEOUT_MS`) para até cerca de 21 MB em base64. A função testa os dois tokens (`iatalk.envio.token`, `iatalk.jaade.token`) e devolve só o último erro. A rota `GET /midias/:id` exige o escopo `mensagens:ler` (`apps/IA Talk/backend/rotas/v1.js:233`). Os escopos dos tokens de produção precisam ser **conferidos, não presumidos**.
- **D6 (P1)** **`jaade_solicitacoes` não tem a coluna `erro`** (conferido no banco local), mas `reenviarParaFila` (`jaade-solicitacoes.js:269`) grava `erro=NULL`. O botão "Reenviar para fila" (`POST /solicitacoes-whatsapp/reenviar-fila`) quebra. Também não há onde guardar o motivo do `revisar`.
- **D7 (P2)** `preparar` e `executar` usam `slice(0,2)` e "extras", mas o limite real é 1. Um segundo arquivo é ignorado sem opção de troca.

### E. Fila e concorrência
- **E1 (P1)** `jaade-talk-fila.js:126-127`: um evento que falha trava a conversa (ordem de chegada) por até cerca de 4 min e depois é marcado como `falha` **sem nenhuma resposta ao cliente**.
- **E2 (P1)** `jaade-talk-execucao.js:70`: as mensagens de cada empresa são processadas uma por vez. Com mais chamadas de IA, um cliente lento atrasa todos os outros. A reserva do evento dura 60 s (`:100`), menos do que pode levar a IA mais o anexo.
- **E3 (P2)** `apps/IA Command/modules/whatsapp/talk-compartilhado.js:183-187`: "menu"/"opções" encerra o atendimento só no banco do IA Command, e a Jaade não fica sabendo. **Validar antes** se o IA Talk emite `conversa.responsavel_alterado` nesse caso. Se não emitir, o rascunho antigo é retomado quando o cliente volta com "1".

### F. Assunto
- **F1 (P1)** `jaade-whatsapp-se.js:131-133` (`gerarAssuntoCurto`): `candidatosElegiveis(cfg, keys)` está com os argumentos invertidos e `chamarIA({...})` usa um formato inexistente. As assinaturas reais, em `ai-provider-client.js:450` e `:597`, são `chamarIA(keys, cfg, system, user, imagens, opts)` e `candidatosElegiveis(keys, cfg)`. O erro é engolido, e **o resumo por IA nunca roda**: o texto é sempre cortado em 117 caracteres com "...". O `_classificarModuloPorIA` (`:107`) usa a assinatura correta e serve de referência.

### G. Consultor (`jaade-consultor-whatsapp.js`)
- **G1 (P1)** Qualquer relato com 5 ou mais caracteres é aceito sem validação. Texto enviado com mídia na confirmação é somado ao relato (`:286-291`). Não há voltar, corrigir nem mudar sistema. A leitura e gravação do rascunho só usam transação na confirmação.

### O que já está sólido (preservar)
Fila persistente com ordem por conversa e idempotência por `evento`; recusa de resposta quando o responsável muda (`responsavel_versao`); proteção de credenciais (`jaade-protecao.js`); busca do consultor por `LIKE` em `radar_log_clientes` ativos, com seleção automática quando há um único resultado; módulo pela triagem N1 com IA e catálogo; reserva, conferência e prova da abertura no SoftExpert (PA4-B/PA4-C); motor de transcrição Groq → OpenAI → Gemini em `apps/IA Command/modules/ai/transcription-service.js`.

---

## 3. Especificação alvo

### 3.1 Estado salvo no banco, com uma única fonte da verdade
- Criar o registro de estado da conversa no IA Service: tabela **(proposta)** `jaade_conversa_estado` com escopo `(empresa, aplicacao, canal, conversa, responsavel_versao)`, `etapa`, `dados` cifrados com `crypto-envelope`, `versao` para controle otimista, `atualizado` e `expira`. O `Map sessoes` vira só cache.
- Etapas do cliente: `MENU` → `IDENTIFICACAO` → `SISTEMA` → `RELATO` → `ANEXO` → (`ANEXO_FALHOU`) → `CONFIRMACAO` → (`CORRIGIR_CAMPO`) → `CONCLUIDO`. A etapa `CONSULTA` é transversal.
- O orquestrador continua responsável pelo rascunho, pela versão e pela confirmação (A5), mas **não decide a etapa da coleta**. Remover o atalho que faz a pergunta do anexo acontecer com o orquestrador já em `AGUARDANDO_CONFIRMACAO`: a prévia só é emitida ao entrar em `CONFIRMACAO` (corrige B2).
- **Uma etapa só avança com entrada válida para ela, ou com um comando geral.** Entrada inválida **nunca** apaga a etapa e **nunca** chega ao relato.

### 3.2 Ordem de tratamento de cada mensagem
1. **Preparar a entrada:** um áudio com transcrição vira texto (§3.6); uma mídia é classificada como `anexo_valido`, `anexo_invalido` (tipo ou tamanho) ou `indisponivel`; credenciais são protegidas.
2. **Comandos gerais**, comparados de forma determinística (normalizada, sem acento, tolerante a erro de digitação) e valendo em qualquer etapa do rascunho:
   - `cancelar`, `sair`, `menu`, `opções`: encerra o rascunho de forma limpa, com o estado e o rascunho marcados `cancelada`, e volta ao menu.
   - `voltar`: volta uma etapa, mantendo os dados.
   - `corrigir`: vai para `CORRIGIR_CAMPO` com a lista "1 - Sistema / 2 - Relato / 3 - Anexo".
   - `mudar sistema`, `alterar relato`, `trocar anexo`: vão direto para o campo indicado.
   - `meus chamados`, `cadê meu chamado`, `número do chamado`, `status do chamado`: vão para `CONSULTA` (§3.7). Ao terminar, a conversa volta à etapa anterior sem perder o rascunho.
3. **Validador da etapa** (código), §3.3.
4. **Transição** (código).
5. **Resposta** escrita pela IA redatora (§3.5), com o bloco fixo de opções acrescentado pelo código.

### 3.3 Regras por etapa
| Etapa | Entrada válida | Entrada inválida ou ambígua |
|---|---|---|
| MENU (cliente autorizado) | `1` ou pedido de chamado → IDENTIFICAÇÃO/SISTEMA; `2` → atendente; `3` → ERP (IA Command, no número compartilhado) | Permanece; IA reexplica as 3 opções |
| IDENTIFICACAO | Regras atuais (e-mail, código, telefone), sem mudança | Permanece; nada vira relato |
| SISTEMA | `1`, `protheus`, `totvs` → TOTVS Protheus; `2`, `softexpert`, `se` → SoftExpert; o classificador IA pode mapear frases livres ("é no protheus 12"), **apenas** para essas duas opções | Permanece |
| RELATO | Texto com conteúdo (sem saudação, comando ou só o nome de um campo); várias mensagens seguidas **antes** de avançar podem ser somadas, se a IA classificar como continuação | Permanece |
| ANEXO | `anexo_valido` → CONFIRMAÇÃO; `1`, `não`, `nao`, `pular`, `sem anexo` → CONFIRMAÇÃO; **"sim"/"quero enviar" mantém a etapa e pede o arquivo** | `anexo_invalido`/`indisponivel` → ANEXO_FALHOU; texto ambíguo permanece |
| ANEXO_FALHOU | `1`/`sim` → CONFIRMAÇÃO sem anexo, com o aviso "o anexo poderá ser enviado depois ao analista"; `2`/`não`/`encerrar` → encerra sem travar | Permanece |
| CONFIRMACAO | `1` confirma; `2` cancela; `3` → CORRIGIR_CAMPO; um anexo novo **substitui** o anterior e o **resumo completo é sempre reenviado** | Permanece; IA reexplica 1/2/3; **nunca** soma ao relato (corrige C1) |
| CORRIGIR_CAMPO | Campo escolhido → etapa do campo; ao concluir, volta à CONFIRMAÇÃO com resumo novo; "alterar relato" **substitui** o relato (o atual vai para o histórico) | Permanece |

Regras gerais: ambiente fixo `producao` (remover a dedução por texto e a pergunta de ambiente, corrigindo C5); assunto (`texto31`) com no máximo 120 caracteres, gerado por IA (corrigindo F1), com corte seguro como plano B; relato completo na descrição (`paragrafo3`); módulo pela triagem N1 atual. Resumo obrigatório: Cliente, Solicitante, Sistema, Ambiente (Produção), Relato, Anexo (nome com extensão ou "sem anexo") e as opções `1 - Confirmar abertura / 2 - Cancelar / 3 - Corrigir`.

### 3.4 Consultor
Aplicar as mesmas regras de etapa, comandos gerais, anexo, áudio e resumo ao `jaade-consultor-whatsapp.js`. A busca de cliente fica como está: com 1 resultado, seleção automática com o solicitante; com mais de 1, lista numerada; sem resultado, pedir outro trecho. Manter "Cliente | Usuário". Gravar o rascunho sempre em transação (corrige G1). No IA Talk, repassar também áudio e vídeo do consultor durante uma sessão ativa (corrige A4).

### 3.5 IA no diálogo: dois contratos, nenhum poder sobre o fluxo
- **Classificador por etapa:** recebe a etapa, as opções válidas e a mensagem; devolve **só** uma das opções da etapa ou `nenhuma`, em JSON validado. O resultado vale apenas se for uma opção permitida na etapa atual.
- **Redator:** recebe etapa, dados já coletados (protegidos), opções válidas, motivo (`entrada_invalida`, `anexo_falhou`, `transcricao_falhou` etc.) e a mensagem do cliente. Escreve uma resposta curta, empática e natural em português, explicando o que é esperado naquela etapa e lembrando que o cliente pode digitar `voltar`, `corrigir`, `mudar sistema` ou `cancelar`.
  - **Checagem após a resposta (código):** acrescentar o bloco fixo de opções; rejeitar e trocar por texto fixo quando houver promessa de abertura ("chamado aberto/registrado"), número de protocolo, pergunta de ambiente, pedido de senha ou dado inventado; limitar a cerca de 700 caracteres; formatação de WhatsApp.
  - **Prazo** de cerca de 8 s e **texto fixo** quando a IA não responder. A resposta ao cliente nunca depende da IA estar no ar.
  - Chaves e modelo vêm de `ai-config-service`/`ai-provider-client` (IA Service), com as assinaturas corretas. Ligado pela chave **(proposta)** `iatalk.jaade.dialogo_ia` (desligada por padrão).

### 3.6 Áudio (decisão D-2)
- **IA Talk (independente):**
  1. Nova configuração de transcrição **no IA Talk**, por empresa: ligada ou desligada (desligada por padrão), ordem dos provedores (Groq/OpenAI/Gemini) e chaves **cifradas** com `apps/IA Talk/backend/seguranca/cifra.js`, no padrão do token de modelo da migração 23.
  2. Tela no IA Talk seguindo o padrão do app, com uma rotina que espelhe o item de menu.
  3. Extrair o motor de `transcription-service.js` para uma **biblioteca compartilhada** que receba as chaves por parâmetro e não leia o banco do IA Command.
  4. Ao receber `audio`/`ptt`, o IA Talk guarda a mídia, transcreve e acrescenta ao webhook `mensagem.recebida`, de forma **aditiva e retrocompatível**:
     - `mensagem.transcricao = { status: 'ok' | 'falhou' | 'desligada', texto }`;
     - `mensagem.midia.voz = true`.
  5. O `tipo: 'audio'` é mantido para fins de auditoria, e a transcrição aparece na Central.
  6. Documentar a mudança no contrato do Talk (§8 / `contratos/`).
- **Jaade:** com `voz=true` e `transcricao.status='ok'`, o texto transcrito é a entrada da etapa, como se fosse digitado. Com `falhou` ou `desligada`: "não consegui entender o áudio, pode repetir ou digitar?", **mantendo a etapa**. Nota de voz **nunca** vira anexo.
- **IA Command (número compartilhado, atrás de chave desligada):** transcrever **antes** de `desvioAutorizado` e passar o texto transcrito para a decisão de quem atende, que deve se comportar igual para texto e áudio. Acrescentar ao `_pipeline` uma regra que leve pedido de chamado para a Jaade e uma checagem na resposta que **bloqueie** qualquer anúncio de chamado criado (D-6). Não mudar mais nada do comportamento atual do IA Command.

### 3.7 Consulta em ordem cronológica
- Disponível em qualquer etapa e **também sem rascunho, depois de 15 min**. Exige identidade confirmada; se ela não estiver confirmada, primeiro identificar e depois consultar.
- Fonte: `jaade_solicitacoes` do mesmo contato ou solicitante. O conteúdo é cifrado, então criar colunas pesquisáveis **(proposta)** `contato_ref`/`solicitante_ref` (hash), preenchidas para registros novos e, se possível, para os antigos.
- Formato, com as 5 mais recentes dos últimos 30 dias em ordem crescente: `JA-00000123 / SE #037512 - 22/12/2026 14:05 - <assunto curto> - <situação>`.
- Situação: mapear `estado`/`integracao`/`idprocess` para texto ao cliente (Na fila, Abrindo, Aberto, Em revisão pela equipe, Cancelado). Opcionalmente, consultar `se.situacaoChamado` (já existe).

### 3.8 Anexo de ponta a ponta (decisões D-1 e D-3)
1. **IA Talk:**
   - o webhook envia `disponivel`, `tamanho` e `motivo`, e **não envia o `id` como anexo utilizável quando não há arquivo** (corrige D1);
   - o nome recebe extensão pelo `mime` quando vier genérico (`imagem` → `.jpg`/`.png`/`.webp`; `video` → `.mp4`; `documento` → pela extensão do mime), na gravação ou na leitura (corrige A5 e D4).
2. **Coleta (Jaade):** só `anexo_valido` é aceito. Arquivo indisponível, inválido ou grande demais leva a ANEXO_FALHOU (§3.3).
3. **SOAP:**
   - nova validação para o canal WhatsApp: nome normalizado (sem acento e espaço, caracteres permitidos, **maiúsculas ou não conforme a validação em homologação do SoftExpert**), extensões de D-1 e limite de 16 MB;
   - manter a validação atual para o canal Error.log;
   - aplicar a mesma regra ao `anexarExtra`;
   - qualquer erro de montagem precisa ser **gravado como erro da etapa de anexo**, nunca disparado fora do `_enviar` com o chamado já criado (corrige D3).
4. **Job (`jaade-whatsapp-se.js`):**
   - **download falhou:** abrir sem o arquivo, gravar a situação do anexo como `pendente` com o motivo e tentar de novo depois pelo `anexarExtra` no protocolo, com espera crescente e no máximo N tentativas **(proposta: 5)**;
   - **envio SOAP do anexo falhou na abertura:** depois de N tentativas, seguir para "Abrir Chamado" (o cliente recebe o número) e deixar o anexo `pendente`/`falhou`;
   - **nunca** `dispensado` quando a solicitação tinha anexo;
   - ajustar `divergenciasConclusao` para que um anexo pendente não impeça a conclusão nem passe despercebido;
   - falha definitiva: selo na tela "Solicitações WhatsApp" (`apps/IA Service/frontend/js/jaade-solicitacoes.js`), botão "Reenviar anexo", aviso à equipe e mensagem ao cliente ("seu chamado #X foi aberto, mas não consegui incluir o arquivo; o analista vai pedir de novo se precisar").
5. **Migração (apresentar antes):** `jaade_solicitacoes` ganha **(proposta)** `erro TEXT`, `anexo_status TEXT`, `anexo_erro TEXT`, `anexo_tentativas INTEGER`, `anexo_proxima_em INTEGER`, `contato_ref TEXT` e `solicitante_ref TEXT`, com índices. Isso corrige D6.
6. **Assunto:** corrigir as assinaturas em `gerarAssuntoCurto` (F1).
7. **Escopo do token:** a tela "Conferir IA Talk" deve testar `GET /midias/:id` (ou um equivalente) e avisar se falta o escopo `mensagens:ler` (D5). Aumentar o prazo do download de mídia (proposta: 60 s) só nessa chamada.
8. Remover o código morto de "extras", mantendo o limite de 1 anexo (D7).

### 3.9 Fila
- Uma falha definitiva de evento de mensagem precisa **responder ao cliente** com um texto fixo ("tive um problema ao processar sua última mensagem, pode reenviar?"), mantendo a etapa (E1).
- Prazo de reserva maior que o tempo máximo de processamento (IA + anexo), ou renovado durante o processamento (E2).
- **(Proposta, validar o impacto antes)** processar conversas diferentes da mesma empresa em paralelo, com limite (por exemplo, 4), mantendo a ordem dentro de cada conversa.
- E3: se o Talk não avisar a Jaade quando o cliente volta ao menu, propagar o evento para encerrar o rascunho.

---

## 4. Fases (cada uma vira um commit separado, e só com pedido do usuário)

| Fase | Escopo | Migração | Chave |
|---|---|---|---|
| 0 — Correções imediatas | B2, B3, B4, B5, B6 (áudio não vira anexo; responde "não consigo ouvir áudio ainda, pode digitar?"), C1, C2, C5, F1, D1 (`disponivel` no webhook e recusa na coleta) | Não | Correções sem mudança de comportamento desejado |
| 1 — Anexo até o SoftExpert | D2, D3, D4, D5, D6, D7, A5, §3.8 completo | **Sim** (`jaade_solicitacoes`) | Nova regra SOAP só para o canal IA-WHATSAPP |
| 2 — Máquina de estados | §3.1–3.4, B1, B7, C3, C4, G1, A4, E1, E2, E3 | **Sim** (`jaade_conversa_estado`) | `iatalk.jaade.maquina_v2` (proposta), desligada |
| 3 — Diálogo com IA | §3.5 | Não | `iatalk.jaade.dialogo_ia` (proposta), desligada |
| 4 — Áudio | §3.6 (biblioteca compartilhada, configuração no Talk, webhook, Jaade, IA Command) | **Sim** (configuração no Talk) | Desligada no Talk e no IA Command |
| 5 — Consulta | §3.7, C6 | Usa as colunas da Fase 1 | Desligada |

Cada fase precisa de **suíte verde nos três apps** antes de ser concluída. A suíte do IA Service roda com `--test-concurrency=4`; os testes de telas do IA Talk rodam em série.

---

## 5. Testes automatizados obrigatórios (`node:test`, nas pastas `tests/` de cada app)

Use os testes `jaade-*.test.js` existentes como modelo, com o SoftExpert e o IA Talk simulados. Sem chamadas reais à IA nos testes unitários.

1. **Áudio:**
   - nota de voz "quero abrir um chamado" chega à Jaade e inicia a abertura;
   - transcrição falha → pedido amigável de repetição, etapa mantida;
   - transcrição desligada → idem;
   - nota de voz em cada etapa nunca vira anexo;
   - IA Command: áudio com pedido de chamado vai para a Jaade quando a chave está ligada, e o comportamento atual se mantém com a chave desligada;
   - a resposta do IA Command nunca contém anúncio de chamado criado.
2. **Mensagens confusas:** em cada etapa, texto aleatório, "cadê o resumo", "não sei", "3", emoji ou figurinha mantêm a etapa, e o relato não muda.
3. **B2:** "sim" na pergunta do anexo **não confirma** e pede o arquivo; "1" depois de um reinício simulado não confirma sem resumo.
4. **Reinício no meio do fluxo** (cache em memória apagado), em cada etapa: o fluxo continua da etapa salva.
5. **Navegação:** voltar, corrigir com cada campo, mudar sistema, alterar relato (substitui, sem somar) e trocar anexo (substitui e reenvia o resumo); cancelar, sair e menu deixam o rascunho limpo.
6. **Segundo chamado na mesma sessão:** pergunta o sistema e o anexo de novo (B5).
7. **Anexo na coleta:** válido (imagem `imagem` → `.jpg`); indisponível; tipo inválido; acima de 16 MB → ANEXO_FALHOU → respostas "1/sim" e "2/não"; anexo enviado na confirmação reenvia o resumo (B4).
8. **Anexo no job:**
   - download com erro 404/403 → abre sem o arquivo, `anexo_status='pendente'`, nova tentativa via `anexarExtra` com sucesso e também com falha definitiva (selo e avisos);
   - SOAP recusa o anexo → depois de N tentativas o chamado é aberto e o cliente recebe o número;
   - nomes `foto.JPG`, `relatório final.pdf`, `log.txt` e `imagem` geram nomes válidos;
   - o canal Error.log continua com a regra antiga;
   - `reenviarParaFila` funciona (D6);
   - uma falha não trava os outros chamados da fila.
9. **Assunto:** relato longo gera assunto de até 120 caracteres pela IA (simulada); com a IA fora, corte seguro.
10. **Consulta:** "cadê o número do chamado" com rascunho ativo, sem rascunho e depois de 15 min lista em ordem crescente no formato do §3.7; contato sem chamados recebe resposta amigável.
11. **Consultor:** busca com 0, 1 e vários resultados; áudio e vídeo repassados; comandos gerais; texto com mídia na confirmação não soma ao relato.
12. **Fluxo completo:** menu → identificação → sistema → relato → anexo → resumo → confirmação → job → SoftExpert simulado (criação, anexo, IDPROCESS, "Abrir Chamado") → aviso ao cliente com o número.
13. **Regressão:** suítes completas do IA Command (incluindo `tests/talk-compartilhado.test.js`), do IA Talk e do IA Service.

---

## 6. Não fazer
- Não dar à IA autoridade para mudar a etapa, confirmar, cancelar ou abrir chamado.
- Não perguntar nem deduzir o ambiente.
- Não somar ao relato texto recebido fora da etapa RELATO.
- Não colocar chaves de IA no IA Talk por arquivo de configuração ou `.env`: só pelo cadastro cifrado.
- Não alterar o comportamento do IA Command fora do roteamento de áudio e da proibição de anunciar chamado, e sempre atrás de chave.
- Não usar `git stash`, `checkout` ou `restore` para preparar pacote; não fazer commit, push, pacote, migração em produção ou publicação sem pedido.

## 7. Entrega esperada a cada fase
1. Lista de arquivos alterados, com caminho completo.
2. Migrações (apresentadas **antes** de criar).
3. Resultado das suítes, com números.
4. IDs (A1…G1) resolvidos e pendentes.
5. Chaves criadas e como ligar.
6. Plano de retorno.
7. Riscos para as três empresas do IA Command.
