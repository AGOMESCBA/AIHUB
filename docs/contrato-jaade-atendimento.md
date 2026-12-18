# Jaade | Contrato de integração v1.1 • 16/12/2026

Referência central para integração e simulações. Anthropic identifica a worktree do Antigravity. Os nomes da tabela são operações lógicas. As rotas da frente Claude citadas abaixo foram observadas em código local. A integração entre sistemas segue pendente. O plano em docs/prompt-jaade-whatsapp.txt mantém os critérios de negócio.

## Decisão aprovada em 17/12/2026 sobre o registro pelo WhatsApp

1. A conversa ocorre em tempo real, sem esperar o ciclo do agendamento da Jaade. O aceite HTTP do evento não comprova o registro da solicitação.
2. Após validar a identidade e receber a confirmação do resumo vigente, o IA Service grava imediatamente a solicitação local. Só comunica o protocolo JA após a gravação confirmada. Reentrega ou repetição da mesma confirmação deve recuperar o mesmo protocolo. Em caso de resultado incerto, consultar o registro antes de tentar novamente.
3. No piloto, encerrar o fluxo de abertura no registro local. Exemplo de resposta ao cliente — “Registrei sua solicitação com o protocolo JA-… . O chamado no SoftExpert ainda não foi aberto.” Usar o protocolo efetivo. Não prometer prazo.
4. Em fase posterior, permitir integração manual ou automática da mesma solicitação com o SoftExpert. Evitar abertura duplicada entre os dois modos. Só anunciar a abertura após confirmação do SoftExpert, vinculando o número oficial ao protocolo local. A escolha do mecanismo de agendamento dessa etapa permanece em aberto.

## Alterações v1.1 e critérios obrigatórios

**DYNITSM — regra de abertura confirmada pelo responsável em 17/12.** MATRILOGADO e CDUSAT recebem inicialmente a matrícula do solicitante que abriu o chamado, ADUSER.IDUSER como texto, inclusive zeros à esquerda. Não usar CDUSER ou conta técnica como substituto. Depois da abertura, MATRILOGADO pode mudar em várias atividades e CDUSAT em todas, conforme o usuário logado. Não sobrescrever esses valores em atualizações. A prévia local usa o cadastro verificado e não envia dados ao SE.

**Piloto de 17/12.** No Talk, HTTP 202 inclui conversa.id, conversa.responsavel_versao e item.id. O último corresponde a dados.mensagem.citada.item_id em uma resposta citada. Não confundir com o id da mensagem. Motivos adicionais de troca de responsável incluem automacao_indisponivel e transferida_em_lote. A lista por setor autorizada para implementação restringe somente a automação. Lista vazia não concede acesso. Não alterar a precedência do IA Command.

No consumidor com registroLocal ligado, abrirChamado é um adaptador exclusivo de persistência local que retorna sucesso true, modoRegistro local e protocoloLocal JA. Não acionar SOAP. O orquestrador devolve registroLocal true e chamadoSoftExpert false. Ao restaurar o estado exigir versaoSchema 1 e escopo completo com versão de responsável idêntica e identidade revalidada. O histórico preparado não comprova entrega no WhatsApp.

**Sexta auditoria de 16/12 — F09.** Selecionar e reservar cada aviso no escopo da empresa e origem autorizadas antes da operação assíncrona. Validar ativação booleana explícita, data, janela e permissão vigente do destinatário em cada tentativa. O HTTP 202 do Talk confirma entrada na fila. Registrar entrega somente com confirmação posterior. Vincular o item do Talk, a mensagem do provedor e a notificação ao mesmo chamado, contato, empresa, origem, aplicação, canal e conversa. Rejeitar colisões sem sobrescrever vínculos. Conferir a direção de mensagemCitada.item_id. Referências divergentes ou sem envio comprovado exigem seleção segura e impedem abertura automática.

**Complemento da quarta auditoria de 16/12** — Para transferência e resposta, o IA Service transforma a chave lógica em Idempotency-Key com SHA-256 hexadecimal do JSON do vetor [empresa, aplicacao, canal, destino, idempotencyKey]. Destino é a rota relativa da operação com a conversa. Manter a chave na repetição do mesmo pedido e gerar outra para nova intenção. Preservar conflitos HTTP 409. O planejamento F09 exige política ativa da empresa, deduplicação isolada por empresa e origem, destinatário autorizado e janela aplicável. Um evento de decisão pode ser registrado mesmo sem permissão de envio. O consumidor local não ativa entregas por padrão.

1. **IA Talk e consultores.** Claude é a fonte de consulta de consultores por empresa e setor (usuarios, membros e setor_membros). A consulta externa ainda depende de F06. Retorne referências autorizadas e telefone mascarado. Codex resolve vínculos com o cliente no SE quando necessários. Em setor automatizado, remetente reconhecido como consultor não abre solicitação de cliente. Um LID sem telefone não comprova identidade.
2. **Entrada compartilhada.** IA Command decide primeiro. Só entregas atribuídas ao Talk entram no fluxo Jaade. O webhook atual não contém donoCanal. O receptor Codex deve produzir a decisão interna donoCanal=talk a partir da origem autenticada, configuração e arbitragem confirmadas, nunca por valor padrão ou pela declaração do remetente. Sem comprovação de roteamento no canal compartilhado, ignorar sem resposta. Antigravity consome apenas o evento normalizado.
3. **C4.** Claude produz mensagem.recebida e conversa.responsavel_alterado. Codex implementará o receptor no IA Service. Verificar assinatura sobre o corpo original pelo contrato do Talk, janela de 300 s, ID do evento, aplicação, empresa e canal. Manter segredo nos parâmetros protegidos por empresa. Confirmar em até 10 s após aceite durável, processar depois. Não registrar telefone completo, segredo ou conteúdo de anexos nos logs. A ativação permanece desligada por padrão.
4. **Mapeamento.** Em mensagem.recebida, usar dados.conversa.id, canal e responsavel_versao, dados.contato.id e dados.mensagem.id, tipo, texto, em, citada e midia. Evento vem do ID da entrega validado contra o envelope. Mensagem e evento são IDs distintos. O telefone completo recebido fica restrito à identificação autorizada. Fonte SE é resolvida pelo IA Service. Em conversa.responsavel_alterado, a versão fica em dados.responsavel_versao, com dados.responsavel.tipo, com_esta_aplicacao e conversa.id. Correlacionar pelo vínculo empresa, aplicação, canal e conversa, pois a alteração não traz contato. Na ausência de vínculo, guardar a restrição de responsabilidade e reconciliar antes de responder.
5. **Responsabilidade.** Usar responsavel_versao em ambas as frentes. Ignorar versões antigas, tratar repetição idêntica sem efeito e suspender em conflito. Pessoa, fila, encerramento ou outra aplicação bloqueiam resposta automática inclusive durante espera, consulta assíncrona e retomada. Somente atribuição explícita mais nova à própria automação permite voltar. Devolver à fila não basta. No Talk local, POST /v1/conversas/:id/mensagens exige Idempotency-Key e responsavel_versao. Em 409 responsavel_alterado, descartar a resposta e reconciliar, sem reenviá-la com nova versão. Claude deve conferir a janela entre fila e despacho antes do piloto.
6. **Avisos e F07.** Usar notificacaoId interno associado a mensagem enviada, cliente, contato, conversa e chamado autorizados. O Talk simulado fornece mensagem.citada opcional com item_id e direcao, normalizada como mensagemCitada no IA Service. Sem correlação inequívoca, pedir seleção segura, sem abrir novo chamado nem escolher a última conversa. F07 desligada por padrão. Somente citação de mensagem encaminhada do cliente ou código autorizado permite resposta externa. Avisos de início e transferência são internos. Marcador inválido ou divergente bloqueia o envio. Antes de cada despacho e repetição, validar empresa, canal, política do setor, conversa aberta, responsável ativo, versão da atribuição e destinatário atual. Não repassar anexo do cliente ao celular do consultor. Usar acesso temporário de uso único quando disponível.
7. **Concorrência e resultados.** Reservar o evento antes do primeiro await e serializar as alterações da conversa. Duplicata não produz envio nem devolve texto ou dados anteriores. Mesmo ID com escopo ou conteúdo divergente é conflito. Mudanças de aplicação, fonte ou contato não herdam identificação. Revalidar a autorização antes da ação. Adaptador ausente, indisponível, rejeitado ou sem resultado inequívoco nunca gera confirmação de sucesso.

## Fronteiras

### Codex — Cadastros, SoftExpert, Radar e integração final

Edite os serviços de negócio do IA Service, Radar, PA, SOFTEXPERT, repositórios e testes correspondentes. Só você integra index.js, rotas centrais, migrations.js do IA Service, base-historica.html, configurações globais, manifesto de dependências e agendamentos. Receba as propostas das outras frentes em seus diários. Consolide o contrato e o painel sem alterar o diário alheio. Não altere a implementação do IA Talk nem os módulos exclusivos da frente Anthropic.

Diário ativo — [Codex](../../iahub/docs/continuidade-jaade-codex.md)

### Claude — Canal IA Talk e atendimento humano

Edite somente módulos de canal, recepção, entrega e responsável humano em apps/IA Talk e seus testes. Preserve vendor, outros consumidores, a sessão real e o IA Command. Registre alterações necessárias no IA Service para o Codex integrar. Sua frente controla o aceite e envia a notificação individual de transferência. A política de prazos e escalonamento é de Anthropic.

Diário ativo — [Claude](../../iahub-jaade-claude/docs/continuidade-jaade-claude.md)

### Anthropic — Conversação, notificações, interface e testes integrados

Em apps/IA Service, reserve os novos módulos backend/services/jaade-conversa/, frontend/js/jaade-conversa/, frontend/css/jaade-conversa.css e testes tests/jaade-conversa*. Verifique o padrão existente antes de criar arquivos. Comunique ajustes de rotas, HTML central, persistência e inicialização ao Codex. Não altere o IA Talk, SOAP, Radar ou PA. Calcule eventos e escalonamento, sem enviar diretamente ao provedor.

Diário ativo — [Anthropic](../../iahub-jaade-anthropic/docs/continuidade-jaade-anthropic.md)

## Fluxo e operações propostas

| Quem pede → quem executa | Operação | Entrada específica | Resultado esperado |
|---|---|---|---|
| Claude → Anthropic | Receber mensagem | ID externo, contato, conversa, responsável, tipo, texto ou referência protegida de mídia, mensagem citada | Aceita, ignorada, duplicada ou pendente |
| Anthropic → Codex | Identificar e verificar contato | Contato, escopo e referência de verificação | Verificado, verificação necessária, seleção autorizada ou atendimento humano |
| Antigravity → Claude | Consultar consultores | Empresa autorizada, setor ou nome | Referências permitidas e disponibilidade confirmada ou desconhecida |
| Anthropic → Codex | Consultar Radar e classificar | Vínculo, relato e evidências | Candidatos autorizados, classificação, incertezas e dados faltantes |
| Anthropic → Codex | Preparar prévia | Rascunho, versão, vínculo e anexos | Resumo, campos pendentes e referência da prévia |
| Anthropic → Codex | Confirmar abertura | Prévia vigente, confirmação explícita e chave estável | Protocolo confirmado, divergência, falha ou reconciliação pendente |
| Anthropic → Codex | Consultar, complementar ou anexar | Escopo validado, chamado e ação autorizada | Histórico permitido ou comprovante da ação única |
| Anthropic → Claude | Transferir para humano | Conversa, setor, consultor permitido e motivo | Aguardando, aceita, recusada ou expirada, com responsável e versão |
| Claude → Anthropic | Atualizar responsável | Conversa, versão e decisão de transferência | Suspensão da automação ou retomada explícita |
| Codex → Anthropic | Informar mudança de chamado | Evento, chamado e situação confirmada | Decisão de notificação e escalonamento, sem duplicar aviso existente |
| Anthropic → Claude | Entregar resposta ou aviso autorizado | Destino validado, canal, texto, correlação e chave de envio | ID e estado de entrega, sem presumir leitura |

## Regras de integração

**Complemento de 16/12 após J5 e terceira auditoria** — Prevalece sobre o registro inicial da F06.1. Claude corrigiu C1. A transferência exige Idempotency-Key estável por pedido além de responsavel_versao. Reuso com conteúdo diferente retorna 409 idempotencia_conflito. Consultar a transferência original em GET /v1/transferencias/:id. O escopo atendimento:transferir continua desligado por padrão.

Codex registrou POST /api/ia-service/jaade/talk/:empresa na raiz do IAHub. Parâmetros iatalk.jaade.ativo (false), iatalk.jaade.aplicacao, iatalk.jaade.segredo e iatalk.envio.canal explícito. Assinatura exclusiva por empresa. HTTP 202 após gravação local, 204 na repetição idêntica, 409 para ID com conteúdo divergente. A fila recebe também transferencia.aceita, transferencia.recusada, transferencia.expirada e transferencia.cancelada. O consumidor F09 deve tratar como fatos históricos sem reativar o atendimento automático. O consumidor foi exercitado manualmente em simulação. Não ligar em produção.

- GET /v1/consultores e POST /v1/conversas/:id/transferir usam atendimento:transferir, sem concessão automática. Disponibilidade desconhecida. Enviar setor, consultor opcional, motivo e responsavel_versao. Antigravity fornece idempotencyKey estável por solicitação lógica ao adaptador Codex, que a envia no cabeçalho Idempotency-Key. Preservar a chave em retentativas. Uma nova solicitação deliberada tem outra chave.
- HTTP 202 aguardando indica fila. notificacao.situacao=enfileirada indica apenas aviso na fila de envio. Se nao_enviada, preservar a transferência. Se ausente, deixar nula. Apenas a decisão da transferência comprova aceite. Em HTTP 200 repetido, interpretar resultado da transferência original (aguardando, aceita, recusada, expirada ou cancelada), sem repetir efeitos. Para saber quem pode responder agora, conferir o responsável atual da conversa.
- HTTP 409 idempotencia_conflito indica divergência de pedido. Bloquear repetição e reconciliar sem declarar atendimento humano. HTTP 409 responsavel_alterado exige descarte da resposta e reconciliação do responsável. O aviso usa login normal no portal, sem link de sessão. Destino humano exige setor sem automação.

- A tolerância de 300 segundos vale para X-Talk-Timestamp da tentativa assinada. O campo em do evento representa a criação original e pode ser anterior. Validar o corpo bruto e conferir X-Talk-Evento-Id contra id do corpo. Em reentrega legítima, reconhecer o mesmo evento sem reexecutar a ação. Tratar expiração de rascunho e responsabilidade atual separadamente.
- Antes do piloto, testar revogação da autorização do canal entre enfileiramento e envio de webhook, inclusive reentrega. Revalidar vínculo e empresa antes de transmitir dados pessoais. Na saída para o WhatsApp, testar aceite humano depois do enfileiramento e antes do despacho. A resposta automática obsoleta deve ser descartada.

- Contexto mínimo por evento — versão do contrato, empresa, fonte quando resolvida, aplicação, canal, conversa, contato, ID do evento, correlação e instante com fuso. Confirme o escopo pelo vínculo confiável no servidor. Se faltar fonte, permita apenas identificação e roteamento seguro. Antes de qualquer leitura protegida ou escrita, valide usuário e permissões novamente.
- Claude recebe e entrega no mesmo canal, controla a atribuição humana e a notificação inicial de transferência. Anthropic decide o diálogo, prazos e escalonamento. Codex valida a operação de negócio e registra seu resultado. Um único emissor por evento. Revalide o responsável imediatamente antes do envio e descarte decisões antigas.
- Use chave estável por canal e evento na entrada, por empresa, fonte, conversa, rascunho e versão na abertura e por ação e destino na saída. Garanta exclusão concorrente e histórico de resultado. Nunca repita a criação após timeout sem reconciliar. Falha de envio ou anexo não repete a abertura.
- Respostas devem distinguir sucesso, duplicidade, autorização negada, dados faltantes, versão desatualizada, indisponibilidade e resultado desconhecido. Retorne motivo seguro e se é possível repetir. Nunca revele dados de outra empresa. Registre referências internas em vez de credenciais ou mídias brutas.

## Exemplo sintético para as três frentes

```json
{"versao":"1.1","empresa":"E1","fonte":"S1","aplicacao":"service-demo","canal":"C1","conversa":"V1","contato":"P1","evento":"M1","correlacao":"R1","instante":"2026-12-16T10:00:00-04:00","tipo":"texto","texto":"Não consigo faturar","responsavel":"jaade","responsavel_versao":1,"donoCanal":"talk","mensagemCitada":null,"notificacaoId":null}
```

Repetir M1 deve produzir uma decisão efetiva e no máximo uma resposta. Na mesma conversa, simule P1 verificado, prévia D1 versão 1 corrigida para 2 e confirmação antiga recusada. Duas confirmações válidas da versão 2 devem retornar o mesmo resultado, com uma criação. Após aceite humano, uma resposta automática pendente deve ser suprimida. Repita o teste em E2 sem acesso aos dados de E1.

## Integração entre worktrees

A cópia central em C:/Apps/iahub/docs é mantida pelo Codex. As demais pastas recebem uma fotografia da versão inicial. Elas não sincronizam automaticamente. Cada frente mantém apenas seu diário na própria pasta. Para pedir mudança, registre operação, exemplo sanitizado, motivo, impacto e consumidor no diário local. Codex compara versões, compatibiliza contratos e atualiza cópias de referência após conferir alterações locais. Não sobrescreva diários ativos.

Ordem sugerida de integração — contrato e exemplos, adaptadores do canal e identidade, orquestração, operações SE e humano, interface e regressões. O Codex confere os diffs com os autores e atualiza o painel central. Em commits autorizados, selecione apenas arquivos da frente. Não use inclusão indiscriminada das cópias locais. Homologação, pacote, push e produção dependem de autorização própria.
