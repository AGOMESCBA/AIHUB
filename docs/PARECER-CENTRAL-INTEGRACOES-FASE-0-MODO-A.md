# Central de Comunicações e Integrações: parecer da Fase 0, modo A

- **Pedido de referência:** `docs/PROMPT-CENTRAL-INTEGRACOES-IA-TALK-V4.md`
- **Data:** 26/12/2026
- **Revisão examinada:** branch `feature/ia-talk`, commit `c97b1316`, sem alterações em arquivos rastreados
- **Autor:** Claude

**Modo.** A V4 chegou sem indicação de modo. Pela seção 1 dela, vale o modo A, somente leitura.

**O que foi feito.** Leitura de fontes e documentação. Duas verificações locais sem carregar módulos do projeto: uma expressão regular com texto fictício e a comparação textual entre rotas e OpenAPI.

**O que não foi feito.** Nenhum teste do projeto, serviço, banco, produção ou destino externo foi acionado. Nenhuma pasta `data/`, `tmp/` ou `.env` foi aberta.

**Limite.** O texto da V3 do Antigravity não está em `docs/`. O que se atribui a ele aqui vem da V4.

Classificação das evidências: **observado** (lido no código), **deduzido**, **reproduzido** (só nas duas verificações acima), **refutado**, **informado** e **pendente**.

Caminhos abreviados: `SVC` = `apps/IA Service/backend`, `TALK` = `apps/IA Talk/backend`, `REC` = `apps/IA Recruit/backend`.

> **Atualização de 26/12/2026:** a nova conferência ampliou F16 (sete arquivos, não quatro) e N4 (15 pontos de gravação), e incluiu N10 e N11. Em caso de diferença, vale `docs/PROMPT-CENTRAL-INTEGRACOES-IA-TALK-V5-CORRECOES.md`.

---

## 1. Parecer executivo

| Objeto | Parecer | Motivo |
|---|---|---|
| Desenho | Aprovado com condições | Falta decidir se D2 vale na Central (decisão 2) |
| Construção isolada (modo B) | Aprovada com condições | Depende de provar o bloqueio de saídas antes de carregar os módulos |
| Observação real | Não aprovada agora | O observador ainda não existe nem foi testado |
| Piloto com escrita | **Reprovado** | Recuperação não ensaiada, Recruit sem testes, F3 em aberto |

**O que muda em relação aos pareceres anteriores**

1. **O risco mais urgente não estava nas listas (N4).** O IA Recruit e o cadastro do IAHub tratam arquivo JSON ilegível como vazio. A gravação seguinte substitui o arquivo inteiro. Uma única falha de leitura pode apagar os dados de uma empresa ou a lista de usuários. O atualizador não copia esses arquivos.
2. **F12 estava errado, inclusive no meu parecer.** São 25 rotas no código e 11 no contrato. Faltam 14 e **não sobra nenhuma**. O `POST /lotes/{id}` era a descrição do webhook, contada por engano.
3. **F3 tem uma causa concreta.** Um erro na expressão regular rejeita qualquer prefixo que contenha a letra "s".
4. **N2 está refutado nos caminhos normais.** Há dois ramos sem registro durável, ambos de configuração ou identificador ausente.
5. **F8 foi reduzido na parte de concorrência.** Os quatro módulos leem e gravam de forma síncrona, em um só processo. O risco real é a interrupção no meio da gravação, que é N4.
6. **Mudei minha recomendação de primeira gravação:** de C17 (vaga) para C18 (função). O motivo está na seção 6.

**Próxima ação segura:** autorizar o modo B para os itens 1 a 4 do plano da seção 5. São testes e uma prova de recuperação, sem mudar o comportamento do sistema.

---

## 2. Divergências e situação dos achados

"Consenso" indica que os pareceres concordavam. Isso não é prova: cada item foi relido no código.

### F1 a F16

| ID | Situação atual | Evidência | Gravidade | Responsável | Mitigação | Encerra quando |
|---|---|---|---|---|---|---|
| F1 | **Observado.** Consulta vazia muda a abertura para `recusada`. A nova reserva grava outra `referencia` na mesma linha | `SVC/services/softexpert-abertura-service.js:188-191, 526-528, 794-801` | Alta. É consequência aceita de D2; o defeito é não registrar | Jaade | Histórico por tentativa e varredura | T03 mostra órfão detectado |
| F1b | **Observado.** No WhatsApp a nova abertura ocorre na mesma chamada | `SVC/services/jaade-whatsapp-se.js:405` | Alta | Jaade | Igual a F1 | T03 |
| F1c | **Deduzido.** O PA liga o chamado incerto pela referência atual. O chamado antigo tem outra referência e segue sem espera | `SVC/services/jade-pa-aberturas-pendentes.js`, `avaliar` | Alta | Jaade | Alerta ao detectar órfão; sem ação automática | T03 com PA |
| F1d | **Observado.** `SUCCESS` sem `RecordID` vira `recusada` | `softexpert-abertura-service.js:539` | Média. Não há registro de ter ocorrido | Jaade | Registrar como ocorrência própria | T13 |
| F2 | **Observado.** Quatro políticas: abertura libera na hora; auxiliar confere pelo título e tenta até 3 vezes; ATV-JAADE e retorno do consultor não repetem | `SVC/services/jade-pa-service.js`, `_encaminhar` e `_movimentarPa`; `retorno-softexpert-executor.js:18` | Média. Efeitos distintos podem pedir regras distintas | Jaade | Documentar por operação antes de unificar | Tabela aprovada |
| F3 | **Reproduzido** na expressão; **pendente** no efeito. Aceita `WorkflowID` sem prefixo, `urn:` e `m:`. Rejeita `ns1:`, `ns2:`, `tns:` e `SOAP:`. O cliente do Service lê `RecordID`, nunca `WorkflowID` | `REC/integracoes/SEApiConfigurator/engine.js:103` | Média; impeditiva para C16 e C17 | Recruit | Ver detalhe abaixo | Resposta real anonimizada e vínculo salvo |
| F4 | **Observado.** Falha ao salvar o número é descartada. A repetição executa o fluxo inteiro | `engine.js:285-293`; `SEVaga/routes.js`, `/enviar` e `/reenviar` | Crítica | Recruit | Guardar o número na execução antes de atualizar a vaga | T10 |
| F5 | **Observado.** O fluxo não confere HTTP nem exige `SUCCESS`. A execução direta de configuração registra `erro_http`; o fluxo, não. `<soap:faultstring>` com prefixo também escapa, porque a busca é por `<faultstring` | `engine.js:70-97, 275, 310` | Alta | Recruit | Observar por operação antes de exigir | T13 |
| F6 | **Observado.** Certificado não validado, `http` aceito e endereço livre | `engine.js:159-173` | Alta | Recruit e segurança | Inventariar destinos; depois lista permitida | T19 |
| F7 | **Observado.** A grade não consulta `jaIntegrado`. `parcial` não conta como integrado e a repetição refaz as etapas concluídas | `REC/integracoes/SECurriculo/routes.js:154-243`; `database.js`, `jaIntegrado` | Alta | Recruit | Identidade por candidato, vaga e etapa | T11 e T12 |
| F8 | **Observado** quanto ao conteúdo sensível. **Refutado** quanto à concorrência dentro do processo | `SEApiConfigurator/database.js:65-74`, `saveLog` | Alta (dados pessoais) | Recruit e privacidade | Mascarar; ver N4 | Sem campo sensível em log novo |
| F9 | **Observado.** O atualizador copia Talk, Licita e Service. Do IA Command, só confere se o arquivo continua existindo | `deploy/3-atualizar.ps1:138-160, 953-1027` | Crítica, somada a N4 | Operação | Item 2 do plano | T18 |
| F10 | **Observado.** Com pedido aberto, o seguinte recebe o mesmo ID e perde a origem | `modules/jobs/repositorio.js:211-221` | Média | Plataforma | Ver detalhe abaixo | T14 |
| F11 | **Observado.** O site só atende pedido de origem `evento`. Só o supervisor expira pedidos | `SVC/services/jaade-abertura-imediata.js:39`; `modules/jobs/supervisor.js:399` | Média | Plataforma | Item 7 do plano | T14 |
| F12 | **Corrigido.** 25 implementadas, 11 documentadas, 14 ausentes, zero sem rota | Seção 2.1 | Média | Talk | Teste de paridade | T24 |
| F13 | **Observado.** Confere empresa e direção, não a aplicação. Só o texto é restrito | `TALK/rotas/v1.js:224-231` | Média | Talk | Política por aplicação | T17 |
| F14 | **Observado.** O horário da varredura assina o lote inteiro. Com 20 envios de até 10 s, o último pode sair com 190 s | `TALK/webhooks/despachante.js:92-96, 136` | Média | Talk | Assinar com o relógio do envio | T15 |
| F15 | **Observado.** Certificado não validado na consulta que decide se o chamado existe | `SVC/services/agente-local-provider.js:23, 47` | Média | Jaade e segurança | Autoridade conhecida por empresa | Plano aprovado |
| F16 e N1 | **Observado** nos quatro módulos, com a mesma função | `_resolverEid` em `SEApiConfigurator/routes.js:4`, `SEVaga/routes.js:7`, `SEFuncao/routes.js:7`, `SECurriculo/routes.js:53` | Alta | Recruit e segurança | Contar primeiro; recusar depois | T20 |

### Riscos identificados pela V3 e pela V4

| ID | Situação | Detalhe |
|---|---|---|
| N1 | Confirmado | Mesmo item de F16 |
| N2 | **Refutado nos caminhos normais** | Seção 2.2 |
| N3 | **Pendente de identificação** | Não há definição na V4 nem em `docs/`. Preciso do trecho original. Não atribuí significado |

### Riscos novos

| ID | Risco | Evidência | Gravidade | Responsável | Mitigação | Encerra quando |
|---|---|---|---|---|---|---|
| **N4** | Qualquer erro ao ler o JSON devolve estrutura vazia. A próxima gravação sobrescreve o arquivo todo. A gravação não é atômica | `REC/integracoes/*/database.js`, `REC/analisador-curriculos/database.js:19`, `REC/whatsapp-curriculo/database.js:20`, `REC/processo-seletivo/database.js:13`, `apps/IAHUB/backend/crud/index.js:10-19`, `apps/IAHUB/backend/configuracoes/routes.js:421-443` | **Crítica** | Plataforma | Falhar em vez de devolver vazio; gravar em temporário e renomear | T27 |
| N5 | `GET /v1/midias/:id` entrega o arquivo completo a qualquer aplicação da empresa com `mensagens:ler`, sem conferir conversa ou aplicação | `TALK/rotas/v1.js:233`; `TALK/midias/armazem.js:132` | Alta. Exige conhecer o ID | Talk e segurança | Junto com F13 | T17 ampliado |
| N6 | Valor com `$&` ou `$$` é alterado ao montar o XML, porque entra como texto de substituição | `engine.js:126-127, 152-153` | Média | Recruit | Substituição por função | T13 ampliado |
| N7 | A resposta é acumulada por pedaços sem definir codificação. Acento partido vira caractere inválido | `engine.js:185` | Baixa | Recruit | Juntar bytes e decodificar uma vez | T13 ampliado |
| N8 | Mensagem compartilhada com mais de 30 min sem decisão do IA Command não é mais tentada. Também não achei prazo para apagar o conteúdo guardado | `TALK/atendimento/servico.js`, `retomarPendentes`; `TALK/limpeza/index.js:88` | Média | Talk e Command | Definir retenção e quem trata | Decisão 7 |
| N9 | A cópia do Talk é feita com o serviço no ar. As do Licita e do Service, depois da parada. O que entrou entre as duas não volta em uma restauração | `deploy/3-atualizar.ps1:979-1020` | Média | Operação | Registrar o instante de cada cópia; reconciliar | T18 |

Em N8, manter a mensagem guardada e avisar é comportamento previsto: há teste em `c9-compartilhado.test.js:500`. A lacuna é a retenção.

### Detalhes que afetam a decisão

**N4, como acontece.** O arquivo da empresa reúne funções, vagas, currículos, configurações e logs. O código lê tudo, altera e grava tudo.

- Se o processo cair durante a gravação, o arquivo fica incompleto.
- Se o arquivo estiver bloqueado por outro programa, a leitura falha.
- Nos dois casos o sistema segue como se a empresa estivesse vazia. O primeiro log ou cadastro consolida a perda.
- O mesmo padrão lê os cadastros do IAHub em `crud/index.js`, com lista vazia no lugar do erro.

É dedução do código. Não há registro de que tenha ocorrido. A probabilidade é baixa e o dano é total para a empresa afetada.

**F3, por que o defeito é difícil de ver.** Na expressão literal, `\\s` significa "barra ou letra s", e não "espaço". Por isso `urn:` e `m:` passam e `ns1:` falha. Em `checkSoapBody` a mesma sequência está em texto comum e funciona. Corrigir muda o que é salvo na vaga, então depende de caracterização. Se a resposta real só trouxer `RecordID`, corrigir a expressão não resolve.

**F10, o que se perde.** Se o evento chegar primeiro, o pedido manual roda como evento. Perde a reconciliação e o nome de quem pediu. Na ordem inversa, o evento é atendido pelo manual, que faz mais. Separar os pedidos por origem pode gerar duas execuções seguidas. A concessão impede que sejam simultâneas. A correção menor é promover o pedido aberto de `evento` para `manual` e registrar o solicitante.

**F13 e N5, compatibilidade.** O IA Service tenta baixar o anexo com dois tokens, `envio` e `jaade` (`SVC/services/iatalk-envio-service.js`, `baixarMidia`). Também consulta mensagens antigas com o token atual. Se os tokens forem de aplicações diferentes, restringir por aplicação sem ajuste pode deixar chamados sem anexo ou esconder o histórico de avisos.

### 2.1. F12: rotas ausentes do contrato

| Grupo | Rotas |
|---|---|
| Mídia | `GET /midias/{id}` |
| Conversas | `POST /conversas`, `GET /conversas`, `GET /conversas/{id}`, `POST /conversas/{id}/mensagens`, `POST /conversas/{id}/encerrar`, `POST /conversas/{id}/transferir` |
| Transferências | `GET /transferencias/{id}`, `GET /transferencias/indicadores` |
| Atendimento | `GET /consultores`, `POST /consultores/sessao/encerrar`, `GET /setores` |
| Retornos | `GET /retornos`, `POST /retornos/confirmar` |

As 13 fora do grupo Mídia só existem quando o módulo de atendimento está ativo. Antes de documentar, o dono do Talk precisa separar o que é público do que serve só à Jaade. O teste de paridade começa com essas 14 como divergência conhecida e falha se surgir outra.

### 2.2. N2: destino de cada mensagem recebida

O supervisor chama `receber`, que grava antes de devolver a promessa. Só depois o ponto de controle avança (`TALK/canais/supervisor.js:145-152`; `TALK/atendimento/servico.js:1094-1122`).

| Ramo | Destino | Avança? | Avaliação |
|---|---|---|---|
| Número fora da lista de teste | Contagem de descarte | Sim | Descarte autorizado |
| Atendimento, gravação normal | Conversa | Sim | Durável |
| Atendimento, banco falha e há ID | Fila de nova tentativa | Sim | Durável |
| Atendimento, banco falha e não há ID | Lança erro | Não, fixa o piso | Correto |
| Fila também falha | Lança erro | Não, fixa o piso | Correto |
| Compartilhado com IDs | Pendência antes da promessa | Sim | Durável |
| Promessa rejeitada depois | Pendência continua gravada | Sim | Durável |
| Mensagem repetida | Já existente | Sim | Correto |
| **Compartilhado sem ID final** | Só aviso no Terminal | Sim | **Sem registro durável** |
| **Canal sem empresa ou setor, ou remetente inválido** | Nenhum | Sim | Uso sem atendimento é descarte normal. Atendimento incompleto seria perda |
| Função de entrada ausente | Nenhum | Sim | Só se a montagem do servidor falhar; é ligada em `servidor.js:224` |

A tela exige setor ao ligar o atendimento (`TALK/rotas/canais.js:137-140`), o que torna o penúltimo ramo improvável. Não proponho mudar a ordem do cursor. Proponho testar os três últimos ramos em T25.

---

## 3. Inventário, desenho e provas

### 3.1. Caminhos

Todos são tratados como ativos. "Falta" é o que impede migrar. Os responsáveis são por sistema; os nomes por empresa não foram informados.

| ID | Gatilho e origem | Destino e efeito | Identidade hoje | Se falhar | Testes no repositório | Falta |
|---|---|---|---|---|---|---|
| C01 | Cliente confirma no WhatsApp | SE, cria ITSM-02 | Empresa, fonte, canal e chave | D2 | `jaade-whatsapp-se`, `softexpert-abertura` | Decisão 2 |
| C02 | Consultor confirma | SE, cria ITSM-02 | Igual a C01 | D2 | `jaade-consultor-whatsapp` | Decisão 2 |
| C03 | Job, referência de 15 min | SE, retoma e reconcilia | Igual a C01 | D2 | `jaade-auxiliares`, `softexpert-abertura` | T03 |
| C04 | Botão manual | SE, cria ou retoma | Igual a C01 | Erro na tela | `jaade-whatsapp-se` | T01 |
| C05 | Anexo pendente | SE, grade | Solicitação | D3, só o anexo | `jaade-fase1-anexo` | T04 |
| C06 | E-mail coletado, evento | SE, cria ITSM-02 | Incidente e chave | D2 | `softexpert-abertura` | Decisão 2 |
| C07 | Job, referência de 30 min | SE | Igual a C06 | D2 | `jaade-auxiliares` | T05 |
| C08 | Botão e prévia do Radar | SE | Assinatura da prévia | Erro na tela | `softexpert-abertura` | T05 |
| C09 | Mesmo problema de novo | SE, anexo | Problema do cliente | Retoma | `softexpert-abertura` | T06 |
| C10 | PA, posicionamento | SE, grade | Execução | Confere antes de repetir | `jade-pa` | T07 |
| C11 | PA, auxiliar | SE, cria e executa | Título com chamado | Confere, até 3 vezes | `jade-pa` | T09 |
| C12 | PA, ATV-JAADE | SE, movimento | Reserva antes do envio | Não repete | `jade-pa` | T07 |
| C13 | Consultor registra retorno | SE, grade, anexo e comentário | Tentativa e contrato | Não repete incerto | `retorno-softexpert-executor` | Conferir T07 |
| C14 | Recruit, currículo antigo | SE, `newTableRecord` | `jaIntegrado` | Repetição manual | **Nenhum** | T21 |
| C15 | Recruit, currículo por fluxo | SE, várias etapas | `jaIntegrado`, só sucesso total | Refaz tudo | **Nenhum** | T12 |
| C16 | Recruit, grade | SE, linhas | **Nenhuma** | Refaz tudo | **Nenhum** | F3, T11 |
| C17 | Recruit, vaga | SE, depende do fluxo | **Nenhuma** | Refaz tudo | **Nenhum** | F3, T10 |
| C18 | Recruit, função | SE, depende do fluxo | **Nenhuma** | Refaz tudo | **Nenhum** | T22 |
| C19 | Recruit, executar configuração ou fluxo | Endereço livre | **Nenhuma** | Erro na tela | **Nenhum** | T19 |
| C20 | Recruit, teste de conexão | Endereço livre | Não se aplica | Erro na tela | **Nenhum** | T19 |
| C21 | API do Talk, mensagens e lotes | WhatsApp | Chave por 24 h | Fila do Talk | `c3-envio`, `m2-lotes-api`, `g8-idempotencia` | Mantido |
| C22 | Talk avisa a Jaade | IA Service | ID do evento | Reentrega por 24 h | `j2-webhook-jaade`, `g7-reentrega` | F14 |
| C23 | SoftExpert chama o Talk | WhatsApp | Chave do chamador | Fila do Talk | `m2-lotes-api` | Cadastro do lado do SE |
| C24 | Avisos do PA e do Radar | Talk ou canal do Command | Lote e item | Por canal | Parcial | Mapear por empresa |
| C25 | IA Command, canal próprio | WhatsApp | Mensagem | Próprio | `talk-compartilhado`, `whatsapp-wa-lid-autorizacao` | T16 |
| C26 | IA Command, ERP e IA | ERP e provedores | Consulta | Próprio | Suíte do Command | Mantido |
| C27 | Recruit, Meta, WhatsApp e e-mail | WhatsApp, IMAP e SMTP | `processedIds` no JSON | Não mapeado | **Nenhum** | Mapeamento |
| C28 | Radar, caixa de e-mail | IMAP e SMTP | Cursor com a mensagem | Retoma | Há testes do Radar | Mantido |
| C29 | Notícias e redes | Redes e fontes | Item e destino | Job | Há testes de Notícias | Só catálogo |
| C30 | Licita e portais | Leitura e e-mail | Próprio | Próprio | 11 arquivos | Mantido |
| C31 | Alertas de Jobs e parâmetros | WhatsApp, e-mail e Telegram | Chave do alerta | Canal reserva | `jobs-servico`, `parametros-empresa` | Mantido |
| C32 | Agente Local do Service | SE e ERP, leitura | Não se aplica | Erro ao chamador | `agente-arquivo-softexpert` | F15 |
| C33 | Master Crypto, processo Python | Local | Não analisado | Não analisado | **Nenhum** | Fora da migração |

**Acréscimos desta revisão**

| ID | Caminho | Evidência | Situação |
|---|---|---|---|
| C34 | Marcar como integrado ou reverter no Recruit. Não envia nada, mas muda a permissão de reenviar | `SECurriculo/routes.js:638, 652`; `/resetar` em vaga e função | Entra na caracterização de C14 a C18 |
| C35 | Código de acesso do IA Service pelo WhatsApp do Command | `SVC/routes/login-externo-routes.js:67` | Mantido; afeta o Command |
| C36 | Código de acesso do Talk por e-mail | `TALK/acesso/envio-codigo.js:73` | Mantido |
| C37 | Transcrição de áudio compartilhada | `packages/transcricao/index.js` | Mantido; mostra que pacote comum já funciona aqui |
| C38 | IA, vetores e pesquisa web do Service, inclusive TDN | `SVC/services/ai-provider-client.js`, `safe-web-fetch-service.js` | Mantido |
| C39 | Perguntas agendadas, avisos e alertas do Command | `apps/IA Command/modules/scheduler/`, `whatsapp/operational-alerts.js` | Mantido; três empresas |
| C40 | Administração do Agente Local pelo Command | `apps/IA Command/cloud_extension/agente-local-routes.js` | Mantido; sem uso confirmado por empresa |

**Contagem.** São 40 caminhos com referência no código. O total real é desconhecido. Faltam consumidores do Talk fora do repositório, clientes móveis, scripts externos e o cadastro feito dentro do SoftExpert.

### 3.2. Cobertura por empresa

| Escopo | Denominador | Situação |
|---|---|---|
| IA Command | 3 empresas, informado | Modelo de dados, canal e uso compartilhado de cada uma: pendentes |
| Recruit com SoftExpert | Desconhecido | Fluxos, modelos e endereços por empresa: pendentes |
| Jaade, por empresa e fonte | Desconhecido | Modo, canais e agenda: pendentes |
| Talk, aplicações e tokens | Desconhecido | Pendente |

Para preencher sem expor dados, é preciso uma exportação aprovada só com contagens e tipos: número de fluxos, operações usadas, esquema `http` ou `https` e quantidade de etapas. Sem endereço, nome ou token.

### 3.3. Fluxo atual

```mermaid
flowchart LR
  CLI[Cliente no WhatsApp] --> TK[IA Talk]
  TK -- webhook --> JD[Jaade no IA Service]
  JD -- resposta --> TK
  JB[IAHub-Jobs] --> JD
  JD --> SC[Cliente SOAP com lista fechada] --> SE[(SoftExpert)]
  RC[IA Recruit] --> MX[Motor XML livre] --> SE
  RC --> AN[Envio antigo] --> SE
  JD -. confere .-> AG[Agente Local] -.-> SE
  SE -- lote --> TK
```

### 3.4. Fluxo proposto para a Etapa 1

```mermaid
flowchart LR
  JD[Jaade no IA Service] --> P1[Regras da Jaade: processos e movimentos]
  RC[IA Recruit] --> P2[Regras do Recruit: modelos e destinos cadastrados]
  P1 --> TR[Pacote comum: envio, certificado, codificação e leitura da resposta]
  P2 --> TR
  TR --> SE[(SoftExpert)]
  UI[Tela no IA Talk, futura] -. consulta, sem disparar .-> LG[Registro de execuções]
  P1 --> LG
  P2 --> LG
```

**Ajuste importante na Etapa 1.** O cliente do Service não pode ser só movido para `packages/`. Ele tem lista fechada de operações, processos, movimentos e nomes de anexo da Jaade. O Recruit usa modelos livres e a operação `newChildEntityRecordList`, que não está nessa lista. O pacote comum deve conter **apenas o transporte e a leitura da resposta**. A lista permitida continua em cada produto. Afrouxar a lista da Jaade para atender ao Recruit reduziria a segurança atual.

### 3.5. Quem grava, confirma, repete e reconcilia

| Efeito | Grava | Confirma | Pode repetir | Reconcilia |
|---|---|---|---|---|
| Abertura ITSM-02 | Jaade, reserva antes do envio | Agente Local, critério único | Sim, após consulta vazia (D2) | Job e ação manual |
| Anexo do WhatsApp | Solicitação | Contagem na origem | Só o anexo (D3) | Job de 15 min |
| Auxiliar do PA | Execução | Título e atividade na origem | Até 3 vezes | Ciclo do PA |
| ATV-JAADE | Execução, reserva antes do envio | Atividade na origem | **Não** | Pessoa |
| Retorno do consultor | Tentativa | Resposta e chave | **Não** se incerto | Pessoa |
| Vaga, função, currículo e grade | Log depois do envio | **Ninguém** | Sim, refaz tudo | **Ninguém** |
| Mensagem do Talk | Talk | Estados do WhatsApp | Talk, com chave | Talk |

### 3.6. Ciclos

O ciclo possível é SoftExpert → Talk → cliente → Talk → Jaade → SoftExpert. O que já o contém: mensagem própria vai por outro caminho (`_saidaPropria`), o webhook só leva mensagem de conversa autorizada na automação e os eventos têm ID único.

Proposta para a Central: cada pedido leva `correlacao_id` e a origem inicial. Um aviso gerado por um workflow não pode criar outro no mesmo processo. **A resposta escrita pelo cliente começa uma correlação nova**, e por isso nunca é descartada por essa regra. Um limite de saltos gera alerta, sem apagar a mensagem.

### 3.7. Matriz de provas

Todos os testes estão **propostos ou existentes, nenhum executado** nesta revisão. Comando, código de saída e artefato ficam vazios até o modo B. "Existe" quer dizer que há arquivo relacionado, sem garantia de que cubra o cenário.

| ID | Caminho e achado | Estado inicial e falha | Hoje, pela leitura | Desejado | Contagem no simulador | Situação |
|---|---|---|---|---|---|---|
| T01 | C01, C04 | Duas confirmações juntas | Reserva única | Igual | 1 WF | Existe em parte |
| T02 | C02 | Queda após criar | Retoma pela referência | Igual | 1 WF | Existe em parte |
| T03a | C03, F1, D2 | WF visível só na terceira consulta | Duas criações, primeira referência perdida | Mesmo efeito, com órfão detectado | 2 WF, 1 alerta | Proposto |
| T03b | Futura Central | Igual | Não existe | Retém até haver prova | 1 WF | Proposto |
| T04 | C05, D3 | Anexo recusado e depois tardio | Chamado segue; retoma o anexo | Igual | 1 WF, 1 anexo | Existe em parte |
| T05 | C06 a C08 | Dois coletores, limite mais um | Um dono por concessão | Igual, sem sobra | 1 WF por incidente | Existe em parte |
| T06 | C09 | Mesmo problema aberto | Anexa ao chamado | Igual; problema parecido abre outro | 0 WF, 1 anexo | Existe em parte |
| T07 | C10 a C12 | Auxiliar pronto; resposta da ATV perdida; consultor assume | Não repete a ATV | Igual | 1 auxiliar, 1 movimento, 1 aviso | Existe em parte |
| T08 | PA, criação de usuário | 4 de 5 dados; depois "todas" as filiais; depois serviço direto | A confirmar no teste | Pede só o que falta; com os 5, vai ao N1 | 0 ou 1 aviso | Existe em parte |
| T09 | C11 | Título ainda invisível no ciclo seguinte | Pode abrir outro auxiliar | Decidir política | Até 3 auxiliares hoje | Proposto |
| T10 | C17, F4 | Cria e falha ao salvar | Número perdido; repetição cria outro | Número recuperado | Hoje 2 WF, desejado 1 | Proposto |
| T11 | C16, F7 | 3 candidatos, enviado duas vezes | 6 linhas | 3 linhas | 3 | Proposto |
| T12 | C15, F7 | 5 etapas, falha na quarta, modelo alterado | Refaz as 5 | Retoma na quarta, versão antiga | 5 efeitos | Proposto |
| T13 | F3, F5, F1d, N6, N7 | 500, HTML, Fault com prefixo, sem `Status`, `ns1:`, `$&`, acento partido | Vários contam como sucesso | Classificação por operação | Conforme o caso | Proposto |
| T14 | F10, F11 | Manual e evento nas duas ordens; pausa; serviço parado; reinício; duas instâncias | Origem absorvida; site não atende manual | Intenção mantida, sem execução dupla | 1 por item | Existe em parte |
| T15 | C22, F14 | 20 entregas lentas, relógio com 120 s de diferença, resposta perdida | Pode exceder 300 s | Assinatura do envio; mesmo ID e corpo | 1 processamento | Existe em parte |
| T16 | C25, C39 | Três empresas; canal próprio e compartilhado; `@lid`, `@c.us`, nono dígito; banco ocupado; celular; grupos | A confirmar no teste | Um só responde | 1 resposta | Existe em parte |
| T17 | F13, N5 | Mesma aplicação, outra aplicação, outra empresa, token de modelo e mensagem sem aplicação | Outra aplicação lê estado e mídia | Igual a inexistente quando não autorizado | Não se aplica | Proposto |
| T18 | F9, N9 | Cópia anterior a um WF e a um aviso | Não ensaiado | Saídas bloqueadas e reconciliação | **0 envios** | Proposto |
| T19 | C19, C20, F6 | Destino fora da lista | Envia | Recusa | 0 | Proposto |
| T20 | F16 | Empresa sem acesso | Usa a empresa da sessão | Recusa | 0 nas duas empresas | Proposto |
| T21 | C14 | Currículo com e sem PDF | A registrar | Idêntico ao de hoje | 1 registro | Proposto |
| T22 | C18 | Enviar, reenviar e reverter | Reenvio repete o efeito | Registrar e decidir | A registrar | Proposto |
| T23 | Convivência | Legado e novo com o mesmo pedido | Não existe | Um só escritor | 1 | Proposto |
| T24 | F12 | Rota nova sem documentação | Passa despercebida | Teste falha | Não se aplica | Proposto |
| T25 | N2 | Os 11 ramos da seção 2.2, IDs ausentes, horários iguais, lacuna e reinício | Tabela da seção 2.2 | Só os ramos sem registro mudam | 1 conversa por mensagem | Existe em parte |
| T26 | Observador | Observador lança erro ou lota | Não existe | Negócio igual, sem nova tentativa | Igual ao sem observador | Proposto |
| T27 | N4, F8 | Arquivo cortado, bloqueado, disco cheio e duas alterações | **Perda total na gravação seguinte** | Erro claro, arquivo preservado | 0 envios | Proposto |
| T28 | Ciclos | Aviso do SE seguido de resposta do cliente | A confirmar | Ciclo contido, resposta mantida | 1 WF | Proposto |
| T29 | Carga | Integração pesada com atendimento ativo | Sem linha de base | Limite a aprovar | Não se aplica | Proposto |
| T30 | Duas solicitações legítimas parecidas | Mesmo cliente, assuntos próximos | A confirmar | As duas atendidas | 2 WF | Proposto |

Contagens separadas em todos: solicitações, tentativas, workflows oficiais, auxiliares, movimentos, linhas, anexos e avisos.

**T29.** Não há linha de base. Proponho medir por 7 dias, com autorização, p95 e p99 da resposta do atendimento, espera de gravação no SQLite e idade da fila. Os limites são definidos depois da medição.

---

## 4. Recuperação e observação

### 4.1. O que o atualizador protege hoje

| Dado | Copiado antes de extrair? | Consequência |
|---|---|---|
| IA Talk: banco, chave, mídias e sessões | Sim, no ar; sessões completadas após a parada | Defasagem entre a cópia e a parada (N9) |
| IA Licita e IA Service: bancos | Sim, parados | Adequado |
| `apps/IAHUB/data/jobs.db` | **Não** | Perde concessões, histórico e pedidos |
| `apps/IA Command/data/ia-command.db` | **Não**, só confere se existe | Afeta três empresas |
| JSON do Recruit, por empresa | **Não** | Sem volta em caso de N4 |
| JSON do IAHub: usuários, permissões, segurança e configurações | **Não** | Sem volta em caso de N4 |
| `data/retorno-softexpert.json`, `.env`, uploads e sessões do Command | **Não** | Reconfiguração manual |

**Cópias que existem, mas não substituem:** a tela de migração do IAHub copia o banco do IA Command, permissões e o JSON da empresa de destino antes de migrar (`apps/IAHUB/backend/configuracoes/routes.js:535-580`). Só acontece quando alguém migra. O `4-restaurar.ps1` troca apenas os fontes. Pode haver rotina de cópia do servidor fora do repositório: **pendente de confirmação**.

### 4.2. Extensão proposta do `3-atualizar.ps1`

1. Listar o que é esperado por servidor, separando componente não instalado de dado obrigatório ausente. Só o segundo interrompe.
2. Conferir espaço e permissão antes de parar qualquer serviço.
3. Parar todos os escritores e confirmar que terminaram. Copiar com eles parados. Se a cópia do Talk continuar sendo feita no ar, complementar após a parada.
4. SQLite: copiar o banco com `-wal` e `-shm`, abrir a **cópia** e rodar `integrity_check`. JSON: interpretar cada arquivo e registrar tamanho e hash.
5. Gravar manifesto com versão, instante, arquivos, tamanhos, hashes e resultado, **sem conteúdo nem segredo**.
6. Guardar chaves e sessões no mesmo local protegido do Talk. A regra de retenção e acesso depende da decisão 6.
7. Em qualquer falha antes da extração: não extrair, religar a versão atual e avisar.

A cópia do `ia-command.db` aumenta a janela de parada. O tamanho do arquivo não foi verificado. Medir antes de decidir.

### 4.3. Ensaio de restauração, especificação

- **Isolamento:** pasta descartável, credenciais fictícias, destinos simulados e saída de rede negada antes do primeiro processo.
- **Roteiro:** criar cópia A; criar um WF e entregar um aviso no simulador; restaurar A; subir com saídas bloqueadas; reconciliar; reter o incerto; liberar item a item.
- **Aceite:** zero reenvios, contagem do simulador igual antes e depois, tempo e perda registrados.
- **Variações:** cópia corrompida, chave ausente, cópias de instantes diferentes, credencial revogada, exclusão anterior e fila antiga.

**Evidências fora da cópia que evitam repetição**

| Efeito | Onde provar | Limite |
|---|---|---|
| Abertura | Referência no texto do chamado, via Agente Local | A referência antiga se perde hoje (F1) |
| Auxiliar | Título com o número do chamado | Atraso de visibilidade não medido |
| ATV-JAADE | Atividade executada na origem | Nenhum conhecido |
| Mensagens | Banco do Talk, se for posterior | Se ele também voltar, não há prova local |
| Vaga e função | **Nenhuma marca própria** | Exige conferência manual até haver identificador |

### 4.4. Observação, especificação

Para F4, F5, F6 e F16, contar sem mudar decisão alguma.

- **Campos:** empresa, operação, versão, tipo de anomalia, período, quantidade e total de execuções. A repetição da mesma execução conta uma vez.
- **Proibido:** corpo, endereço, token, nome ou outro dado pessoal. Destino desconhecido vira apenas `http`, `https` ou `fora_da_lista`.
- **Falha segura:** o contador nunca lança erro para o fluxo e nunca dispara nova tentativa.
- **Armazenamento:** arquivo próprio, fora do JSON da empresa. Usar o JSON aumentaria a exposição a N4.
- **Proposta de prazo:** 90 dias, acesso só do administrador e desligamento por chave. A decidir.
- **Exceção:** indício de envio à empresa errada vai direto ao responsável por segurança.

Observar mede o risco. Não o resolve.

### 4.5. Modelo do relatório 0C

| Empresa | Período | Fluxo | Execuções | Anomalia | Quantidade | Contingência exercida | Pendências e dono |
|---|---|---|---|---|---|---|---|
| Pendente | Pendente | Pendente | Pendente | Pendente | Pendente | Pendente | Pendente |

**Situação: pendente.** Depende de autorização separada.

---

## 5. Plano de mudanças pequenas

As faixas são do meu tempo de execução, incluindo escrever e rodar os testes locais. São estimativas aproximadas. Não incluem aprovação, homologação nem período de observação.

| Ordem | Mudança | Arquivos | Modo | Impacto | Faixa | Parar se | Reversão | Aprovação |
|---|---|---|---|---|---|---|---|---|
| 1 | Bancada isolada com saídas bloqueadas e simulador do SoftExpert | Novos, em `tests/` | B | Nenhum | 15 a 40 min | Qualquer saída real | Remover arquivos | Modo B |
| 2 | Ensaio de cópia e restauração em pasta descartável | Novos | B | Nenhum | 20 a 60 min | Caminho real aberto | Remover arquivos | Modo B |
| 3 | Caracterizar o Recruit: T10 a T13, T19 a T22 e T27 | Novos | B | Nenhum | 30 a 90 min | Dado real necessário | Remover arquivos | Modo B |
| 4 | Paridade do OpenAPI (T24) e ramos do cursor (T25) | Testes do Talk | B | Nenhum | 10 a 25 min | Rota privada exposta | Remover testes | Modo B |
| 5 | **N4:** leitura que falha com erro e gravação atômica | 7 arquivos `database.js` do Recruit; `crud`, `seguranca` e `configuracoes` (2 arquivos) do IAHub | C | Arquivo ilegível passa a dar erro na tela, em vez de parecer vazio | 20 a 60 min | Arquivo ausente deixar de ser tratado como empresa nova | Reverter o commit | Persistência |
| 6 | **F9:** cópias que faltam e manifesto | `deploy/3-atualizar.ps1`, `INSTRUCOES.md` | C | Parada mais longa | 20 a 60 min | Parada acima do aceito | Script anterior | Operação |
| 7 | F10 e F11: promover pedido, expirar no site | `modules/jobs/repositorio.js`, `jaade-abertura-imediata.js` | C | Todos os jobs | 15 a 40 min | Execução dupla em T14 | Reverter o commit | Plataforma |
| 8 | F14: assinar no momento do envio | `webhooks/despachante.js` | C | Só o cabeçalho de horário | 5 a 15 min | Corpo ou ID mudar | Reverter o commit | Segurança |
| 9 | F13 e N5: política por aplicação | `rotas/v1.js` e possível ajuste no IA Service | C | Pode afetar anexo e histórico | 20 a 50 min | Anexo da Jaade falhar | Chave | Segurança |
| 10 | F1: histórico de tentativas e varredura, D2 mantida | Nova tabela, `softexpert-abertura-service.js` e job | C | Mais consultas ao Agente Local | 30 a 75 min | Carga acima do aceito | Desligar a varredura | Persistência |
| 11 | F4 a F7, F16, N6 e N7, uma por vez, com chave por empresa | `SEApiConfigurator`, `SEVaga`, `SEFuncao`, `SECurriculo` | C | Fluxos em uso | 40 a 120 min | Fluxo hoje aceito passar a falhar | Chave por empresa | Segurança e regra |
| 12 | Etapa 1: pacote comum de transporte | `packages/`, Service e Recruit | C | Todos os envios ao SE | 40 a 120 min | Diferença no XML ou na resposta | Chave para o cliente atual | Nova fase |

**Podem seguir sem depender das demais:** 1, 4, 5, 6, 7 e 8. **Dependem de outras:** 2 e 3 dependem de 1; 9 depende do levantamento de tokens; 10 depende da decisão 3; 11 depende de 3; 12 depende de 3, 5, 10 e 11.

**Por que 5 vem antes de 6.** As duas são urgentes. O item 5 reduz a chance de perda e o 6 permite recuperar. Se só uma puder entrar, escolha a 6: ela protege também contra causas desconhecidas.

**Impacto nas três empresas do IA Command**

| Item | Impacto | Teste exigido |
|---|---|---|
| 5 | Direto: usuários e permissões são comuns | Entrada, permissões e isolamento nas três |
| 6 | Direto: novo arquivo copiado durante a parada | Medir a parada; conferir a cópia |
| 8 e 9 | Indireto: canal compartilhado | T16 |
| 7, 10, 11 e 12 | Nenhum caminho direto localizado | Regressão da suíte do Command |

**F1, limites da varredura.** A janela sugerida é de 7 dias. O job é o mesmo que já consulta a origem, em lotes. A latência esperada é de um ciclo do job. O alerta vai para um responsável por empresa, e a resolução é manual. Nada é cancelado, fundido, reaberto ou avisado ao cliente. Referências já sobrescritas não podem ser recuperadas pelo banco. Talvez apareçam procurando na origem o prefixo `IAS-` sem par local, o que exige consulta aprovada.

---

## 6. Decisões pendentes

### 6.1. Primeiro candidato a piloto

| Candidato | O que valida | O que não valida | Reversão | Se falhar |
|---|---|---|---|---|
| Monitor só de leitura | Catálogo, permissões e volume | Qualquer escrita | Total | Nada para |
| Avisos do Radar | Entrega e correlação | SOAP e criação de WF. Já passam pelo Talk | Parcial: aviso não volta | Cliente ou consultor recebe repetido |
| C18, função | Escrita SOAP, chave por empresa e identidade | Uso posterior do número | Manual no SE | Cadastro duplicado, sem parar outro fluxo localizado |
| C17, vaga | O mesmo, mais o vínculo do número | Volume | Manual no SE | **Para a grade C16** |

**Recomendação:** monitor primeiro e C18 como primeira gravação. As rotas de vaga e função são quase idênticas: a comparação dos dois arquivos só mostra nomes e campos. C18 exercita o mesmo código sem alimentar a grade. C17 vem depois de F3 resolvido.

Isso substitui minha recomendação anterior de C17. O que mudaria a conclusão: descobrir que o número da função é usado dentro do SoftExpert ou que nenhuma empresa tem volume para um período representativo. ITSM-02 e PA ficam fora.

### 6.2. Registro das decisões

Responsável, data, escopo e aceite ficam em branco até manifestação real.

| # | Decisão | Opções | Recomendação | Risco de adiar | O que mudaria a conclusão | Responsável | Data | Escopo | Aceite |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Autorizar o modo B | Sim, parcial ou não | Sim, itens 1 a 4 | Nada é provado | Isolamento não comprovado | | | | |
| 2 | D2 vale na Central? | Igual ao legado; reter com prazo e dono; prova no destino | Reter com prazo e dono só na Central | Abertura não migra | O SE oferecer chave única na criação | | | | |
| 3 | Registrar tentativas e procurar órfãos no legado | Sim ou não | Sim, sem mudar D2 | Duplicados continuam invisíveis | Medição mostrar visibilidade imediata | | | | |
| 4 | Corrigir N4 agora | Junto com F9, depois ou não | Junto com F9 | Perda total de uma empresa | Já haver proteção no servidor | | | | |
| 5 | F16: recusar ou contar antes | Recusar já; contar e recusar | Contar por período curto; recusar logo se houver um caso real | Envio pela empresa errada | Contagem diferente de zero | | | | |
| 6 | Guarda das cópias com chaves e dados pessoais | Prazo, local e acesso | Mesmo local protegido do Talk, com prazo definido | Cópias sem dono | Exigência jurídica | | | | |
| 7 | Pendências do canal compartilhado após 30 min | Manter; apagar com prazo; fila humana | Prazo curto e responsável | Conteúdo do Command guardado sem limite | Regra já existente fora do código | | | | |
| 8 | Leitura de mensagens e mídias por aplicação | Só a dona; dona e autorizadas; como hoje | Dona e autorizadas na conversa | Acesso cruzado | Tokens serem da mesma aplicação | | | | |
| 9 | Quem confirma os consumidores por empresa | Um por sistema e empresa | Nomear agora | Nenhum caminho migra | | | | | |

### 6.3. Marcos

| Marco | Situação |
|---|---|
| 0A, diagnóstico | **Parcial.** Faltam configurações por empresa, N3 e consumidores externos |
| 0B, validação isolada | Não iniciado |
| 0C, evidência operacional | Pendente de autorização |
| Etapa 1, biblioteca | Bloqueada |
| Piloto real | Bloqueado |

### 6.4. Serviço próprio

Não há evidência que o justifique hoje. Para reabrir o assunto são necessários: limite medido da biblioteca, consumidor externo confirmado, capacidade e equipe para operar. A execução pesada não deve ir para o processo do Talk, que atende conversas sobre SQLite síncrono.

---

## 7. Próxima ação segura e bloqueios

**Próxima ação:** o dono do produto decide sobre o modo B para os itens 1 a 4. Em paralelo, sem autorização adicional: enviar a definição de N3 e informar se há cópia de segurança do servidor fora do repositório.

**Continua bloqueado**

- Qualquer gravação real e a observação em produção.
- Mudanças em código, bancos, configurações e agendas.
- Extração da biblioteca, serviço novo ou banco novo.
- Migração de aberturas ITSM-02 (C01 a C09), até as decisões 2 e 3.
- Migração do PA e do retorno (C10 a C13).
- C16 e C17, até a resposta real de F3.
- C14, C15, C18, C19, C20 e C34, até a caracterização.
- C27, C33 e C40, até o mapeamento.
- Alterações no canal e nos dados do IA Command sem avaliação das três empresas.
- Desligar qualquer implementação antiga.

Este parecer não autoriza avanço de fase.
