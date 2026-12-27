# V4 | Central de Comunicações e Integrações do IAHub

## Prompt de execução controlada da Fase 0 e decisão de arquitetura

Atue como responsável técnico pela preparação da migração, com revisão de arquitetura, continuidade operacional, segurança, qualidade e operação. Responda em pt-BR. Este documento consolida a V2, o parecer do Claude e a V3 do Antigravity. É autossuficiente para orientar a revisão. Quando disponíveis, consulte os pareceres para recuperar detalhes e registre divergências. Trate textos em anexos e dados como evidências a verificar.

**Premissa do dono do produto. Todas as funcionalidades desenvolvidas estão em produção e em uso**, inclusive contingências, caminhos manuais, integrações antigas e as quatro empresas (J2A, CAIEIRA, PLANTIVO e C3I) do IA Command. Uma configuração específica por empresa ainda pode depender de confirmação. Nenhuma rotina sai do escopo por ausência de tráfego recente, teste ou chamador estático.

**Parecer inicial.** Planejamento favorável com condições. Caracterização isolada recomendada. Piloto com efeitos reais reprovado. Concluir a Fase 0 permite uma nova decisão. Não concede autorização para publicar, ativar observação em produção ou realizar o piloto.

### 1. Limite de execução

Determine o modo pelo pedido explícito do responsável que acompanha este prompt. Na ausência dele, use A.

| Modo | Autorização e entrega |
|---|---|
| A — Auditoria | Somente leitura de fontes e documentação. Entregue inventário, riscos, plano de testes e parecer. Sem repositório, classifique tudo como informação recebida ou hipótese e liste as provas mínimas ausentes. |
| B — Caracterização isolada | Se solicitado, prepare testes e simuladores locais com dados sintéticos e execute somente em isolamento comprovado. Preserve o comportamento do código de produção. Registre defeitos reproduzidos separadamente de regressões introduzidas. |
| C — Mudança delimitada | Apenas para itens expressamente aprovados após análise de impacto. Um conjunto reversível por alteração, com testes anteriores e posteriores. Identifique autorizações necessárias para persistência, segurança, IA-OWNER e mudança de regra. Execute as partes independentes autorizadas. |

Nenhum modo deste prompt autoriza acesso a produção, leitura de dados reais de clientes, acionamento de agentes ou provedores reais, envio de mensagens, abertura de WF, migração real, commit, push, pacote ou publicação. Não reutilize autorizações históricas. Não traga segredos, XML real, currículos, conversas, identificadores pessoais ou arquivos de clientes para a revisão.

Leia AGENTS.md e docs/codex/ia-command.md antes da análise dos domínios correspondentes. Confirme branch, HEAD e alterações locais, sem tocar no trabalho de terceiros. Base das auditorias em feature/ia-talk, c97b1316. Se houver diferenças, rastreie o impacto e atualize cada diagnóstico com arquivo, símbolo, linha e revisão. Use as categorias informado, observado, deduzido, reproduzido, refutado e pendente. Não trate concordância entre pareceres como confirmação experimental.

Para B ou C, mantenha IA_SERVICE_BLOQUEAR_TDN=1 e IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1. Além delas, use diretórios descartáveis, bancos vazios com esquema verificado, relógio controlável, credenciais fictícias, simuladores e bloqueio de saídas de rede por padrão. Comprove os caminhos efetivamente abertos e o bloqueio antes de carregar módulos com efeitos de inicialização. Inclua workers, jobs manuais, agentes locais, callbacks, SMTP, IMAP, WhatsApp, TDN, SE, ERP e IA. Uma tentativa de saída inesperada interrompe o ensaio afetado. Não rode o atualizador real contra a instalação local.

### 2. Arquitetura de referência e sequência

O objetivo é que qualquer consumidor autorizado use contratos versionados e cadastro comum no IA Talk, evitando cópias de transporte, autenticação e tratamento de respostas. Mantenha a decisão de negócio em cada produto. Separe quatro marcos.

1. **Fase 0.** Inventário, testes de caracterização, recuperação, observação desenhada e correções específicas sob aprovação. Sem extrair a biblioteca, trocar executor, modificar cadastro produtivo ou migrar ITSM-02 e PA.
2. **Etapa 1.** Primeira opção a validar após a Fase 0, extrair de apps/IA Service/backend/services/softexpert-soap-client.js uma biblioteca em packages/ com interfaces compatíveis. Preservar executores, bancos, agendas e permissões por processo. Validar cada operação SOAP, namespace, codificação, anexo e diferença de resposta do Recruit. Comparar payloads em simulador, com um único escritor por efeito. Compartilhar transporte não resolve a concorrência entre bancos.
3. **IA Talk.** Preservar /app/ia-talk/api/v1 e administração. Projetar catálogo de conexões, referências de credenciais, aplicações e escopos por empresa, processo e operação, mapeamentos, versões, responsáveis, auditoria e consulta de estado. Manter execução pesada e filas de integrações fora do SQLite síncrono e do processo de atendimento. Explicar como o monitor consulta sem disparar ações nem prejudicar conversas.
4. **Evolução condicionada.** Antes de propor serviço Windows ou banco novo, demonstrar limites medidos da biblioteca, demanda externa real, capacidade e equipe para operar. Comparar custo, disponibilidade e isolamento. Preservar o pacote único do IAHub. Documentar no OpenAPI exemplos fictícios, erros, autorização, compatibilidade, correlação, idempotência e recuperação. Diferenciar aceite local, processamento e efeito confirmado.

Desenhe em Mermaid o fluxo atual e o proposto. Indique quem grava, quem confirma, quem pode repetir e quem reconcilia cada efeito. Verifique ciclos como SE → Talk → Jaade → SE, mensagens próprias e notificações de retorno. Explique como interromper ciclos sem descartar uma resposta legítima.

### 3. Inventário mínimo obrigatório

Cruze dois percursos. Siga telas, index.js, rotas, agendamentos, scripts e cadastros até os destinos. Depois rastreie os clientes HTTP, SOAP, SDKs, provedores, filas e agentes até seus consumidores. Inclua integrações externas sem fonte disponível. Expanda a lista com IDs novos. Não conte wrappers e cópias temporárias duas vezes.

| IDs | Caminhos de referência, na ordem dos IDs |
|---|---|
| C01–C05 | WhatsApp do cliente, consultor, contingência, botão manual, anexo pendente |
| C06–C09 | E-mail por evento, contingência, ação manual e prévia, repetição de incidente |
| C10–C13 | Posicionamento PA, auxiliar, atividade oficial, retorno do consultor |
| C14–C17 | Currículo antigo, currículo por fluxo, grade de candidatos, vaga |
| C18–C20 | Função, execução direta de configuração ou fluxo, teste de conexão |
| C21–C24 | Mensagens e lotes Talk, webhook para Jaade, SE para Talk, avisos de PA e Radar |
| C25–C28 | Canal do Command, ERP e IA do Command, Meta e e-mail do Recruit, IMAP/SMTP do Radar |
| C29–C33 | Notícias e redes, Licita e portais, alertas de Jobs e parâmetros, Agente Local, interface do processo Python do Master Crypto |

Para cada ID e variante por empresa, registre gatilho, responsável, contrato, armazenamento, dependências, efeitos, identidade estável, autorização, tratamento de falhas, teste, evidência e reversão. Diferencie uso atual e destino futuro. Mantenha C33 restrito ao inventário de dependência e fora da migração. Registre desconhecidos como bloqueios específicos. Avalie se um componente comum amplia o bloqueio.

### 4. Frentes da Fase 0

#### 4.1 F9 — Recuperação antes de mudanças de estado

Inspecione deploy/3-atualizar.ps1, deploy/INSTRUCOES.md, modules/jobs/database.js e os caminhos efetivos de cada banco e JSON. Verifique no ambiente descrito a cobertura esperada de Talk, Licita, Service, apps/IAHUB/data/jobs.db, apps/IA Command/data/ia-command.db e dados do Recruit por empresa. A presença de uma variável de caminho ou de backup dos fontes não comprova cópia restaurável.

Proponha extensão do atualizador único. Antes de extrair, identifique todos os escritores, inclusive processos externos, garanta cópia SQLite consistente com WAL e estado compatível entre bancos e JSON. Gere manifesto com versão, instante, arquivos esperados, tamanhos, integridade e resultado. Proteja segredos, chaves, sessões, mídias e retenção. Diferencie ausência legítima de componente e dado obrigatório ausente. Em falha de cópia, integridade, espaço ou permissão, impeça atualização parcial e descreva como restabelecer a versão anterior.

Ensaie restauração isolada com saídas bloqueadas desde o primeiro processo. Use cópia anterior a um WF confirmado e a um aviso entregue no simulador. Restaure, confira bancos, JSON, vínculos e permissões, reconcilie com o destino simulado, bloqueie itens incertos e só então simule retomada seletiva. Meça tempo e perda potencial, exija zero reenvios. Cubra cópia corrompida, chave ausente, restaurações de instantes diferentes, credencial revogada, exclusão anterior e fila antiga. Registre quais evidências externas ao backup impedem repetição.

#### 4.2 F1, F1b–F1d, F2 e F15 — SoftExpert e Jaade

Em apps/IA Service/backend/services/, rastreie softexpert-abertura-service.js, jaade-whatsapp-se.js, jade-pa-aberturas-pendentes.js, jade-pa-service.js, retorno-softexpert-executor.js e agente-local-provider.js.

- **D2 vigente.** Após perda de resposta e consulta bem-sucedida sem correspondência, o legado pode liberar nova abertura imediatamente, inclusive na mesma chamada. O risco de duplicação foi aceito para evitar paralisação. Preserve a regra. Diferencie consulta vazia, erro, múltiplos registros, divergência, resultado tardio e SUCCESS sem RecordID. Verifique substituição da referência anterior e eventual processamento dos dois chamados pelo PA.
- Projete histórico por tentativa vinculado a softexpert_aberturas e detecção de órfãos, sem sobrescrever tentativas anteriores. Defina janela, carga, latência de detecção, responsável, alerta e resolução manual. Não cancelar, fundir, reabrir ou notificar automaticamente. Persistência e varredura exigem aprovação. Informe o limite para recuperar referências antigas já perdidas.
- Para a futura Central, compare unicidade confirmada no destino, consultas repetidas e retenção com prazo e responsável. Não prometa zero duplicidade com D2. Bloqueie migração de aberturas até decisão formal sobre risco residual. Diferencie a política de repetição da abertura, do auxiliar, do retorno e da atividade oficial. Examine a confiança da consulta via Agente Local e planeje validação de certificado sem alterar conexões nesta fase.
- **D3 vigente.** Falha de anexo WhatsApp não segura a abertura. Retomar apenas a pendência. Preservar processamento dos elegíveis sem impor espera nova. Manter PA independente, inclusive manual, e ordem auxiliar ITSM-02-I.A-P.A antes da ATV-JAADE no ITSM-02. IA-INFORMACAO usa sequência 2, IA-RESPONDIDO usa 3 e serviço direto ao N1 usa sempre 3, por sistema.

#### 4.3 F3–F8, F16, N1 e N3 — IA Recruit

Revise em apps/IA Recruit/backend/integracoes/ os quatro módulos SEApiConfigurator, SEVaga, SEFuncao e SECurriculo, incluindo engine.js, routes.js, persistência, chamadas antigas e configurações por empresa. A V3 cita N3 sem definição individual. Solicite o trecho original ou registre como pendente de identificação. Não atribua um significado por suposição.

| Item | Evidência e tratamento exigidos |
|---|---|
| F3 | Rastreie o ID da vaga desde newWorkflowEditData até a grade. Compare WorkflowID, ns1:WorkflowID, RecordID, múltiplos IDs e ausência deles. Separe identificadores de processo e registro. Para encerrar, exija estrutura anonimizada autorizada da resposta real e prova do vínculo salvo. Simulador sozinho não encerra F3. |
| F4 | Induza sucesso externo seguido de falha ao gravar o ID. Caracterize o catch e o efeito de reenviar. Projete recuperação pelo vínculo, sem refazer a criação. |
| F5 | Compare resultado atual e esperado para HTTP não 2xx, HTML, SOAP Fault, FAILURE, SUCCESS ausente e resposta incompleta por operação. Não imponha um campo universal sem contrato verificado. |
| F6 | Inventarie HTTP, validação de certificados, destinos configuráveis e teste de conexão. Registre a configuração insegura separadamente de certificado comprovadamente inválido. Não teste endereços reais. |
| F7 | Compare reenvio individual, parcial, grade repetida e lote interrompido. Modele identidade por candidato, vaga, empresa, versão e etapa. Preserve distinção entre repetição e nova solicitação válida. |
| F8 | Verifique XML, base64, currículos, retenção, regravação integral e concorrência no JSON. Ensaie falha de gravação e duas alterações simultâneas. Não replique conteúdo sensível na instrumentação. |
| F16/N1 | Nos quatro módulos, diferencie ausência de empresa explícita, seleção válida e seleção sem permissão com retorno à empresa da sessão. Meça o destino efetivo em simulador. Proponha recusa segura com zero envio a qualquer empresa, condicionada a revisão e aprovação. |

A primeira proposta para F4, F5, F6 e F16 é observação sem mudança de decisão. Use contadores por empresa fictícia, operação, versão, anomalia e período, com denominador e deduplicação. Falha do observador não pode gerar nova tentativa de negócio. Não registre corpo, destino privado, tokens ou dados pessoais. Especifique prazo de retenção, acesso, desligamento e custo. Encaminhe indício de exposição ou envio indevido ao responsável por segurança para decisão urgente, sem aguardar o piloto. Observar não resolve o risco.

#### 4.4 F10 e F11 — IAHub-Jobs

Cruze modules/jobs/repositorio.js (criarPedido), modules/jobs/supervisor.js, jaade-abertura-imediata.js (processarNoSite) e jaade-auxiliares-job.js. Reproduza pedidos manual e evento nas duas ordens, pausa, comando do serviço, serviço parado com manual pendente, site assumindo, expiração, reinício, duas instâncias e perda da posse. Determine se o pedido pendente absorve outra origem e se o evento fica sem disparo.

Preserve autorização, prioridade, reconciliação, auditoria, agenda seguinte e recuperação. Evite transformar o site em executor manual sem autorização. Separar pedidos por origem exige testar se duas execuções passam a competir pelo mesmo registro. Um pedido agregado pode representar vários itens. Comprove lote cheio mais um e cobertura de pendências após falha entre gravação de negócio e registro do pedido. Referência configurável de PA e coleta a cada 5 min, contingências de e-mail a cada 30 min e WhatsApp a cada 15 min. Não reconfigure agendas.

#### 4.5 F12–F14 e N2 — IA Talk

- **F12.** Compare rotas efetivamente montadas de apps/IA Talk/backend/rotas/v1.js com apps/IA Talk/docs/openapi-v1.yaml. Normalize prefixos, métodos e parâmetros. Recalcule os números relatados de 25 implementadas, 12 documentadas, 14 ausentes do contrato e uma sem rota, POST /lotes/{id}. Classifique por visibilidade, escopo, autenticação, resposta e erro. Proponha teste que detecte divergências novas e acompanhe as conhecidas sem publicar rotas internas.
- **F13.** GET /mensagens/:id valida empresa e direção. A condição de aplicação para texto opcional não cobre necessariamente os demais dados. Compare com o cancelamento, confira consumidores que dependem da leitura e defina política explícita para aplicação proprietária, outra aplicação, outra empresa, token de modelo e mensagem sem aplicação. Inclua metadados, mídias e lotes na revisão de escopo. Teste resposta indistinguível de recurso inexistente quando não autorizado. Trate alteração de acesso como correção de segurança com análise de compatibilidade própria.
- **F14.** Em webhooks/despachante.js, separe relógio de seleção do lote e instante da assinatura de cada envio. Simule 20 entregas lentas, relógios divergentes, tolerância de 300 s, nova tentativa, resposta perdida, duplicação e eventos fora de ordem. Preserve ID do evento, corpo e ordem exigida. Não confunda 24 h de reentrega, validade da assinatura e retenção de idempotência de mensagens com o ciclo de vida de um WF.
- **N2.** Siga canais/supervisor.js → servidor.js → atendimento/servico.js. No código de referência, receber grava a pendência do canal compartilhado antes de devolver a promessa de processamento. Também pode retornar null por motivos diferentes. Não conclua perda só pela ordem de _avancarPonto e resolução da promessa. Demonstre em quais ramos existe destino durável, descarte autorizado, duplicata já gravada ou falha sem destino. Teste exceção síncrona, promessa rejeitada antes e depois da persistência, callback ausente, IDs ausentes, timestamps iguais, lacuna seguida de mensagem posterior e reinício. Só proponha mudança se houver falha comprovada. Preserve ordenação e recuperação sem esperar trabalho assíncrono já registrado de forma durável.

Nos quatro contextos do Command teste canal próprio e compartilhado, @lid, @c.us, nono dígito, transferência, falha do aviso, mensagens do celular e grupos. Exija um responsável pela resposta e respeito à política de retenção de conversas exclusivas do Command.

### 5. Matriz de prova e regressão

Para cada teste, registre ID, caminho C, achado, cenário, estado inicial, falha induzida, comportamento atual, resultado desejado, contagem no destino simulado, prova local, revisão, comando, código de saída e artefato sanitizado. Diferencie teste proposto, existente, executado, aprovado, falho e bloqueado. Um teste que reproduz um defeito pode passar e manter o risco aberto.

| IDs originais | Provas mínimas em ordem |
|---|---|
| T01–T04 | Confirmações simultâneas, consultor e queda após criar, WF visível tardiamente com D2 e alternativa futura em ensaios separados, anexo tardio |
| T05–T09 | Dois coletores e lote excedido, repetição de incidente, auxiliar concluído com falha da atividade oficial e intervenção humana, criação de usuário, auxiliar com título ainda invisível |
| T10–T13 | Vaga criada sem ID salvo, grade de três candidatos repetida, cinco etapas com falha na quarta e alteração de modelo, respostas HTTP/XML variadas |
| T14–T18 | Manual versus evento, webhook lento e repetido, quatro empresas e banco ocupado, leitura entre aplicações, restauração após efeito externo |
| T19–T23 | Destino não permitido, empresa sem acesso, currículo antigo com e sem PDF, função com reenvio e reversão, coexistência com escritor único |
| T24–T29 novos | Paridade OpenAPI, cursor N2, falha do observador e privacidade, JSON concorrente, ciclo de notificações, carga e isolamento do atendimento |

Em T08, use nome e sobrenome, e-mail, telefone, CPF sintético e uma indicação de empresa ou filial, inclusive “todas”. Com os cinco, prosseguir ao N1. Faltando dado, pedir só o ausente, respeitando exceção de serviço direto.

Conte separadamente solicitações, tentativas, WFs oficiais, auxiliares, movimentos, linhas de grade, anexos e avisos. Verifique duas solicitações legítimas parecidas. Compare latência p95/p99, idade da fila, throughput, erros, bloqueios e recuperação com a linha de base. Se não houver base, proponha medição e deixe limites para aprovação. Não use médias para compensar perda, exposição entre empresas, duplicação indevida ou indisponibilidade crítica.

### 6. Decisões e passagem entre fases

| Marco | Evidência mínima | Consequência |
|---|---|---|
| 0A — Diagnóstico | Inventário reconciliado, riscos e lacunas por caminho, isolamento provado quando houver execução | Delimitar alterações e aprovações |
| 0B — Validação isolada | Testes reproduzíveis, recuperação ensaiada, regressões explicadas, observação simulada, impacto nas quatro empresas, reversão de cada mudança | Solicitar decisão sobre correções e observação real |
| 0C — Evidência operacional | Autorização separada, dados agregados por empresa e período representativo, cobertura de contingências, riscos tratados e pendências atribuídas | Emitir parecer de saída da Fase 0 por escopo |
| 1 — Biblioteca | Nova autorização, contratos equivalentes, versões compatíveis e ensaio de convivência e retorno | Avaliar candidatos a piloto |
| Piloto real | Decisão documentada do dono do produto para empresa, fluxo, versão, duração, limites, operador e retorno | Só executar mediante autorização específica posterior |

Sem acesso a evidência operacional, entregue o modelo do relatório 0C e marque-o pendente. Não invente assinaturas, resultados ou aprovação. Uma lacuna específica bloqueia o caminho dependente. Um risco compartilhado bloqueia todas as rotas afetadas até isolamento comprovado. Correções urgentes de segurança seguem avaliação própria.

Compare monitor somente leitura, avisos do Radar, C18 Função e C17 Vaga. Identifique o que cada um realmente valida. Um monitor não prova escrita SOAP e um aviso não prova criação de WF. Considere reversibilidade, exposição, volume, rastreabilidade e valor técnico. Não escolha C17 por herança do primeiro parecer nem C18 apenas por sugestão da V3. Mantenha ITSM-02 e PA fora do piloto inicial.

Para qualquer futura transição, simule interrupção após efeito externo e antes da confirmação local. Suspenda admissão e escritas, identifique trabalhos em voo, impeça dois escritores, reconcilie com o destino, preserve chaves e referências, retome somente operações seguras e monitore. Nunca use retorno automático ao legado como nova tentativa de efeito incerto. Desativação antiga exige equivalência, consumidores migrados, pendências resolvidas e retorno ensaiado.

### 7. Entrega obrigatória

1. Parecer executivo separado para desenho, construção isolada, observação real e piloto com escrita. Informe o modo autorizado e o que efetivamente fez.
2. Quadro de divergências Claude × Antigravity × evidência atual. Inclua F1–F16, subitens, N1–N3 e riscos novos, com gravidade, responsável, mitigação e condição de encerramento.
3. Inventário C01–C33 ampliado, diagramas, matriz T01–T29 ampliada e cobertura por empresa. Informe denominadores conhecidos e desconhecidos.
4. Relatório de recuperação e observação, incluindo limites do ensaio, métricas, pendências e referências dos artefatos. Em modo A, entregue especificações de prova.
5. Plano de mudanças pequenas em ordem de dependência, com arquivos, impacto, estimativa em faixa, critério de parada, reversão e aprovações. Explique quais tarefas podem seguir sem depender das demais.
6. Registro das decisões pendentes com opções, recomendação, risco de adiar e evidência que mudaria a conclusão. Para cada decisão, deixe responsável, data, escopo e aceite em branco até manifestação real.
7. Termine com a próxima ação segura e a lista explícita do que continua bloqueado. Não avance automaticamente de fase.
