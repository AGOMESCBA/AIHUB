# V5 | Central de Comunicações e Integrações do IAHub

## Análise consolidada e pedido de correção

Atue como responsável técnico pela correção e pela qualidade. Responda em pt-BR. Este documento reúne a análise de 26/12/2026 e o que deve ser corrigido em todos os sistemas do IAHub. Ele substitui a V4 e é suficiente sozinho. O detalhamento está em `docs/PARECER-CENTRAL-INTEGRACOES-FASE-0-MODO-A.md`; **se houver diferença, vale esta V5**.

**Quando executar.** As correções fazem parte do desenvolvimento do projeto. Só comece quando o dono do produto pedir o início. Receber ou ler este arquivo não é esse pedido.

**Quem faz.** Codex e Claude desenvolvem partes separadas, e o Codex é o auditor geral. A divisão está na seção 9. Cada um executa só a sua parte.

**Base examinada.** Branch `feature/ia-talk`, commit `c97b1316`. As conclusões vêm de leitura do código, sem testes executados e sem acesso à produção. Se o código mudou, refaça a conferência de cada item antes de alterar.

---

## 1. O que está autorizado

**Com o pedido de início, está autorizado:**

- Alterar código, testes e documentação dos itens da seção 4, em qualquer sistema, inclusive persistência e segurança.
- Criar migrações que só acrescentem estrutura e executá-las em bancos de teste descartáveis.
- Criar testes e simuladores com dados fictícios.

**Continua exigindo pedido explícito e separado:**

- Commit, push, pacote, publicação ou execução do atualizador.
- Acesso à produção, a dados reais ou a destinos externos.
- Migração em banco real, inclusive o local em uso.
- Ligar em produção uma chave de comportamento novo.
- Mudar D2, D3 ou qualquer regra de negócio.
- Alterar specs do IA-OWNER. Nenhum item desta V5 precisa disso.
- Construir a Central, extrair a biblioteca ou iniciar o piloto.

**Regras do trabalho**

- Leia `AGENTS.md` e, antes de tocar no IA Command, `docs/codex/ia-command.md`.
- Não altere mudanças de terceiros. Nunca use `git stash`, `checkout` ou `restore`.
- Não abra `data/`, `tmp/`, `_prod_compare/` ou `.env`. Não exponha segredos, endereços privados ou dados pessoais.
- Mantenha `IA_SERVICE_BLOQUEAR_TDN=1` e `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1`.
- Antes de carregar um módulo em teste, comprove que os caminhos abertos são temporários e que a saída de rede está bloqueada.
- Uma tentativa de saída externa interrompe o teste.

## 2. Premissas e decisões que não mudam

- **Tudo está em produção e em uso.** Nada é removido por parecer antigo ou sem tráfego.
- O IA Command atende quatro empresas (J2A, CAIEIRA, PLANTIVO e C3I). Toda mudança que o alcance exige avaliação e teste para as quatro.
- **D2:** se a resposta do SoftExpert se perder e a consulta não achar o chamado, a nova abertura é liberada na hora. O risco de duplicar foi aceito.
- **D3:** falha no anexo do WhatsApp não segura a abertura.
- Os jobs pegam todos os elegíveis, sem espera nova entre tentativas.
- No Primeiro Atendimento, o auxiliar vem antes da ATV-JAADE. Sequências: `IA-INFORMACAO` 2, `IA-RESPONDIDO` 3 e serviço direto ao N1 sempre 3. A ATV-JAADE nunca é repetida.
- Agendas atuais não são alteradas.

## 3. Tipos de correção

| Tipo | Quando usar | Como entregar |
|---|---|---|
| **Direta** | Não muda o resultado de uma operação que hoje funciona | Vale assim que publicada |
| **Com chave** | Pode recusar ou alterar algo hoje aceito | Três estados: `desligado`, `observar` e `ligado`, por empresa. Nasce em `desligado` |
| **Registro** | Só acrescenta informação | Vale assim que publicada, sem dado sensível |

As chaves ficam em uma tela já existente do sistema dono, com aviso do efeito. Reaproveite o cadastro de Parâmetros por Empresa quando servir. Não crie chave por variável de ambiente. Em `observar`, conte por empresa, operação e tipo, sem corpo, endereço, token ou nome. Falha no contador nunca afeta a operação.

---

## 4. Problemas encontrados e correção pedida

Abreviações: `SVC` = `apps/IA Service/backend`, `TALK` = `apps/IA Talk/backend`, `REC` = `apps/IA Recruit/backend`, `HUB` = `apps/IAHUB/backend`, `CMD` = `apps/IA Command`.

### Lote 1. Proteção dos dados

#### N4. Arquivo ilegível é tratado como vazio | Crítica | IAHub e IA Recruit | Direta

**Análise.** A leitura devolve lista ou objeto vazio diante de qualquer erro. A gravação seguinte substitui o arquivo inteiro. A gravação também não é atômica: uma queda no meio deixa o arquivo cortado. Isso alcança usuários, empresas, permissões, segurança, configurações, currículos, vagas e fluxos. São 15 pontos de gravação em 14 arquivos:

- `HUB`: `crud/index.js:18`, `permissoes/database.js:12`, `seguranca/database.js:45`, `configuracoes/database.js:51`, `configuracoes/routes.js:428` e `442`, `empresas/routes.js:35`.
- `REC`: `analisador-curriculos/database.js:23`, `whatsapp-curriculo/database.js:24`, `processo-seletivo/database.js:18`, `ia/usage-db.js:51` e `database.js` de `SEApiConfigurator`, `SECurriculo`, `SEFuncao` e `SEVaga`.

Três agravantes: `inicializarConfig` pode regravar a configuração global **ao subir o serviço**, se o arquivo estiver ilegível e houver chave no ambiente; `seguranca` volta aos valores padrão sem avisar; o serviço de Jobs lê o cadastro em outro processo e pode encontrar o arquivo no meio da gravação.

**Corrigir**

1. Criar um módulo único de leitura e gravação JSON e usá-lo nos 15 pontos.
2. Arquivo **ausente** continua significando cadastro novo. Arquivo **existente e ilegível** gera erro e impede qualquer gravação.
3. Gravar em arquivo temporário na mesma pasta, confirmar em disco e renomear. No Windows, repetir por pouco tempo se o destino estiver bloqueado. Se não conseguir, manter o original e informar o erro.
4. Antes de substituir, manter uma cópia da última versão válida. Nunca restaurar sozinho.
5. Leitura com bloqueio passageiro pode ser repetida por pouco tempo. Depois disso, erro claro em pt-BR.
6. Na subida, configuração ilegível não pode ser regravada. Defina e teste como o sistema informa o problema sem travar as quatro empresas do IA Command desnecessariamente.
7. O arquivo de sessões fica fora: é descartável. Confirme antes.

**Provar:** arquivo cortado, vazio, bloqueado, sem permissão, disco cheio, queda entre gravar e renomear, dois processos lendo e gravando. Em todos, o original permanece íntegro.

#### F9 e N9. Cópia incompleta antes de atualizar | Crítica | Operação | Direta

**Análise.** `deploy/3-atualizar.ps1` copia Talk, Licita e Service. Não copia `apps/IAHUB/data/jobs.db`, `ia-command.db`, os JSON do IAHub e do Recruit, `data/retorno-softexpert.json`, o `.env` nem as sessões do IA Command. A cópia do Talk é feita antes da parada, e o que chega nesse intervalo não volta em uma restauração.

**Informado pelo dono do produto:** há cópia a cada pacote aplicado e também de toda a VM do servidor. A cópia da VM cobre a perda do servidor, mas não substitui esta correção. Restaurar a VM inteira volta todos os sistemas ao mesmo ponto e perde o que as empresas fizeram depois. A cópia por sistema permite voltar só o que falhou, no instante exato da atualização.

**Corrigir**

1. Incluir tudo o que falta no mesmo pacote de cópias do atualizador, sem script separado por sistema.
2. Copiar com todos os escritores parados. Complementar o banco do Talk após a parada.
3. Abrir a **cópia** de cada SQLite e verificar a integridade. Interpretar cada JSON.
4. Gerar manifesto com versão, instante, arquivos, tamanhos, hashes e resultado, sem segredos.
5. Diferenciar sistema não instalado de dado obrigatório ausente.
6. Conferir espaço antes de parar serviços. Em falha antes da extração, não extrair e informar como religar.
7. Proteger as cópias, que terão chaves e dados pessoais, como já é feito com as do Talk.
8. Medir o tempo acrescentado à parada em ambiente de teste e informar.

#### N11. Restauração troca fontes com serviços no ar | Alta | Operação | Direta

**Análise.** `deploy/4-restaurar.ps1` para só IAHub e IAHub-Jobs. Talk, Licita e serviços do WhatsApp do IA Command não aparecem no script. Eles continuam rodando enquanto os fontes são trocados. O script também não avisa que o banco pode ter estrutura mais nova que os fontes restaurados.

**Corrigir**

1. Parar, conferir e religar os mesmos serviços do atualizador, preservando os que já estavam parados.
2. Avisar quando a estrutura do banco for mais nova. Não reverter banco automaticamente.
3. Conferir saúde e versão no fim.
4. Documentar em `deploy/INSTRUCOES.md` a restauração de dados, manual e com saídas bloqueadas. Incluir o caso da VM inteira: ela volta com serviços automáticos e bancos antigos, e pode repetir chamados, avisos e e-mails. Antes de liberar a rede, manter os serviços parados e conferir o que já foi enviado.

### Lote 2. Isolamento e segurança

#### F16 e N1. Empresa sem acesso vira a empresa da sessão | Alta | IA Recruit e IAHub

**Análise.** Ao pedir uma empresa sem permissão, o sistema usa a da sessão sem avisar. Um identificador numérico igual pode apontar para outro registro. Ocorre em **sete** arquivos, não em quatro como dizia o parecer:

- `REC/integracoes/` `SEApiConfigurator`, `SEVaga`, `SEFuncao` e `SECurriculo`, arquivo `routes.js`
- `REC/analisador-curriculos/routes.js:422-430`
- `REC/ia/routes.js:4-11`
- `HUB/configuracoes/routes.js:657-664`

O próprio Recruit já faz certo em `processo-seletivo/routes.js:16` e `whatsapp-curriculo/routes.js:17`, com resposta 403. IA Command e IA Service também recusam.

**Corrigir**

1. Usar uma função comum que responde 403, no padrão já existente.
2. **Direta** para gravação, envio e exclusão. Garanta que o tratamento pare depois do 403.
3. **Com chave** para leitura, com `observar` primeiro.
4. Conferir cada tela que envia `empresa_id`. A tela deve mostrar mensagem clara e não ficar em branco.
5. Avaliar `HUB/permissoes/routes.js:19-26`, que ignora a empresa sem acesso ao devolver rotinas.

#### F13 e N5. Uma aplicação lê dados de outra | Alta | IA Talk | Com chave

**Análise.** `TALK/rotas/v1.js:224-231` mostra estado e destino mascarado de mensagem de outra aplicação da mesma empresa. `v1.js:233-245` entrega o **arquivo completo** de qualquer mídia da empresa. É preciso conhecer o identificador.

**Corrigir**

1. Mensagem: só a aplicação que a enviou ou a que tem vínculo com a conversa.
2. Mídia: só aplicação com vínculo atual, último vínculo ou referência da conversa, igual a `conversaDaAplicacao`.
3. Sem autorização, responder igual a recurso inexistente.
4. **Compatibilidade obrigatória:** o IA Service baixa anexos com os tokens `envio` e `jaade`, e consulta mensagens antigas com o token atual. Teste os dois tokens na mesma aplicação e em aplicações diferentes. O anexo da Jaade não pode falhar.

#### F6, F15 e N10. Certificado não validado | Alta | IA Recruit, IA Service e IA Command | Com chave

**Análise.** O Recruit envia ao SoftExpert sem validar o certificado, aceita `http` e qualquer endereço (`SEApiConfigurator/engine.js:159-173`). O e-mail dele também não valida (`processo-seletivo/email-imap.js` e `routes.js`). O IA Service não valida o Agente Local (`agente-local-provider.js:23, 47`).

**Não estava no parecer:** o IA Command tem o mesmo problema em 13 arquivos. A maior parte são chamadas a provedores de IA que levam chave de acesso e conteúdo das conversas:

- Provedores: `modules/ai/providers/` (`openai`, `claude`, `gemini`, `groq`, `deepseek`), `ai/conversation-service.js`, `erp/core/ai-provider-client.js`, `admin-routes.js` e `ai-config-routes.js`.
- Agente e bancos: `ApiProxyProvider.js`, `connections-routes.js`, `cloud_extension/agente-local-routes.js` e `PostgreSqlProvider.js`.

O IA Service já chama os mesmos provedores com validação ligada.

**Corrigir**

1. Provedores públicos de IA: validar usando também os certificados do Windows. Os serviços do IAHub, Jobs, Talk e Licita já são instalados com `--use-system-ca`. **Não encontrei essa opção nos serviços de WhatsApp do IA Command.** Confira antes, porque o servidor tem inspeção de rede da Trend Micro.
2. Agente Local, SoftExpert e e-mail: permitir cadastrar a autoridade por conexão. Só exigir depois que ela estiver cadastrada e testada.
3. Destinos do configurador: lista por empresa. Os já cadastrados entram como permitidos. Bloquear endereços internos não cadastrados.
4. `http` já cadastrado continua até ser migrado, com aviso na tela.
5. Preservar a opção de certificado do SQL Server que já existe por conexão.
6. IA Command: chave por provedor e teste de regressão para as quatro empresas.

#### F8. Dados pessoais no histórico de integração | Alta | IA Recruit | Registro

**Análise.** `se_api_logs` guarda XML enviado e resposta, possivelmente com currículo em base64, até 1.000 registros por empresa. A tela mostra os passos com esse conteúdo.

**Corrigir**

1. Em registro novo, omitir arquivo e mascarar dados pessoais e credenciais. Manter operação, situação, código, duração, tamanho e hash.
2. Conferir o que as telas de histórico usam e manter a utilidade delas.
3. **Não** alterar registros antigos. Preparar uma limpeza opcional, que depende de aprovação.
4. Retirar o histórico do arquivo da empresa só se for possível sem migração arriscada. Caso contrário, registrar como próxima etapa.

### Lote 3. Envio ao SoftExpert pelo IA Recruit

Antes de alterar, escreva os testes que registram o comportamento atual de currículo antigo, currículo por fluxo, grade, vaga, função, execução direta, teste de conexão, reversão e marcação manual. Hoje não há teste automático do IA Recruit.

| ID | Análise | Corrigir | Tipo |
|---|---|---|---|
| F3 | `engine.js:103`. O sistema só procura `WorkflowID`, mas a criação de processo devolve o número em `RecordID`. Por isso o número tende a nunca ser salvo na vaga. Além disso, na expressão, `\\s` exclui a letra "s": `ns1:`, `tns:` e `SOAP:` falham | Ver a decisão técnica abaixo da tabela | Direta |
| F4 | `engine.js:285-293`. O workflow é criado, a gravação do número falha e o erro some. Reenviar cria outro | Gravar o número no histórico antes de atualizar a vaga. Na repetição, usar o número guardado e refazer só a gravação. Mostrar o problema na tela | Direta |
| F5 | O fluxo não confere HTTP nem `SUCCESS`. Falha com prefixo em `faultstring` também passa | Reconhecer HTTP fora de 2xx, página HTML, falha SOAP com qualquer prefixo, `FAILURE`, resposta vazia e resposta sem situação. Regra por operação | Com chave |
| F7 | A grade não verifica envios anteriores. `parcial` refaz etapas concluídas | Identidade por empresa, vaga, candidato e etapa. Retomar da primeira etapa sem prova. "Reenviar" e "Reverter" continuam disponíveis, com confirmação do efeito | Com chave |
| N6 | `engine.js:126-127, 152-153`. `$&` e `$$` no conteúdo corrompem o XML | Substituir usando função | Direta |
| N7 | `engine.js:185`. Acento dividido entre pedaços da resposta é corrompido | Juntar os bytes e decodificar pela codificação informada | Direta |

**F3, decisão técnica já tomada.** A referência do SoftExpert no projeto (`.claude/skills/softexpert-wf-ws/references/newWorkflowEditData.md`) define `RecordID` como o identificador da instância criada, ou seja, o `WorkflowID`. O IA Service já usa esse campo como protocolo na mesma operação (`softexpert-abertura-service.js:539-545`). Não é preciso pedir uma resposta real para corrigir.

1. Ler o XML com interpretador, ignorando o prefixo.
2. Só em `newWorkflow`, `newWorkflowEditData` e `newWorkflowTypeEditData`, com sucesso confirmado, usar `WorkflowID` ou, na falta dele, `RecordID`.
3. Nas demais operações, `RecordID` é outra coisa, como o código de um anexo ou de uma linha. Nunca gravar como número do processo.
4. Se vierem os dois campos com valores diferentes, ou nenhum, não gravar. Mostrar na tela que o processo foi criado e que falta o número.
5. Nunca trocar sozinho um número já salvo.
6. Em vagas antigas sem número, permitir informá-lo na tela. Conferir com `getWorkflow`, que só lê, quando o destino permitir.
7. Testar o que muda depois: o envio em grade recusa vaga sem número (`SECurriculo/routes.js:157`) e passa a funcionar quando ele é salvo.

**Tempo esgotado no Recruit.** Hoje aparece como erro comum e leva a pessoa a reenviar. A tela deve informar que o resultado é incerto e pedir conferência. Não repetir sozinho.

#### N3. Entrada de currículos | Alta | IA Recruit

A V4 citava N3 sem definição. A avaliação foi refeita no código, nas partes do Recruit ainda não examinadas, e N3 passa a reunir os quatro problemas abaixo. O Antigravity não deve mais nada.

| ID | Análise | Corrigir | Tipo |
|---|---|---|---|
| N3a | `processo-seletivo/email-imap.js:512-584`. Em e-mail com vaga identificada, a recusa (sem PDF, ilegível ou não é currículo) é enviada, mas o e-mail continua não lido. A busca é por não lidos, então **o candidato recebe a mesma recusa a cada ciclo**, por padrão a cada 2 minutos, com novo gasto de IA nos casos em que o PDF é lido. Falha passageira ao baixar o anexo também vira recusa "sem PDF" | Guardar por mensagem o resultado e o envio da recusa. Enviar uma vez só. Falha de download não gera recusa: tenta de novo no próximo ciclo, sem espera nova. Se marcar como lido falhar após salvar, não processar de novo | Direta |
| N3b | O currículo antigo é apagado **antes** de salvar o novo. Se a gravação falhar, os dois se perdem. Candidaturas a outras vagas continuam apontando para o registro apagado. Ocorre em cinco pontos: `whatsapp-curriculo/service.js:375`, `whatsapp-curriculo/service-meta.js:284`, `processo-seletivo/email-imap.js:450` e `600`, `processo-seletivo/routes.js:421` | Uma função única: salvar o novo, religar todas as candidaturas, só então retirar o antigo. Qualquer falha mantém o antigo. Conferir as análises e integrações que usam o número do currículo. Manter a regra atual de substituir | Direta |
| N3c | `whatsapp-curriculo/routes.js:224-240`. O aviso da Meta é aceito **sem conferir a assinatura**. Quem conhecer o identificador do número pode simular mensagens, inclusive um "SIM", e provocar envios. A resposta 200 sai antes de guardar, e só a primeira entrada do lote é lida. Se o serviço cair ou não estiver conectado, a mensagem se perde | Conferir `X-Hub-Signature-256` sobre os bytes originais, com o segredo cadastrado na tela por empresa. Ler todas as entradas. Guardar os dados mínimos antes do 200 e responder erro se não conseguir guardar. Retomar após reinício, sem repetir a mesma mensagem. Mensagem com serviço parado vira ocorrência visível | Assinatura: com chave. Restante: direta |
| N3d | `processo-seletivo/routes.js:357-473`. A página pública de candidatura só tem o limite geral de 500 chamadas por minuto e aceita até 50 MB. Cada envio pode acionar a IA. Após 90 s, a tela pede nova tentativa, mas o processamento continua e pode duplicar. Recusas simples deixam o contador ativo e registram um tempo esgotado falso | Limite próprio por link e por origem, e tamanho máximo do arquivo. Conferir se é PDF antes da IA. Reconhecer o mesmo envio em andamento e devolver o resultado dele. Encerrar o contador em todas as saídas | Limites: com chave. Restante: direta |

**Cuidados.** Muitos candidatos podem usar a mesma rede; o modo `observar` serve para definir o limite. Na primeira execução do N3a, recusas antigas ainda não lidas podem sair mais uma vez, e depois param. O N3c precisa dos bytes originais em `index.js`; siga o padrão da rota `jaade-talk-webhook`.

**Provar:** três ciclos com a mesma recusa resultam em um e-mail; falha ao salvar mantém o currículo antigo; candidato em duas vagas continua ligado às duas; assinatura ausente, errada e correta; reinício no meio; dois envios iguais ao mesmo tempo.

### Lote 4. Jaade e SoftExpert

#### F1, F1b, F1c e F1d. Chamado criado fica sem ligação | Alta | IA Service

**Análise.** Após consulta vazia, a nova reserva grava outra referência na mesma linha (`SVC/services/softexpert-abertura-service.js:188-191, 526-528, 794-801`). No WhatsApp isso ocorre na mesma chamada (`jaade-whatsapp-se.js:405`). Se o primeiro chamado aparecer depois, o Primeiro Atendimento pode tratar os dois. `SUCCESS` sem `RecordID` é gravado como recusa (linha 539).

**Corrigir, mantendo D2**

1. Guardar cada tentativa em tabela própria, com referência, instante e resultado. Nunca sobrescrever. **Registro.**
2. Antes de criar de novo, consultar **todas** as referências anteriores. Se uma existir na origem e a identidade conferir, adotar esse chamado. Isso não cria espera e reduz a duplicação. **Direta.**
3. Se houver mais de um chamado, não escolher sozinho. Registrar e alertar.
4. Procurar referências antigas por 7 dias, no job já existente, em lote limitado e sem atrasar os elegíveis. **Com chave.**
5. Alertar o responsável. Não cancelar, fundir, reabrir ou avisar o cliente automaticamente.
6. Registrar `SUCCESS` sem número como situação própria, sem tratá-la como recusa comprovada. A liberação segue D2.
7. Manter `softexpert-abertura.test.js:277` e acrescentar o caso do chamado que aparece depois.

**Limite.** A duplicação não fica impossível com D2. Ela diminui e passa a ser detectada. Referências já sobrescritas não podem ser recuperadas do banco.

#### F2. Regras de repetição diferentes | Média | Documentação

As diferenças podem ser corretas. Documente a regra de abertura, auxiliar, ATV-JAADE, retorno e anexo. No auxiliar, teste o título que demora a aparecer: hoje pode haver até três criações. Se confirmar, proponha a correção para decisão.

### Lote 5. IAHub-Jobs

#### F10 e F11. Pedido manual e evento se misturam | Média | Todos os jobs | Direta

**Análise.** `modules/jobs/repositorio.js:211-221` devolve o pedido já aberto e perde a origem. Evento seguido de manual roda como evento: ignora a reconciliação, respeita a pausa e perde o nome de quem pediu. Se o serviço parar com um manual aberto, o site não o atende nem o expira, e os eventos seguintes ficam presos a ele (`jaade-abertura-imediata.js:39`).

**Corrigir**

1. Pedido manual promove o evento aberto para manual e guarda o solicitante.
2. Evento não rebaixa pedido manual.
3. Com o serviço parado, o site expira o manual vencido pela mesma regra do supervisor, com aviso, e volta a atender eventos.
4. O site não executa pedido manual destinado ao serviço.
5. Preservar concessão, reserva de vagas, prioridade e contingência.

**Provar:** duas ordens, pausa, serviço parado, reinício, duas instâncias, perda da posse e lote cheio mais um. Nunca duas execuções simultâneas.

### Lote 6. IA Talk

| ID | Análise | Corrigir | Tipo |
|---|---|---|---|
| F12 | 25 rotas no código e 11 no contrato. Faltam 14; nenhuma sobra. O `POST /lotes/{id}` citado na V4 é a descrição do webhook | Documentar as 14, marcando quais são de uso restrito. Criar teste que falha quando rota e contrato divergirem | Direta |
| F14 | `webhooks/despachante.js:136`. O lote inteiro usa o horário inicial. O último de 20 pode sair com 190 s | Assinar com o relógio no instante do envio. Manter corpo, identificador, ordem e o relógio controlável nos testes | Direta |
| N2 | **Não confirmado como perda** nos caminhos normais: a gravação ocorre antes da promessa. Sobram ramos sem registro: compartilhado sem identificador final, canal de atendimento sem setor e função de entrada ausente | Não mudar a ordem do cursor. Gravar ocorrência consultável, sem o texto, nesses ramos. Em função de entrada ausente, não avançar | Registro |
| N8 | Mensagem do número compartilhado sem decisão por mais de 30 min fica guardada, deixa de ser tentada e ninguém a vê | Criar a grade descrita abaixo, com opção de marcar e excluir | Direta |

#### N8. Grade "Mensagens sem decisão" | IA Talk

**O que são.** No número compartilhado, o Talk pergunta ao IA Command quem atende cada mensagem: o assistente ou uma pessoa. Sem resposta, a mensagem fica em `atendimento_entradas_pendentes`. Depois de 30 minutos, `retomarPendentes` (`TALK/atendimento/servico.js`) só avisa e não tenta mais. O dono do produto pediu uma grade para ver esses registros, marcar e excluir.

**Tela**

1. Vista dentro de **Canais**, com acesso pelo menu do IA Talk e a rotina `talk-canais`. Seguir `docs/padrao-telas-listagem.md`, no computador e no celular.
2. Colunas: canal, telefone mascarado, tipo da mensagem, recebida em, tempo parada, tentativas, última tentativa e situação em palavras simples.
3. Filtros: canal, situação e período. Mostrar o total e a mais antiga.
4. **Não mostrar o texto nem o arquivo.** A mensagem pode ser de uma conversa que pertence só ao IA Command. Avisar isso na tela.
5. Situações: "Aguardando decisão" (menos de 30 min), "Sem decisão" (30 min ou mais) e "Nova tentativa de gravação".

**Marcar e excluir**

1. Marcar uma, várias ou todas do filtro. "Todas" vale para a lista no momento da confirmação, não para mensagens que chegarem depois.
2. Só "Sem decisão" entra na marcação. "Aguardando decisão" ainda está sendo tratada.
3. "Nova tentativa de gravação" é do canal de atendimento: é mensagem de cliente que o sistema ainda tenta gravar. Não entra em "marcar todas". Só pode ser excluída uma por vez, após 30 min, com aviso de que a mensagem será perdida.
4. A confirmação mostra a quantidade e informa: a exclusão é definitiva, não responde ao cliente e não envia nada.
5. Só administrador da empresa ou da plataforma exclui. Quem tem a rotina apenas consulta. O servidor confere empresa e permissão em cada registro.
6. Registrar na auditoria quem excluiu, quando, a quantidade e o canal, sem telefone nem conteúdo.
7. Nada é excluído automaticamente.
8. Ação "Tentar novamente" para as "Sem decisão": repete a pergunta ao IA Command pela fila existente. Nunca entrega ao atendimento sem a decisão. Avisar que o cliente pode já ter sido respondido por outro meio.

**Cuidados no código**

- `_processarPendente` espera a resposta do IA Command antes de gravar. Conferir de novo se o registro existe **depois** da espera, para não gravar uma mensagem excluída.
- Após reconectar, o WhatsApp pode entregar a mensagem de novo. Usar a marca de mensagem apagada que já existe (`recebimento.foiApagada`) também em `receber`, para a excluída não voltar. A marca guarda só o hash.
- Uma pendência também impede gravar a resposta dada pelo celular ao mesmo telefone (`servico.js:1382`). Depois de excluir, a consulta ao IA Command que vem em seguida precisa continuar protegendo a conversa dele. Conferir ainda `limpeza/index.js:88` e se `mensagens_apagadas` aceita uma exclusão que não veio da limpeza geral. A limpeza geral continua protegendo as pendências.
- Se houver arquivo recebido, apagá-lo só se nenhuma outra mensagem o usar.
- Não mudar a consulta de decisão, o prazo de 30 min nem o IA Command.

**Provar:** grade vazia e com muitos registros; duas empresas isoladas; usuário sem permissão; exclusão durante a consulta; decisão que chega junto; reentrega após excluir; duas pessoas excluindo as mesmas; tentar novamente nas três situações de resposta; quatro empresas do IA Command sem mudança.

---

## 5. Pontos que o código sozinho não resolve

Não invente uma solução. Entregue o que for possível e deixe o restante identificado.

| # | Ponto | O que falta | O que fazer enquanto isso |
|---|---|---|---|
| 1 | Certificados | Autoridades usadas por empresa, agente e e-mail | Entregar cadastro e modo `observar` |
| 2 | Registros antigos com dados pessoais | Aprovação da limpeza | Entregar a rotina, sem executar |
| 3 | Auxiliar com título tardio | Resultado do teste e decisão | Documentar |
| 4 | Assinatura da Meta no Recruit (N3c) | Segredo do aplicativo, cadastrado na tela por quem administra a conta | Entregar o cadastro e o modo `observar` |

**Já resolvidos, não perguntar de novo:** N3 foi avaliado e definido no Lote 3; F3 tem decisão técnica; N8 terá a grade; as cópias por pacote e da VM inteira existem.

## 6. Ordem e forma de trabalho

1. Conferir revisão, alterações locais e cada item no código. Informar o que já mudou.
2. Montar o ambiente isolado e registrar o resultado atual da suíte, **antes de alterar**.
3. Executar a sua parte, na ordem das ondas da seção 9. Em cada item, uma correção por vez: teste que mostra o defeito, correção, teste aprovado e regressão do sistema.
4. Procurar o mesmo defeito em todos os sistemas. Corrigir as ocorrências nos seus arquivos e repassar as demais ao dono. Listar as mantidas e o motivo.
5. Se uma correção depender de decisão, seguir com as que não dependem.
6. Se surgir problema novo, registrar. Corrigir junto se for do mesmo tipo; nos demais casos, propor.
7. No fim, revisar todo o conjunto como se fosse de outra pessoa, procurando regressões, e corrigir o que encontrar.

**Testes**

- Rodar a suíte completa de IA Service, IA Talk, IA Command, IA Licita, IAHub e `tests/`. Telas do IA Service em série; o restante com até 4 em paralelo; IA Talk em série.
- Meta de 100% aprovado. Falha que já existia deve ser comprovada com o resultado anterior e também explicada.
- Não enfraquecer, pular ou apagar teste para aprovar.
- Scripts de deploy: testar com `tests/deploy-atualizador.ps1` e pastas descartáveis. Nunca contra a instalação local.
- IA Command: quatro empresas fictícias, com canal próprio e compartilhado, `@lid`, `@c.us`, nono dígito, celular, grupos, permissões e isolamento.
- Restauração: cópia anterior a um chamado e a um aviso, saídas bloqueadas e **zero reenvios** no simulador.
- Telas alteradas: conferir no computador e no celular, seguindo `.claude/DESIGN.md` e `docs/padrao-telas-listagem.md`.

## 7. Quando um item está concluído

- O teste falhava antes e passa depois.
- A suíte do sistema e dos que dependem dele passa.
- Os comportamentos da seção 2 estão preservados por teste.
- As mensagens ao usuário estão claras e em pt-BR.
- Nenhum dado sensível foi incluído em registro novo.
- Há forma de voltar atrás. Item com chave volta ao anterior ao desligar.
- O impacto no IA Command está escrito, mesmo quando for nenhum.
- A documentação do sistema está atualizada.

Não use "perfeito", "100% seguro" ou "sem risco". Informe o que foi provado, o que não foi e o risco que sobra.

## 8. Entrega

Cada desenvolvedor entrega a sua parte neste formato. O Codex reúne as duas na entrega final.

1. **Tabela final** com todos os itens: F1 a F16, com subitens, e N1 a N11. Situação: corrigido, corrigido com chave desligada, documentado, refutado ou bloqueado. Incluir arquivo, teste e resultado.
2. **Arquivos alterados**, com caminho completo.
3. **Testes**: comando, total, aprovados e falhas, antes e depois.
4. **Impacto por sistema** e nas quatro empresas do IA Command.
5. **Migrações** criadas e se podem conviver com a versão anterior.
6. **Chaves novas**: onde ficam, valor inicial, efeito e ordem sugerida para ligar.
7. **Plano de publicação e retorno**, com tempo de parada medido em teste.
8. **Pendências** da seção 5 e riscos que permanecem.
9. **Próxima ação segura.**

Encerre com as alterações prontas para revisão, sem commit, pacote ou publicação. A Central, a biblioteca comum e o piloto só começam depois da aprovação deste conjunto. Recomendação para essa etapa: biblioteca apenas com transporte e leitura da resposta, monitor de leitura primeiro e função do IA Recruit (C18) como primeira gravação.

---

## 9. Divisão entre Claude e Codex

**Critério.** Cada arquivo tem um só dono. O Claude fica com IA Service, IA Recruit e cadastro do IAHub, onde as correções se cruzam. O Codex fica com deploy, IA Talk, Jobs e IA Command.

### 9.1. Quem desenvolve e quem audita

| Itens | Desenvolve | Audita | Arquivos sob responsabilidade |
|---|---|---|---|
| N4 | **Claude** | Codex | Módulo JSON comum, os 14 arquivos do Lote 1 em `HUB` e `REC` |
| Mecanismo das chaves (seção 3) | **Claude** | Codex | Parâmetros por Empresa e a função comum de leitura e contagem |
| F16 e N1 | **Claude** | Codex | Os sete `routes.js`, `HUB/permissoes/routes.js` e telas ligadas |
| F3 a F8, N3, N6 e N7 | **Claude** | Codex | `REC/integracoes/`, `REC/processo-seletivo/`, `REC/whatsapp-curriculo/` e telas do Recruit |
| F1, F1b, F1c, F1d, F2 e F15 | **Claude** | Codex | `SVC/services/` e migrações do IA Service, exceto `jaade-abertura-imediata.js` |
| F9, N9 e N11 | **Codex** | Claude | `deploy/` e `tests/deploy-atualizador.ps1` |
| F10 e F11 | **Codex** | Claude | `modules/jobs/`, `SVC/services/jaade-abertura-imediata.js` e `tests/jobs-servico.test.js` |
| F12, F13, F14, N2, N5 e N8 | **Codex** | Claude | `apps/IA Talk/` e migrações do IA Talk |
| N10 | **Codex** | Claude | `apps/IA Command/` |

**Pontos de contato**

- **F6:** a parte do Recruit é do Claude. O cadastro de autoridades usa um só formato, definido pelo Claude e auditado pelo Codex antes do uso em F15 e N10.
- **F13 e N5:** se `iatalk-envio-service.js` precisar mudar, o Codex descreve o contrato e o Claude altera. A chave só pode ser ligada depois do teste conjunto com os dois tokens.
- **N4 e F9:** o Claude informa ao Codex os nomes dos arquivos, das cópias de última versão e dos temporários, para o atualizador tratar cada um.
- **F1 e F11:** os dois mexem no caminho da abertura. O teste conjunto cobre evento, pedido manual e retomada com chamado que aparece depois.
- **N3c:** o Claude entrega o trecho dos bytes originais e o Codex aplica em `index.js`. Conferir que as outras rotas continuam iguais.
- **N8:** a tela e as rotas são do Codex. O Claude audita com atenção à exclusão durante a consulta e à reentrega.
- **`index.js`, `package.json` e `deploy/INSTRUCOES.md`:** o dono é o Codex. O Claude entrega o trecho pronto.

### 9.2. Ondas

| Onda | Claude | Codex | Passa quando |
|---|---|---|---|
| 0 | Resultado atual das suítes do IA Service e do IAHub; simulador do SoftExpert | Resultado atual das suítes do Talk, Command, Licita e `tests/`; bloqueio de rede comum | Os dois registraram o ponto de partida |
| 1 | N4 e mecanismo das chaves | F9, N9 e N11 | Auditorias cruzadas aprovadas |
| 2 | F16 e N1; testes que registram o Recruit atual | F12, F14, N2 e N8 | Auditorias aprovadas |
| 3 | N3, F3 a F8, N6 e N7 | F10, F11, F13 e N5 | Auditorias e teste conjunto dos anexos aprovados |
| 4 | F1 com subitens, F2 e F15 | N10 | Auditorias e teste conjunto da abertura aprovados |
| 5 | Corrige o que a auditoria final apontar | **Auditoria geral** de todo o conjunto | Seção 7 atendida em todos os itens |

Dentro da onda, os dois podem trabalhar ao mesmo tempo. A onda seguinte só começa com a anterior aprovada. Item sem dependência pode ser adiantado se o outro lado concordar por escrito.

### 9.3. Trabalho na mesma pasta

- Antes de editar, conferir `git status` e as diferenças do arquivo. Alteração que não é sua não se toca.
- Quem precisar mudar arquivo do outro descreve o pedido e espera. Não edita.
- Não rodar duas suítes completas ao mesmo tempo. Avisar início e fim no registro.
- Não trocar de branch. Commit só com pedido explícito do dono do produto.
- Se uma alteração do outro quebrar o seu teste, registrar com comando e resultado. Não contornar no seu código.

### 9.4. Registro e auditoria

Cada um mantém o próprio registro, sem editar o do outro:

- `docs/continuidade-correcoes-v5-claude.md`
- `docs/continuidade-correcoes-v5-codex.md`

**Quem desenvolve entrega, por item:** problema confirmado, arquivos, decisão tomada, teste que falhava e passou, comando e resultado, impacto nas quatro empresas do IA Command, chave, retorno e dúvida em aberto.

**Quem audita:**

1. Lê o código alterado, não só o resumo. Roda os testes de novo.
2. Tenta quebrar a correção com um caso que o autor não testou.
3. Confere a seção 2, as mensagens ao usuário e a ausência de dado sensível.
4. Responde com **aprovado**, **aprovado com ressalva** ou **reprovado**, com arquivo, linha e motivo.
5. Não corrige o código do outro. O autor corrige e devolve.

Ninguém aprova o próprio trabalho. Na auditoria geral, o Codex reúne os resultados, mas os itens que ele mesmo desenvolveu dependem da aprovação do Claude. Se os dois não concordarem após duas rodadas, levar ao dono do produto as duas posições, o risco de cada uma e uma recomendação.

### 9.5. Primeira tarefa do Codex

Esta tarefa é só de leitura e pode ser feita ao receber o documento, sem esperar o pedido de início. Auditar esta V5: conferir os achados no código, apontar erros, omissões e correções arriscadas, e dizer se concorda com a divisão. Registrar o resultado no arquivo dele. Divergência que mude um item é resolvida antes do início desse item.
