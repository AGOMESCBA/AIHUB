# Plano: unificar as 12 rotinas e abrir as APIs

Data: 27/12/2026. Situação: **lotes 1, 2, 5 e 7 prontos na base local, sem commit, todos em Antigo**. Os demais estão planejados e só começam com autorização.

## Regras para todos os lotes

1. **Fotografar antes.** Um teste grava o que a rotina envia hoje: endereço, cabeçalhos, corpo, tempo limite e mensagem de erro.
2. **Trocar só o meio de envio.** Canal, destino, textos, telas e regras não mudam.
3. **Comparar depois.** O mesmo teste precisa passar com o código novo. Diferença só entra se estiver escrita neste plano.
4. **Não criar repetição automática.** Envio em dúvida continua em dúvida.
5. **Um lote por vez.** O próximo só começa com o anterior testado. Rotinas iguais vão no mesmo lote, uma de cada vez.
6. **Volta simples.** Cada rotina tem uma chave por empresa, Antigo ou Novo, e começa em Antigo (ver "Chaves e limpeza").

## Dependência da CENTRAL-V5

A CENTRAL-V5 já alterou, sem commit, nove arquivos que este plano também muda: os quatro do Agente Local, os dois do SoftExpert no IA Recruit, os dois de e-mail do IA Recruit e o `platform-routes.js`. Essas rotinas devem ser trocadas **em cima da CENTRAL-V5**, para não perder a proteção de certificados e chaves.

| Pode começar já | Só depois da CENTRAL-V5 |
|---|---|
| Lote 1, lote 2 e a parte do IA Talk no lote 3 | Parte do IA Recruit no lote 3, lotes 4, 5 e 6 |

## Limites que eram fixos (configuráveis desde 27/12, em Central de APIs, aba Acessos)

| Onde | Padrão, igual ao que era fixo |
|---|---|
| IAHub inteiro (`index.js`) | 500 pedidos por minuto por endereço de internet |
| API do IA Talk (`rotas/v1.js`) | 120 pedidos por minuto por token |
| IA Talk inteiro (`servidor.js`) | 600 pedidos por minuto por endereço de internet |

A porta de entrada fica dentro do IAHub, então o limite do IAHub também vale para ela.

## Os lotes

| Lote | Rotinas | Risco | Como fazer |
|---|---|---|---|
| 1. Chamadas ao IA Command | 4 | Baixo a médio | Iguais: mesmo lote |
| 2. Telegram | 1 | Baixo | Sozinha |
| 3. Envio de e-mail | 2 | Médio | Mesmo lote, IA Talk primeiro |
| 4. Teste da chave de pesquisa | 1 | Baixo | Sozinha |
| 5. SoftExpert no IA Recruit | 2 | Médio a alto | Uma por vez |
| 6. Agente Local | 2 | Alto | IA Service, observar, depois IA Command |

### Lote 1. Chamadas ao IA Command

Criar um cliente único em `packages/`, que também atenda os processos separados. O IA Command não muda.

| Ordem | Rotina | Arquivo | Atenção |
|---|---|---|---|
| 1 | Alerta de falha de job | `modules/jobs/alerta.js` | Tempo limite próprio. A reserva por e-mail e Telegram continua. |
| 2 | Notícias para grupos | `apps/IA Service/backend/services/noticias-agenda-service.js` | 120 s. Envio em dúvida não se repete. |
| 3 | Avisos da Jaade | `apps/IA Service/backend/services/jade-pa-aviso-service.js` | 120 s, e 5 s na consulta de canais. O Radar usa este mesmo arquivo. |
| 4 | Código de acesso ao chat | `apps/IA Service/backend/routes/login-externo-routes.js` | É login, por isso fica por último. Manda duas mensagens, nesta ordem. |

Duas diferenças aprovadas no código de acesso, só em Novo:
- Hoje não há tempo limite. Em Novo: 30 s, igual ao IA Talk.
- Hoje ele lê só `SVC_WHATSAPP_OTP_SECRET`. As outras leem antes `IAC_WHATSAPP_SERVICO_EXTERNO_SECRET`, na mesma ordem que o IA Command confere. Em Novo: a mesma ordem.

Mensagens de erro: em Novo, a falta do segredo e o erro sem descrição usam o mesmo texto nas quatro rotinas.

Existe uma quinta cópia, a reserva do código de acesso do IA Talk (`apps/IA Talk/backend/acesso/envio-codigo.js`). Ela não está entre as 12 e pode entrar no fim do lote.

**Testar:** um job com falha, uma notícia, um aviso da Jaade e uma entrada no chat pelo telefone.

### Lote 2. Alerta no Telegram

- **Arquivo:** `apps/IA Command/modules/whatsapp/operational-alerts.js`.
- **Troca:** o envio direto passa a usar `alertas-reserva.enviarEnv`, que o próprio arquivo já usa em outro caminho.
- **Diferenças:** passa a ter tempo limite, corta o texto em 4.000 caracteres e não mostra a prévia de links.
- **Manter:** o intervalo entre alertas iguais e o formato do retorno.
- **Testar:** alerta com e sem Telegram configurado, e com o Telegram recusando.

### Lote 3. Envio de e-mail

| Ordem | Rotina | Arquivo |
|---|---|---|
| 1 | Código de acesso por e-mail | `apps/IA Talk/backend/acesso/envio-codigo.js` |
| 2 | E-mail do processo seletivo | `apps/IA Recruit/backend/processo-seletivo/email-imap.js` e `routes.js` |

- **Troca:** só a criação da conexão de envio. Textos, remetente e conta de cada empresa ficam iguais.
- **Atenção:** o IA Recruit usa uma conexão que não confere o certificado, e o IA Talk confere. A regra de cada um fica como estiver na CENTRAL-V5.
- **Fora do lote:** a leitura de currículos por e-mail.
- **Testar:** Gmail e servidor próprio, senha errada e o botão de teste das duas telas.

### Lote 4. Teste da chave de pesquisa

- **Arquivo:** `apps/IAHUB/backend/platform-routes.js`.
- **Troca:** a chamada passa para `packages/integracoes`.
- **Testar:** chave certa, chave errada e sem internet, com as mesmas mensagens de hoje.

### Lote 5. SoftExpert no IA Recruit

| Ordem | Rotina | Arquivo | Atenção |
|---|---|---|---|
| 1 | Envio direto antigo | `integracoes/SECurriculo/service.js` | Uma operação só, com campos fixos. |
| 2 | SE Flow API | `integracoes/SEApiConfigurator/engine.js` | XML montado pelo cadastro da tela. |

- **Antes de começar:** conferir o endereço e o certificado do SoftExpert de cada empresa. A biblioteca comum recusa certificado inválido e endereço de rede interna.
- **Prova:** comparar o XML antigo e o novo de cada cadastro existente.
- **Defeito conhecido:** valor com `$&` sai corrompido no SE Flow API. A troca corrige, e o teste deve mostrar isso.
- **Testar:** enviar um currículo e uma vaga em homologação, antes de qualquer uso real.

**Feito em 27/12** com `packages/softexpert`, chaves `rec-se-flow` e `rec-se-curriculo`. Em Novo, o certificado é conferido, `$&` sai certo e resposta com erro do servidor não conta como sucesso. Falta o envio real em homologação.

### Lote 7. SoftExpert na Jaade

Chaves `svc-jaade-abertura`, `svc-jaade-pa` e `svc-retorno-se`. Só o envio passou para `packages/softexpert`. A lista de processos permitidos, a montagem dos formulários e a leitura rigorosa da resposta continuam em `softexpert-soap-client.js`. O teste `tests/softexpert-chaves.test.js` prova que Antigo e Novo mandam o mesmo pedido e devolvem o mesmo resultado. Falta o teste real, uma rotina por vez, com o Retorno do consultor primeiro e a abertura por último.

### Lote 6. Agente Local

| Ordem | Rotina | Arquivo |
|---|---|---|
| 1 | Base histórica e anexos | `apps/IA Service/backend/services/agente-local-provider.js` |
| 2 | Consultas ao Protheus | `apps/IA Command/modules/erp/providers/ApiProxyProvider.js`, `connections-routes.js` e `cloud_extension/agente-local-routes.js` |

- **Troca:** só conexão e criptografia. As regras de SQL ficam no IA Command.
- **Manter:** 240 s de limite, mensagem própria para agente desatualizado e formato de erro de cada sistema.
- **Entre uma e outra:** alguns dias com o IA Service usando a versão nova.
- **IA Command:** as três empresas usam. Exige testes nas três, publicação fora do horário e cópia da versão anterior pronta para voltar.

## Testes que faltam criar

Não encontrei teste que carregue `ApiProxyProvider`, `SECurriculo`, `email-imap`, `processo-seletivo/routes` nem `operational-alerts`. Do SE Flow API há só a comparação do XML. O primeiro passo de cada lote é criar o que falta.

## Tornar as APIs públicas

Pública quer dizer: um sistema de fora usa com credencial própria. Nunca sem senha. A situação e os passos de cada API estão na Central de APIs, coluna **Pública**.

| Situação | Quantidade |
|---|---|
| Já é pública | 45 |
| Não é, mas outra API pública já faz o mesmo | 6 |
| Falta abrir | 16 |

Em 27/12 entraram as 6 mais simples: Banco Central, moedas, clima, PNCP, Compras.gov e Google (Serper). São consultas prontas (`central-apis/apis-prontas.js`). O Bing foi encerrado pela Microsoft em agosto de 2025 e fica substituído pelo Google. As rotinas atuais continuam com o código próprio.

Entraram também as 11 do SoftExpert (`central-apis/softexpert.js`). Endereço e chave ficam em Parâmetros › SoftExpert, por empresa. A gravação nasce desligada, e o sistema de fora só usa os processos, formulários, atividades, tabelas e campos liberados para ele. Consultar instância e comentar alcançam qualquer instância que a chave da empresa vê.

### Situação em 27/12/2026: as 17 resolvidas

Construídas sem commit e desligadas. Catálogo: 69 APIs, 62 públicas, 7 fechadas com equivalente público e nenhuma a abrir. A tabela seguinte é o planejamento original.
- 15 das 17 abriram. Seguem fechadas o WhatsApp da Meta (equivalente: IA Talk) e a decisão do número compartilhado (equivalente: a nova API Perguntar ao IA Command). Outra API nova consulta a situação da publicação.
- API com custo exige limite diário no sistema. O limite é por tokens, porque a tabela de preços está vazia.
- Diários oficiais entrega o que o IA Licita já coletou. O Querido Diário mudou para `api.queridodiario.org.br` e não respondeu desta máquina: conferir a coleta.
- Tabelas novas: `central_apis_consultas` e `central_apis_publicacoes`, criadas sozinhas.
- Não houve chamada real de e-mail, Telegram, IA ou rede social.

**Teste real no SoftExpert (J2A):** 10 das 11 operações funcionaram pelo Novo. A `executeActivity` chegou e foi recusada por regra do formulário (-20). A lista em grade foi corrigida só no Novo. A chave cadastrada no IA Recruit para o segundo servidor da J2A responde 401.

**IA Recruit no próximo pacote (pedido do usuário, 27/12/2026):** ao ligar, `SEApiConfigurator/ajuste-servidor.js` passa, uma única vez, as configurações do servidor `j2aconsultoria` para o servidor e a chave da Jaade da mesma empresa. A Jaade só é lida. O cadastro anterior fica em `empresa_N.antes-servidor-softexpert.json`. O processo `ddcdt.001` não existe nesse servidor e o molde da grade da vaga tem textos de exemplo; por isso o ajuste também liga o envio direto para a tabela DDCDT.

**Auditoria das chaves:** feita por Claude e repetida pelo Antigravity em 27/12/2026, as duas favoráveis. Corrigido depois dela: as operações do SoftExpert com vários envios decidem Antigo ou Novo uma vez, no começo (`chaves.modoAtual`). Agora são 14 rotinas com chave: entraram o login do IA Talk por WhatsApp e por e-mail, o e-mail do IA Recruit e o teste da chave de pesquisa. O Agente Local (IA Service e IA Command) ganha chave só depois de juntar a CENTRAL-V5, que muda as mesmas linhas (F15). O botão de teste de e-mail do IA Talk segue pelo código próprio.

**Currículo e vaga:** a tabela DDCDT não tem campo de vaga. O envio direto leva "Vaga N - nome" no campo escolhido na tela (`campo_vaga`; na J2A, OUTR). Se criarem um campo próprio no SoftExpert, basta trocar o nome na tela.

**Querido Diário:** sem defeito no IA Licita, que já segue o endereço novo. A API deles respondia 503 em 27/12/2026.

### As 17 restantes, reclassificadas em 27/12/2026

Critério: o que já existe pronto no IAHub, o custo de um erro e o que pode vazar.

| Etapa | APIs de hoje | Vira | Dificuldade | O que já existe |
|---|---|---|---|---|
| Sem desenvolver | WhatsApp da Meta (1) | Nada novo: a entrada é a do IA Talk | Nenhuma | API de envio do IA Talk |
| 1. Mais simples | Telegram, enviar e-mail, situação do Agente Local, diários oficiais (4) | 4 APIs | Baixa | Envio dos alertas de reserva, lista de conexões do agente, coletores do IA Licita |
| 2. Inteligência artificial | OpenAI/Groq/DeepSeek, Claude, Gemini, transcrição, vetores, pesquisa (6) | 4 APIs | Média | Cliente de IA, pacote de transcrição e tabela de preços do IA Service |
| 3. Redes sociais | Instagram e LinkedIn (2) | 1 API de pedido de publicação | Média | Publicação do Notícias |
| 4. Dados do cliente | Consulta ao banco, anexo do SoftExpert, leitura de e-mail (3) | Consultas prontas | Alta | Agente Local, leitura de anexos e de e-mail |
| 5. IA Command | Decisão do número compartilhado (1) | Perguntar ao IA Command | Muito alta | Motor do chat, com as permissões por usuário |

**Etapa 1.** Conta, robô e destino saem de Parâmetros. Quem chama não informa servidor nem senha.
- Telegram: conversa de destino fixa por sistema.
- E-mail: destinatários ou domínios liberados por sistema. Sem anexo na primeira versão.
- Agente Local: devolve só nome da conexão e se responde.
- Diários: começa pelo Querido Diário. DOU exige login, e DOU, TCE-RS e Sistema S vêm em arquivos grandes: a API entrega o que o IA Licita já coletou.
- Pronto quando: limite respeitado, pedido repetido não envia de novo e destino fora da lista é recusado.

**Etapa 2.** Antes, criar o limite de gasto por sistema, por dia e por mês, com bloqueio ao atingir.
- Gerar texto: uma API só para os cinco provedores. Provedor e modelo saem de uma lista liberada.
- Transcrever áudio: usa `packages/transcricao`, com limite de tamanho e tipo.
- Gerar vetores: modelo e formato fixos.
- Pesquisar com IA: limite próprio, por ser a mais cara.
- Pronto quando: o gasto registrado bate com a tabela de preços e o bloqueio funciona.

**Etapa 3.** O sistema de fora pede, uma pessoa aprova na tela do Notícias e só então publica. Nunca publica direto.

**Etapa 4.** Nenhuma aceita SQL, caminho de arquivo ou caixa de e-mail inteira.
- Consultas prontas: cadastradas por nós, com nome e campos fixos, só leitura, liberadas por empresa.
- Anexo: recebe o número do chamado e devolve o arquivo.
- E-mail: devolve currículos ou chamados já lidos, sem mexer na marcação de lido.
- Depende do lote 6 (Agente Local) em cima da CENTRAL-V5.

**Etapa 5.** Exige empresa e usuário em cada pergunta, para valerem as permissões do chat. Testes nas três empresas, desligada por padrão. Não altera o IA-OWNER.

Cada etapa sai desligada, com testes sem rede e a tela da Central atualizada. A seguinte só começa com a anterior aceita.

## O que a produção precisa para funcionar

Nada precisa ser cadastrado de novo. As tabelas nascem no primeiro acesso e as chaves das rotinas começam em Antigo.
- **SoftExpert:** em branco em Parâmetros, a Central usa o endereço e a chave que a Jaade já usa; sem Jaade, os do IA Recruit (`central-apis/softexpert-conexao.js`). Nada é copiado. A gravação nunca é herdada.
- **IA Talk e Serper:** usam o que a empresa já tem em Parâmetros e na IAHub Platform.
- **Conferência:** a aba Chaves mostra, por empresa, "Pronta para ligar" ou o que falta (`central-apis/prontidao.js`), e o vencimento da chave do SoftExpert.
- **Não acompanham a publicação:** API, sistema de fora ou token criados na base local.

A porta de entrada está construída na base local (`central-apis/porta.js`), desligada e sem commit. Atende as APIs cadastradas na Central, as 6 consultas prontas e três consultas do IA Talk. Ela tem ou depende de:
- token por sistema e empresa, mostrado uma vez e que possa ser cancelado;
- lista das APIs que cada token pode usar;
- limite de uso por minuto e por dia, configurável na tela, por sistema, com a opção "Sem limite". Padrão: 120 por minuto e 5.000 por dia;
- chave contra repetição nas gravações;
- registro de quem chamou, sem guardar o conteúdo;
- documentação para o parceiro;
- liberação no IIS, que depende de pedido próprio de publicação.

O IA Talk já tem esse modelo de token, e ele deve ser reaproveitado.

## Chaves e limpeza (validado pelo usuário em 27/12/2026)

**Chave das 12 rotinas.** Fica em Central de APIs, aba Chaves. Vale por rotina e por empresa. O alerta no Telegram tem uma chave só, porque não pertence a uma empresa.
- Começa em Antigo. Se a chave não puder ser lida, vale o Antigo.
- A mudança vale na chamada seguinte, sem reiniciar.
- O sistema nunca repete sozinho pelo caminho antigo um envio que falhou no novo, porque a mensagem poderia sair duas vezes.
- Cada troca de chave fica registrada com usuário, data e hora.

**Porta de entrada.** Três níveis de desligamento: a porta inteira, um sistema ou uma API de um sistema. Tudo começa desligado.

**Limpeza de cada rotina.** Só depois de 15 dias em Novo em todas as empresas, sem erro causado pela troca e com o aceite do usuário. Remove o código antigo, a chave e os testes do caminho antigo. Um lote só está concluído depois da limpeza.

**Limpeza geral dos sistemas.** Projeto separado, depois dos lotes:
1. Levantar, sem apagar, o que parece não ter uso, com a prova de cada item.
2. Conferir o que é chamado de fora do código: Protheus, SoftExpert, serviços do Windows, jobs e links já enviados.
3. O usuário aprova a lista.
4. Remover um sistema por vez, com testes. IA Command por último.
5. Tabelas e dados não entram nessa limpeza. Exigem decisão e cópia próprias.
