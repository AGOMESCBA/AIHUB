# Jaade | Codex • Cadastros, SoftExpert, Radar e integração final

Diário de trabalho exclusivo de Codex. Caminho oficial nesta máquina — `C:/Apps/iahub/docs/continuidade-jaade-codex.md`.
Base inicial em 16/12/2026 — `feature/ia-talk`, HEAD `eb237ed1`. Contrato v1 proposto. Nenhuma entrega técnica atestada nesta organização.

## Retomar na integração F02 e F04

### 18/12 · Conversa contextual e confirmação segura

O consumidor reúne relatos em partes e retoma o rascunho validado com até quatro trocas protegidas. Antes da validação, os fragmentos ficam em memória. A interpretação opcional por empresa (`iatalk.jaade.interpretacao`, desligada por padrão) só classifica mensagens ambíguas. A confirmação permanece explícita. Reproduzido e corrigido o registro indevido com “não pode abrir ainda”. Pedido de atendente usa a transferência existente.

Simulação local com TDN e agendamentos bloqueados. Passaram 99/99 testes jaade-* e 34/34 de número compartilhado e parâmetros. Sem provedor real ou publicação.

Complemento autorizado em 18/12. Migração 116, abertura manual com prévia e automática no mesmo ciclo do PA, anexo TXT protegido, conferência de IDPROCESS e aviso no Talk. Usar a chave geral de abertura e revisar a opção WhatsApp já existente antes de publicar. Automático requer modo publicar, ciclo ativo, vínculo e oferta de fila antes da confirmação. A opção não importa solicitações anteriores. Registros anteriores sem vínculo opaco permanecem para consulta. Falha no aviso não cria outro workflow. Se o responsável mudar, a equipe deve revisar o aviso. Para suspender a abertura automática, desligar a opção WhatsApp no Agendamento. Homologar o formulário, a classificação, o anexo e a entrega em número controlado antes do uso real.

### 18/12 · Parecer local após RC1–RC4 e P-INT1

Correções aceitas nos cenários simulados com contingência positiva. Candidata apta à preparação de um commit revisado, sem liberação para pacote ou ativação neste estado. Base principal, TDN e agendamentos bloqueados. Sem WhatsApp real, produção ou escrita no SoftExpert.

- P-INT1 incorporado, hash do orquestrador igual nas duas pastas. Teste integrado sem TODO. IA Service, node --test --test-concurrency=1 tests/jaade-*.test.js, 95/95, saída 0. IA Command compartilhado e parâmetros 34/34. IA Talk teve uma falha no arquivo p1-midia-simulado na execução com paralelismo padrão, sem causa determinada. Isolado 4/4 e conjunto com --test-concurrency=4 599/599. Logs em tmp/aud-rc34-svc.log e tmp/rc-jaade-{command2,talk2,midia,talk4}.log.
- RC1 e RC2 reproduzidos com setor de destino inexistente e senha fictícia. Sem promessa e sem senha no histórico da automação. Com contingência de cinco minutos, após avançar o relógio em seis a conversa foi à fila. Com zero, ficou fora da fila. Logs tmp/aud-rc12-final.log e tmp/aud-rc12-zero.log. Não ativar com prazo zero. Verificar setor humano válido, fila supervisionada, prazo positivo e acesso do analista antes do piloto. Sem aviso de transferência nesta versão. O webhook leva o original até a entrega e o atendimento humano comum mantém o comportamento anterior.
- RC3 e RC4 aprovados em Playwright com APIs simuladas, incluindo erro HTTP 400 na troca de fonte e resposta de detalhe atrasada. Sem retorno dos dados da fonte anterior. Evidências em tmp/aud-rc34-ui.log e tmp/aud-rc34/. A validação da tela com a conta do piloto permanece na homologação.
- A guarda busca-relacionados-worker.test.js falhou por dependências fora do índice (tmp/aud-rc-guarda.log). Conferir seleção completa e diffs antes de qualquer commit autorizado, incluindo arquivos novos de ambos os sistemas e excluindo alterações paralelas alheias. A guarda usa git ls-files e pode ser repetida após inclusão no índice. Validar também o conteúdo do HEAD, pois é a origem do pacote. Não repetir a suíte completa do Service como se tivesse sido executada nesta auditoria. Claude reportou 1036/1040, três TODO e a guarda.

### 17/12 · Auditoria da candidata integrada Piloto 1.0 — não liberar

Na principal, index.js registra o webhook e inicia jaade-talk-execucao. Rodei em sequência, TDN e agendamentos bloqueados, sem número real. IA Talk tests/*.test.js 599/599, IA Command talk-compartilhado e parametros-empresa 34/34. No Service, node --test --test-concurrency=1 tests/jaade-*.test.js tests/etapa3d1-fechamento-pesquisa-investigativa.test.js tests/noticias-coleta.test.js, 175 aprovados em 176, P-INT1 TODO com rejeição assíncrona e código de saída 1. Logs tmp/rc-jaade-{talk,command,service}.log. Não é a suíte inteira do Service. Nenhum commit ou ativação.

- **Claude · RC1 — transferência sem contingência.** Em memória usei a preparação do jaade-piloto-integrado.test.js, duas chaves ligadas, contingencia(5), PILOTO2, relato, dois e-mails desconhecidos, 123456, setor_humano='setor_inexistente' e 654321. Antecipei prazo das tentativas pendentes, retomarSvc até falha e soltarAutomacoesIndisponiveis após seis minutos. A promessa de encaminhamento foi aceita, o evento terminou em falha, zero devoluções e naFila=false. A consulta _semEntregaAlem no Talk considera qualquer resposta posterior como atendimento. Registrar decisão pendente e garantir retorno seguro à fila quando o destino falhar, inclusive após reinício, sem depender de nova mensagem. Não prometer transferência sem aceite. Testar setor removido, escopo revogado e falha temporária sem duplicar. Log tmp/rc-jaade-contingencia.log.
- **Claude · RC2 — proteção no Talk.** O mesmo ensaio encontrou a senha fictícia em conversa_itens.texto no Talk antes do Service. Preservar o escopo da automação piloto e proteger o histórico, inclusive na passagem para humanos. Validar API, histórico e registros de diagnóstico sem prejudicar o IA Command ou conversas comuns. A aprovação P2.2 era do Service e do orquestrador. Não usar credenciais reais.
- **Antigravity · P-INT1.** Tratar a promessa derivada de finally em jaade-conversa/orquestrador.js, preservando o erro original para o consumidor e a limpeza da fila. Claude remove o TODO no teste integrado ao incorporar a correção. Exigir saída zero inclusive em falha simulada de banco.
- **Antigravity · RC3 — troca de fonte.** Em Playwright, com duas linhas na fonte 1, selecionei fonte 2 com resposta HTTP 400. Duas linhas anteriores continuaram visíveis (AUD_FONTE 2 2). Invalidar grade, detalhe, contagem e ações ao trocar empresa/fonte, inclusive sob erro, atraso e retorno à aba. Não houve demonstração de acesso indevido pela API. Em jaade-solicitacoes.js, não deduzir validação atual de id/cddepartment, última interação de atualizado ou confirmação pendente de estado cancelado/expirado. Usar apenas fatos explícitos.
- **Antigravity · RC4 — evidência visual.** O validar-jw-ui.cjs usa APIs simuladas. O mock de importações devolve objeto onde a página espera array. As capturas exibem “impState.rows is not iterable” apesar de zero erros JS reportados. Repeti com [] em memória e o aviso desapareceu, RC3 persistiu. Falhar o teste diante de erro global visível, refazer capturas e verificar o contrato real do detalhe. Logs tmp/rc-jaade-ui.log e tmp/rc-jaade-ui2.log.

Reauditar na mesma principal, preservando alterações concorrentes. Confirmar reversão, ausência de duplicidade após reinício e versionamento antes do pacote. Piloto, ativação e publicação dependem de autorização específica.

### 17/12 · Piloto 1.0 — encerramento da P2.2 e passagem da interface

P2.2 A–E aprovada sem ressalvas nos cenários auditados localmente. Com TDN e agendamentos bloqueados, node --test --test-concurrency=1 em jaade-conversa*.test.js 39/39, jaade-credenciais, jaade-talk-receptor e jaade-reinicio 40/40 com JAADE_MODULO_TESTE apontando para o orquestrador do Antigravity. Os seis ensaios independentes da auditoria anterior passaram 6/6. Saídas 0, tmp/piloto1-aud-ag.log, tmp/piloto1-aud-svc.log e tmp/piloto1-aud-6.log. Reapliquei diretamente os 23 exemplos compartilhados, verificando presença, ausência e idempotência. Aprovados 23/23 em cada filtro isolado e 23/23 na sequência Service → conversa → Service. O teste da barra agora exige ausência de FIMDEF.

**Interface, proposta de coordenação.** A base atual está em C:/Apps/iahub/apps/IA Service/frontend, sem commit. Prefixos SHA-256 observados em base-historica.html 13E900D64854, js/jaade-solicitacoes.js CE7FFEEDE190 e css/jaade-solicitacoes.css 505FFC1EBB87. As outras duas worktrees continham HTML antigo 9BF052EE4173 e nenhum dos dois arquivos específicos. Claude deve conferir novamente e confirmar a reserva exclusiva da interface da Jaade para Antigravity antes de editar. Preferir trabalhar sobre a base atual se a pasta estiver autorizada, com mudanças pontuais no HTML compartilhado. Caso contrário, sincronizar a base com Claude e devolver somente as diferenças da interface. Nunca substituir o HTML inteiro na principal. Preservar demais abas e alterações paralelas.

Começar com o contrato disponível. Canal existe no detalhe. Atualizado não comprova última interação e resposta preparada não comprova entrega. Omitir campos sem evidência ou sinalizar indisponibilidade. Claude mantém a integração e o contrato do backend. Ainda não localizei chamada permanente a criarConsumidor no backend principal. A homologação de interface, ativação, contingência, reversão e preparação do pacote seguem independentes do aceite da P2.2. Sem alteração de produto ou publicação nesta auditoria.

### 17/12 · Reauditoria D/E — resta alinhar o filtro isolado do Antigravity

Executei com TDN e agendamentos bloqueados e JAADE_MODULO_TESTE na worktree do Antigravity. Node --test --test-concurrency=1 em jaade-conversa*.test.js 38/38 e jaade-credenciais, jaade-talk-receptor e jaade-reinicio 40/40. Os seis ensaios adicionais da auditoria anterior passaram 6/6, todos com saída 0. Logs em tmp/p22-de-ag.log, tmp/p22-de-svc.log e tmp/p22-de-6.log. P2.2-E aprovado e P2.2-D aprovado no Service e no fluxo integrado local.

**Antigravity — D continua pendente no filtro isolado.** Apliquei os 23 exemplos de apps/IA Service/tests/fixtures/jaade-credenciais-exemplos.json da principal a cada filtro e à sequência Service → conversa → Service. Verifiquei fora, fica e idempotência. O Service e a sequência passaram 23/23. sanearTextoLivre isolada passou 21/23. Para senha: abc|FIMDEF sobrou |FIMDEF. Para senha: "abc"DEFCOLADO sobrou DEFCOLADO. Em jaade-conversa-piloto-local.test.js linha 534 o teste exige FIMDEF, contrariando a regra compartilhada. Corrigir essa asserção e a regra em rascunho.js, executar a mesma matriz isoladamente. Não duplicar a fonte de exemplos nem usar caminho absoluto de máquina no produto. Critério de auditoria aceito para texto ambíguo — ocultar o trecho colado ao segredo e preservar campos separados por espaços, inclusive ControleFinal. A perda do rótulo NF ou de ControleXYZ colado ao segredo no relato sintético é esperada. Não alterar P2.2-E.

**Claude — preparação de pacote.** A guarda de versionamento detectou dependências reais ainda fora do Git, entre elas jaade-protecao.js, jaade-talk-fila.js e jaade-talk-contatos.js. Conferir arquivos novos, exemplos e integração antes de eventual commit autorizado. As outras duas falhas anteriores são incompatibilidades com o bloqueio local de TDN. technical-research-service.js descarta URLs TDN antes do fetch simulado e noticias-busca-fontes-service.js gera duas consultas com o bloqueio ativo. Experimentos apenas em memória, sem desativar bloqueios, com host de teste alternativo no etapa3d1 e expectativa de duas consultas sem TDN na curadoria, ambos saída 0. Ajustar os testes respeitando os dois modos, preservar os bloqueios e repetir a suíte geral original após correções. Não contabilizar experimentos como aprovação da suíte. Nenhuma edição de produto, ativação ou publicação.

### 17/12 · Auditoria conjunta após A/B/C — piloto bloqueado

Casos originais A/B/C aprovados localmente nas duas bases reunidas por JAADE_MODULO_TESTE. TDN e agendamentos bloqueados. Node --test --test-concurrency=1, conversa 37/37 e IA Service (credenciais, receptor e reinício) 20/20, saídas 0. A suíte geral do Service com concorrência 4 retornou 1, com 964 testes, 958 aprovados, 3 TODO e 3 falhas (versionamento dos arquivos necessários ao pacote, etapa3d1-fechamento-pesquisa-investigativa e curadoria de noticias-coleta). A causa das duas últimas não foi isolada nesta auditoria. Conferir antes do pacote. Logs em tmp/p22-rev-ag.log, tmp/p22-rev-svc.log e tmp/p22-rev-completa.log.

Adicionei em memória seis variações ao ensaio de tests/jaade-credenciais.test.js com o orquestrador real do Antigravity e banco de teste. Saída 1, duas aprovações e quatro falhas, tmp/p22-auditor-6.log. Para reproduzir, em testes independentes usar conversar(OrquestradorJaade, RELATO + ' | ' + caso + ' | ControleFinal'). Após reinício e confirmação, conferir dados.relato, historico[].texto, respostas, apiDoAnalista() e bancoInteiro(). ControleFinal deve permanecer. Passaram senha com vírgula e NF de 44 dígitos sem prefixo.

- **P2.2-D · Claude, bloqueante.** Com senha: [FIMABC] o valor permaneceu em histórico, API e conteúdo decifrado do banco de teste. Com senha: abc|FIMDEF o sufixo permaneceu também no relato e na resposta. Revisar em jaade-protecao.js a exceção genérica para colchete inicial e o corte na barra vertical. Distinguir marcas conhecidas de valores reais, manter idempotência e delimitar campos de forma inequívoca. Em texto ambíguo não devolver o possível segredo. Testar também registros antigos na leitura e o cenário de campos contíguos no RELATO atual.
- **P2.2-E · Antigravity, com teste integrado pelo Claude.** A chave NFe seguida imediatamente de 44 algarismos 3 e depois da palavra rejeitada e a expressão senha expirada no login ficaram no histórico, mas o identificador fiscal e a expressão senha expirada sumiram do relato e das respostas. Alinhar sanearTextoLivre em rascunho.js aos casos de negócio de jaade-protecao.js. Preservar informação fiscal e descrição de falha sem voltar a exibir credenciais. Testar também token expirado e código de erro 500.

As duas frentes devem compartilhar os mesmos exemplos de entrada e saída e testar os filtros em sequência. Não aprovar o piloto antes da nova auditoria integrada. Sem edição de código de produto, publicação ou uso de WhatsApp real.

### 17/12 · Reauditoria P2.2 — pendente de correção

Os exemplos originais passaram. Executei node --test --test-concurrency=1 "tests/jaade-conversa*.test.js" na frente Antigravity, 36/36, saída 0. A prova adicional em memória sobre o teste “F02 e F04 com o orquestrador” de jaade-talk-receptor.test.js, com JAADE_MODULO_TESTE apontando para a frente Antigravity, chegou ao protocolo local após reinício. O sucesso funcional não validou a proteção. Evidências locais em tmp/auditoria-p22-conversa.log e tmp/auditoria-p22-integrada3.log. Somente dados fictícios.

Para reproduzir, acrescentar ao relato inicial, separados por barras verticais, 44 letras X consecutivas, api_key: FICTICIO-ABC, NF seguida de 44 algarismos 1 e da palavra rejeitada, senha: abcd,TESTEFIM e ControleXYZ. Conferir respostas, dados.relato e historico[].texto de consultar após confirmação. ControleXYZ deve permanecer. Uma variante com endereço de e-mail na mensagem inicial não chegou ao rascunho no ensaio de identificação, investigar separadamente antes de concluir a causa.

- **P2.2-A · Antigravity e Claude, bloqueante.** TESTEFIM sobreviveu na resposta, relato e histórico. Em jaade-conversa/rascunho.js e jaade-solicitacoes.js, revisar os limites de credenciais explícitas, inclusive vírgula e ponto e vírgula internos. Na função isolada testar ainda PIN curto, senha entre aspas com mais de 128 caracteres e valor com sufixo após 256 caracteres. Não deixar fragmentos. Revalidar idempotência.
- **P2.2-B · Claude, bloqueante.** O token de 44 letras e a api_key ficaram no histórico consultado embora ausentes da prévia. Conferir jaade-talk-consumidor.js, jaade-solicitacoes.js (protegerRelato e registrar) e a leitura pelo detalhe. Alinhar o tratamento com Antigravity antes de gravar e exibir. Adicionar regressão integrada que falhe se uma credencial persistir em qualquer representação. Verificar também a identificação quando o relato contém e-mail.
- **P2.2-C · Antigravity.** A chave numérica de 44 posições sumiu do relato e da prévia quando seguida de “rejeitada”. A expressão que busca letras em rascunho.js alcança palavras posteriores. Restringir a verificação ao próprio token. Cobrir chave no início, meio e fim, NF curta e protocolos.

Reauditar A, B e C na mesma base antes de liberar o piloto. Nenhum envio real ou alteração de código nesta auditoria.

### 17/12 · Passagem para auditoria independente

Por decisão do usuário, Codex passa a validar e auditar. A divisão atual está no painel geral. Instruções anteriores de implementação pelo Codex são históricas.

**Aceite local.** C10.1 aprovado nos limites de 50 e 51, lista vazia e conteúdo misto ou malformado. P2.1 aprovado na segunda sanitização e na retomada, preservando NF 987654 e protegendo o código. Executados com node --test --test-concurrency=1, J1–J10 112/112, jaade-conversa 35/35 e seleção IA Service e auxiliares 146/146. Logs temporários em tmp/auditoria-transicao-0.log, tmp/auditoria-transicao-1.log e tmp/jaade-17-piloto.log. Ensaio adicional local 1/1 em tmp/piloto-3-frentes.log, com identidade simulada, webhook duplicado, retomada, protocolo JA, quatro aceites 202 com item e recusa 409 após revogar contato. Aceite HTTP não comprova entrega no celular.

**P2.2 para Antigravity.** Em jaade-conversa/rascunho.js, sanearTextoLivre isolada deixa parte de senha com símbolos, token longo ou valor com espaços entre aspas. Testar entradas fictícias como senha: abcd!efgh, token de 44 letras e senha: "segredo ficticio". Cobrir sanitização repetida, prévia, restauração e registro. protegerRelato do IA Service cobriu esses três casos antes do orquestrador no caminho examinado. Não foi constatada exposição em produção.

**Base a incorporar pelo Claude.** Conferir diferenças e arquivos novos nas três worktrees antes de integrar. A principal C:/Apps/iahub contém trabalho ainda sem commit, inclusive alterações paralelas do Radar de e-mail. Preservar essas mudanças. Em apps/IA Service/backend, seguir routes/jaade-talk-webhook.js (registro antes do JSON no index.js da raiz), services/jaade-talk-fila.js, jaade-talk-contatos.js, radar-email-service.js, jaade-talk-consumidor.js, jaade-solicitacoes.js e iatalk-envio-service.js na pasta services. Ver migrações 110/111 e parâmetros por empresa iatalk.jaade.ativo, .aplicacao, .segredo e iatalk.envio.canal e .token. Não copiar segredos.

**Integração pendente.** criarConsumidor recebe OrquestradorJaade, entregar, registrarDecisao e registroLocal habilitado no ensaio. Falta composição permanente com criarTransporteJaade, desligada por padrão. Garantir alternativa humana para identidade inconclusiva e falta de resposta após 202, reentrega sem duplicação e reversão. Validar precedência do IA Command nas três empresas, isolamento e revogação em versão reunida. Apenas registro local. Na futura abertura, MATRILOGADO e CDUSAT começam com a matrícula do solicitante, preservando zeros. Não sobrescrever esses campos em atividades posteriores.

**Interface para Antigravity.** Partir da versão reconciliada com Claude em apps/IA Service/frontend/base-historica.html, js/jaade-solicitacoes.js e css/jaade-solicitacoes.css. Consultar radar-email-routes, listagem /:fonte/solicitacoes-whatsapp e detalhe /:id, hoje administrativos. Preservar permissões. F09 permanece desligada, NOT5–NOT11 e F09.3 depois do piloto. Nenhuma ativação, migração em produção, publicação ou escrita no SE nesta passagem.

### 17/12 · Integração das três frentes em simulação

Confirmado pelo usuário que MATRILOGADO e CDUSAT começam com a matrícula do solicitante. ADUSER.IDUSER conforme a análise de leitura do Radar. A prévia local preserva zeros, mostra os dois campos nos detalhes e não grava no SE. A regra de alteração durante o workflow consta do contrato.

Testes em processos isolados, TDN e agendamentos bloqueados, provedor simulado. Node --test --test-concurrency=1 na worktree do Claude, J1–J10 109/109. Na do Antigravity jaade-conversa*.test.js 34/34. Na principal talk-compartilhado.test.js 24/24 e oito suítes do IA Service e parâmetros com jaade-reinicio.test.js e JAADE_MODULO_TESTE definido, 146/146. Saída 0 em tmp/rev-final-0.log, tmp/rev-final-1.log, tmp/rev-final-2.log e tmp/jaade-17-piloto.log. Playwright com página completa e perfis simulados em 1440 e 390 px mostrou ambos os campos com zeros, tmp/jaade-tela-503.log. A suíte completa de 595 do Talk foi informada por Claude, sem repetição integral pelo Codex.

Ensaio integrado avulso sobre a preparação J2, bancos em memória, aplicação local autorizada, lista com um contato e outro fora, repetição de mensagem e de webhook assinado, e-mail e código simulados, consumidor recriado antes do “sim”, orquestrador do Antigravity, envio pelo transporte do Service à API local do Talk. Inicialmente o relato protegido sofreu nova alteração no restauro, invalidando a confirmação. O Service agora usa marca estável antes da conversa e no histórico. Após a correção houve protocolo local, NF preservada e código protegido. Quatro respostas aceitas com 202 e item.id. Remoção da lista bloqueou a próxima resposta com 409. Saída 0 em tmp/piloto-3-frentes.log. Outro ensaio sobre J8 com recebimento todos e lista do setor contendo PILOTO e AUTORIZADO confirmou que a consulta ERP permaneceu no Command, o piloto gerou um evento e o terceiro cliente ficou no Talk sem automação. Saída 0 em tmp/piloto-erp-setor.log.

- C10.1 Claude. Em contatoAutorizado com número sintético válido, a função retornou true para lista contendo o número e uma string inválida, para uma string com letras antes do número e para 51 entradas. Rejeitar configuração inteira nessas condições. A lista deve ser validada antes da normalização permissiva de telefones. Não mexer na regra compartilhada de nono dígito. Repetir testes na entrada, saída e reentrega.
- P2.1 Antigravity. O teste isolado com “NF 987654 codigo 543210” confirmou que aplicar sanearTextoLivre duas vezes produz textos diferentes. Usar marca estável e cobrir exportação, restauração e confirmação. P1 e P3 passaram nos casos da auditoria.

As pastas ainda estão separadas. A integração acima é um teste em memória. Antes de publicar falta revisar os ajustes, unir as versões sem perder o trabalho paralelo do Radar, ligar o consumidor de forma controlada, testar indisponibilidade após aceite do webhook, transferência humana, ativação e retorno. F09 e gravação no SE continuam fora do piloto.

### 17/12 · Verificação de cliente, reinício em disco e página completa

Na pasta principal, jaade-talk-contatos.js aceita também “email | nome cadastrado da empresa”. A consulta parametrizada restringe o departamento padrão e revalida nome e e-mail antes de enviar o código. Não exibir a relação de clientes ao contato. Mesmo nome e e-mail em mais de uma fonte continuam sem escolha automática. A resposta orienta procurar a equipe. A transferência humana efetiva depende da integração com o Talk.

Testes locais com IA_SERVICE_BLOQUEAR_TDN=1, IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1 e JAADE_MODULO_TESTE apontando apenas nos testes para a pasta jaade-conversa do Antigravity. Em apps/IA Service, node --test --test-concurrency=1 tests/jaade-talk-receptor.test.js tests/jaade-reinicio.test.js passou 14/14 sem pular casos, saída 0, tmp/jaade-reinicio.log. O novo teste abre SQLite temporário em quatro processos Node sucessivos. Valida rascunho, confirmação, falha de resposta, reentrega com mesma chave e protocolo e descarte da entrada pendente quando o humano assume. Verifica integridade e ausência do relato aberto no arquivo. Não simula queda abrupta no meio de uma transação.

Página completa jaade-primeiro-atendimento.html com JavaScript real de autenticação e respostas de sessão e APIs fictícias em Chromium a 1440 e 390 px. Administrador abriu detalhes e voltou à grade. Perfil comum com acesso à Base Histórica não recebeu a aba nem fez consultas. Corrigido uso de tbody inexistente no tratamento de falhas de carregarJadePa e rejeitado painel sem configuração válida. Testes com JSON inválido para o painel e HTTP 503 injetado no fetch após abertura, saída 0 em tmp/jaade-tela-erro.log e tmp/jaade-tela-503.log. A primeira simulação de 503 por interceptação de rede ficou pendente e foi interrompida. Ainda falta conferir no shell autenticado da versão reunida, com autorização real, proteção do setor e contingência humana. Não houve alteração nas outras worktrees ou em produção.

### 17/12 · Auditoria de retomada e autorização para a lista por setor

Usuário autorizou explicitamente o Claude a implementar na worktree dele a lista por setor da automação piloto, sem migração e desligada por padrão. Lista vazia impede automação, preservando o atendimento usual. Ver instruções de revogação e testes em prompt-jaade-claude.txt. Não colocar um canal já utilizado por clientes em modo global de teste. Pendente avaliar contingência humana quando o IA Service fica indisponível com webhook ainda autorizado.

Codex conferiu o caminho _handleMessage em apps/IA Command/modules/whatsapp/service.js. O ramo não autorizado retorna antes do uso de msg.body na consulta e do registro da mensagem. A decisão em talk-compartilhado.js armazena identificadores, dono, momento e indicador de autorização. Há registro do número em parte dos logs. Essa inspeção não garante ausência de conteúdo em componentes externos ao fluxo. Nenhuma edição no Command.

O consumidor com registroLocal explícito agora injeta abrirChamado exclusivamente local, recupera o rascunho criptografado após revalidar o contato e confere versão, empresa, fonte, aplicação, canal, contato, responsável e solicitante. A consulta separa expiração de cancelamento. O replay da confirmação já gravada recupera a resposta local sem recriar solicitação. Não carregar a pasta externa em produção. A composição de execução permanece desligada.

**Pendências para Antigravity** — ensaio direto com novo OrquestradorJaade, evento de abertura e exportarEstadoConversa. Reproduzir também fora do consumidor.

- P1. Em restaurarEstadoConversa, testar cópias do estado com versaoSchema 2, fonte ausente, aplicacao ausente ou responsavelVersao 4 quando esperado 1. Os quatro foram aceitos indevidamente. Exigir versão suportada, presença e igualdade dos campos do escopo e da versão. O consumidor do Service já bloqueia esses casos antes de restaurar.
- P2. O relato sintético “Erro no Protheus em producao solicitante ficticio teste@example.invalid codigo 543210” reaparece com e-mail e código na exportação. Sanear conteúdo livre antes de montar a prévia e o estado, incluindo dadosConhecidos e rascunho.dados. Tratar credenciais identificadas sem apagar números legítimos de documentos. Distinguir do código isolado de seis dígitos já tratado pelo Talk. Não assumir que remover campos estruturados saneia um relato.
- P3. Oferecer prévia explícita de solicitação local, sem prometer abertura no SE. Hoje o consumidor ajusta o texto da pergunta inicial. Confirmar que toda correção e retomada usa a mesma linguagem. Não mudar o formato de sucesso acordado.

Evidências com TDN e agendamentos bloqueados, provedores e cadastros simulados, banco em memória, saída 0. Node --test --test-concurrency=1 J1 a J9 do Talk 98/98 (tmp/revisao17-0.log), jaade-conversa*.test.js 33/33 (tmp/revisao17-1.log), sete suítes do Service e parâmetros 140/140 com JAADE_MODULO_TESTE apontando para a worktree do Antigravity (tmp/jaade-integracao17.log). Testes de reinicialização recriaram o consumidor com o mesmo banco em memória. Não cobrem encerramento do processo com banco em disco. Duas solicitações em uma conversa geraram protocolos distintos. A falha de resposta com nova tentativa conservou o mesmo protocolo. Pendente montagem das três frentes em uma versão isolada, reinício completo, autorização da tela, atendimento de identidade ambígua, reversão e piloto publicado. Nada enviado ou publicado.

### 17/12 · Piloto local F02 e F04 — implementação parcial e divisão das frentes

Worktree principal 52a1bb39 com alterações locais. Migração aditiva 111 cria jaade_solicitacoes. O consumidor aceita registroLocal explicitamente e mantém a opção desligada por padrão. A composição do consumidor com o canal em execução continua pendente. O serviço jaade-solicitacoes.js reconsulta o vínculo e valida responsável, versão e conteúdo antes de confirmar. Registra relato e respostas preparadas em conteúdo criptografado, sem copiar as mensagens de verificação. Protocolo JA somente na confirmação. Sem cliente de escrita do SE. Consulta na aba Solicitações WhatsApp com escopo de administrador do Radar, por empresa e fonte, listagem e detalhe. Permissão específica de analistas pendente.

O adaptador provisório usa o retorno validado do orquestrador atual (proximoPasso abertura_desabilitada_aguardando_f04). Substituir pelo contrato explícito de confirmação local com Antigravity antes do piloto. A sessão em memória não restaura automaticamente o rascunho após reinício. Validar nova solicitação na mesma conversa, desistência, reinício durante entrega e reconciliação de resposta. Na identificação ambígua o cliente recebe orientação, sem escolha automática nem encaminhamento humano efetivo ainda. Falta habilitação seletiva, integração de execução, testes de recuperação e verificação publicada com autorização.

Evidências com dados sintéticos. IA_SERVICE_BLOQUEAR_TDN e IAHUB_JOBS_DESABILITAR_AGENDAMENTOS em 1, JAADE_MODULO_TESTE apontando para a pasta jaade-conversa da frente Antigravity apenas no processo de teste. node --test --test-concurrency=1 para jaade-talk-receptor, radar-email, radar-log, jade-pa, softexpert-contrato, noticias-iatalk e parametros-empresa passou 139/139. Após ampliar o teste da API, repetido jaade-talk-receptor 13/13, incluindo perfil sem permissão e outra empresa (tmp/jaade-local.log). node --test "apps/IA Command/tests/talk-compartilhado.test.js" passou 24/24 nas três empresas simuladas (tmp/jaade-compartilhado.log). Saída 0. Ensaio isolado Chromium/Playwright da seção com dados fictícios em 1440 e 390 px, agrupamento, tela cheia, Esc, detalhe e retorno passou (tmp/jaade-whats-ui.log). Ainda falta testar dentro do shell autenticado integrado. Nenhuma execução real, publicação ou mudança nas pastas das outras frentes.

### 17/12 · Revisão das três frentes e aceite local de C7.1–C7.5

Claude em eb237ed1 com mudanças locais. Revistos controles de despacho e executados os arquivos J1 a J7 da pasta tests do IA Talk por node --test --test-concurrency=1 com NODE_PATH da principal, provedor simulado, TDN e agendamentos bloqueados. Saída 0, 83/83, incluindo as 16 regressões J7 (tmp/auditoria-j7-codex.log). Aceite limitado à simulação. Claude informa 569/569 na suíte completa. Falta validar a citação no aparelho e tratar notificação à automação e início da intermediação na transferência em lote. Antigravity permanece na sexta auditoria, NOT5–NOT11 e F09.3 pendentes.

Proposta para decisão do responsável, sem ativação. Antecipar um teste técnico restrito após integrar F01–F03 e a parte local da F04.2, com verificações de F04.3 sobre reinício e duplicidade. Preservar histórico no Talk. No IA Service, persistir rascunho e solicitação confirmada ligada à conversa, com protocolo local único e consulta após reinício. A fila descarta o envelope processado e a sessão atual está em memória. Excluir códigos de verificação do registro de negócio. Usar somente contatos de teste autorizados, gravação local e saída SE bloqueada. O piloto formal segue na F10.3.

Recomendação em avaliação. Responder e gravar imediatamente. No modo manual, aguardar Integrar SE. No automático, disparar após confirmação com fila persistente. Usar o agendamento da Jaade para recuperar pendências e reconciliar resultados incertos antes de repetir. Hoje o botão do Radar só mostra prévia. Sem decisão de implementação ou alteração em produção.

### 16/12 · Sexta auditoria do Antigravity — B5, NOT1–NOT4 e F09.2

B5 aceito em simulação. Os casos originais de NOT1–NOT4 passaram, inclusive a janela vazia e o isolamento do planejador com empresas informadas. O cancelamento com habilitada false antes de processar também passou. F09.1 e F09.2 seguem em validação pelos casos abaixo. Nenhuma mensagem real, alteração na outra pasta ou ativação.

Na pasta IA Service do Antigravity, NODE_PATH da principal, TDN e agendamentos bloqueados. node --test --test-concurrency=1 tests/jaade-conversa*.test.js passou 31/31, saída 0 em tmp/auditoria-f092.log. Ensaios adicionais avulsos em memória registrados em tmp/auditoria-extra-f092.log e tmp/auditoria-extra2-f092.log. Saída 0 dos coletores significa reprodução, não aprovação dos casos.

Base para regressões em backend/services/jaade-conversa/notificacoes.js — criar um gerenciador por cenário com relógio fixo em 16/12/2026 14h UTC, adaptador local que conta chamadas e devolve sucesso e M1, M2 em sequência. Política ativa E1. Evento chamado.posicionamento_publico da origem SE, empresa E1, contato P1, conversa V1, autorizado true. Usar eventos 1 e 2 com chamados SE-1 e SE-2, notificações N1 e N2.

1. **NOT5 — Autorização.** criarPoliticaNotificacao converte a string "false" em ativa. Evento sem empresa herdou E1. Contato sem autorização explícita também foi enfileirado. Exigir booleano verdadeiro, empresa e origem validadas, autorização positiva do destinatário para o chamado. Revalidar em cada tentativa com dados confiáveis. Incluir revogação do contato entre tentativas.
2. **NOT6 — Data inválida.** em igual a "invalida" com janela quarta-feira 08h–18h America/Manaus produziu data_invalida_bloqueada, mas processarProximo enviou SE-1. Sem janela também entrou na fila. Distinguir dado inválido de horário válido fora da janela. Nunca liberar data inválida só porque o relógio avançou.
3. **NOT7 — Separação da fila por empresa.** Enfileirar E1 e processar com política ativa E2 chamou o adaptador para E1. Restringir seleção antes de qualquer mudança de estado, envio ou escalonamento. Uma política E2 inativa também não deve cancelar E1.
4. **NOT8 — Concorrência.** Promise.all com duas chamadas a processarProximo para um único aviso chamou o adaptador duas vezes. Reservar o item antes do primeiro await, garantir uma tentativa e uma transição por vez. Manter chave estável nas repetições legítimas.
5. **NOT9 — Colisão de identificadores.** Enfileirar SE-1 e SE-2 ambos com N1. Após o primeiro envio, a citação M1 apontou para SE-2. Impedir sobrescrita e rejeitar conflito. Isolar rastreio e índices por empresa, origem e canal/aplicação. Testar ainda IDs iguais em empresas distintas e duas origens com o mesmo evento.
6. **NOT10 — Resposta ambígua ou prematura.** N1 foi aceito antes de qualquer envio. Após dois envios distintos, N1 junto com M2 escolheu SE-1. Exigir envio comprovado, vínculo autorizado e concordância de todas as referências apresentadas. Sem vínculo inequívoco, pedir seleção segura e nunca abrir chamado automaticamente. Cobrir cancelamento, expiração e aviso antigo em F09.3.
7. **NOT11 — Aceite e entrega.** Adaptador local retornou sucesso true, status 202 e item.id item_talk. O estado virou entregue e a citação item_talk não foi encontrada. Separar aceite na fila de confirmação de entrega. Mapear o identificador do item do Talk para mensagemCitada.item_id com direção válida, sem confundir com ID do provedor. Testar falha posterior ao aceite sem reenvio indevido.

Antigravity deve corrigir NOT5–NOT11 com regressões e seguir em F09.3 apenas em simulação. A fila em memória não comprova retomada após reinício. A integração definitiva deverá usar os mecanismos existentes. Claude mantém C7.1–C7.5 e Codex mantém F02/F04.

### 16/12 · Quinta auditoria, Claude F07 em validação

F07 implementada em simulação, sem aceite para o número de teste. Na pasta de testes do IA Talk do Claude, NODE_PATH apontando para node_modules da principal, provedor simulado, TDN e agendamentos bloqueados. Execução node --test --test-concurrency=1 dos seis arquivos J1 a J6 com saída 0, 67/67, tmp/auditoria-j6.log. Claude informou 553/553 na suíte completa. Codex repetiu o subconjunto Jaade.

Ensaio adicional avulso com a preparação de tests/j6-intermediacao-jaade.test.js, SQLite em memória e supervisor falso. Ativar intermediacaoNoSuporte(true), receber “Relato” de A e B, assumir ambos como Rafael e despachar. Guardar o aviso inicial e o primeiro relato encaminhado de A. Zerar envios entre cenários. O ensaio mediu quantidades, sem asserção de aceite. Saída 0 do coletor em tmp/auditoria-extra-j6.log, cinco resultados inadequados. Claude deve incorporar estes casos como testes automáticos na própria worktree.

- C7.1 — Citar o aviso de início de A com “Observação da equipe”. Saiu 1 mensagem para A. Em servico.js, distinguir intermediacao.tipo inicio de mensagem do cliente. Avisos de início e de transferência nunca autorizam resposta externa. Esperado zero envios ao cliente.
- C7.2 — Citar o relato encaminhado de A digitando # seguido do código curto de B e “: texto para B”. Recebido por A uma vez e por B zero. Em intermediacao.js e servico.js bloquear marcador malformado ou divergente antes de aceitar a citação. Testar pontuação, código incompleto e código incompatível. Esperado zero para ambos e orientação ao consultor.
- C7.3 — Receber texto de A sem despachar, desligar o setor e só então despachar. Rafael recebeu 1 encaminhamento. Revalidar política efetiva, empresa, canal e setor antes de cada tentativa.
- C7.4 — Religar setor, receber resposta válida de Rafael com código de A sem despachar. Transferir A para Carla e despachar. A recebeu 1 resposta do antigo responsável. Revalidar também a saída via whatsapp_consultor pela versão da atribuição, inclusive após ida e volta ao mesmo consultor. Registrar descarte no histórico. Preservar fluxo normal do portal.
- C7.5 — Receber relato de B sem despachar, trocar o telefone de Rafael no banco em memória e despachar. O telefone anterior recebeu 1 relato. Validar o destino atual, vínculo e situação ativa antes de cada envio ao consultor, incluindo avisos com dados dos atendimentos. Descartar se o cadastro mudou. Cobrir também revogação e nova tentativa.

Revisar backend/mensagens/despachante.js junto dos metadados gerados por backend/atendimento/servico.js. Repetir J1–J6 e suíte completa, registrar resultados no diário Claude e devolver para nova auditoria. Manter F07 desativada. Só depois de aceite local e autorização expressa do usuário, validar citação no número de teste. Nenhuma mudança na worktree Claude, no provedor real ou em produção.

### 16/12 · Quarta auditoria, F03 × F06 e F09.1

Na worktree principal, o consumidor jaade-talk-consumidor.js recebe o orquestrador e os adaptadores por injeção. A execução é explícita em teste. Nenhum agendador foi ligado. O transporte em iatalk-envio-service.js normaliza a chave lógica do pedido para SHA-256 hexadecimal. F02 busca o e-mail em fontes SoftExpert ativas com conta configurada na empresa, evita seleção arbitrária e separa código e relato. Se houver mais de um vínculo válido, exige nova comprovação para selecionar a fonte. Se o mesmo e-mail existir em duas fontes, ainda falta uma alternativa assistida. Sessão em memória com 15 minutos de inatividade, sem retomada após reinício. A reentrega de resposta identificada revalida o vínculo.

**Antigravity** — B2, B3 e B4 aceitos na simulação. B1 parcial. Corrigir na própria worktree, incluir regressões e atualizar o diário.

- B5. Em orquestrador.js, repetir a entrada do teste B1 com transferirHumano retornando status 400 e sucesso false. Enviar M2 para financeiro após M1 para suporte. Ambos levaram trf:E1:C1:V1:M1. Encerrar a intenção após falha definitiva ou conclusão. Uma nova intenção precisa de chave nova. Em resultado incerto, preservar o pedido original para conciliação. Testar também devolução à Jaade com versão nova.
- NOT1. Em notificacoes.js, avaliar chamado.status_alterado M1, E1, dados.contato P1, às 12h UTC de 16/12 com habilitada false. Retornou deveNotificar true. Exigir ativação explícita antes de qualquer sugestão de envio.
- NOT2. Reutilizar o planejador, mesmo tipo e M1 em E2 ativa. O segundo evento foi considerado repetido. Separar por empresa e origem autorizada, validar empresa da política e testar repetição legítima dentro da mesma origem.
- NOT3. M2 do mesmo tipo e dados vazios em E1 ativa gerou deveNotificar true com destinatarioRef nulo. Exigir destinatário válido e autorizado para o chamado.
- NOT4. M3 transferencia.aceita, dados.conversa.id V1, notificarClienteNoAceite true, janela 00h00–00h01 e diasPermitidos vazio. Retornou dentroJanelaHorario false e ação notificar_destinatario. Aplicar janela e contingência no fuso da empresa, com data inválida bloqueada. Preservar o fato histórico sem mudar o responsável.

F09.2 pode prosseguir em simulação após as regressões. Manter entrega real bloqueada. Claude segue F07. Codex deve integrar o consumidor ao ciclo existente somente após validar o fluxo completo, retomada, cadastros ambíguos e adaptadores definitivos. Próxima frente de negócio F04.1.

**Evidências locais** — Node com TDN e agendamentos bloqueados. Saída 0 nos três grupos. node --test --test-concurrency=1 em jaade-talk-receptor, radar-email, radar-log, jade-pa, softexpert-contrato, noticias-iatalk e parametros-empresa passou 137/137 (tmp/jaade-receptor-suite.log). Mesma execução para jaade-conversa*.test.js do Antigravity passou 25/25 (tmp/auditoria-b1-b4.log). Ensaio avulso com fixture J2 do Claude, SQLite em memória, identidade simulada, assinatura real, webhook repetido, consumidor, orquestrador da outra pasta e API local do Talk passou 1/1 com uma resposta 202 (tmp/jaade-ciclo.log). Os cinco achados adicionais foram reproduzidos fora dessas suítes. Sem disparo externo, commit ou publicação.

### 16/12 · Complemento de auditoria F03 × F06 após J5

Mantido o aceite local de A1–A5 e C1. Quatro ajustes de integração para Antigravity em backend/services/jaade-conversa/orquestrador.js, sem alterar a worktree dele. Reprodução com instâncias independentes, evento sintético M1 de V1, donoCanal talk, setorTransferencia suporte, texto “Quero falar com o consultor”, transferirHumanoReal ligado e adaptador local simulado.

- B1. O pedido não leva idempotencyKey. Criar e preservar uma por intenção de transferência. Codex mapeia para o cabeçalho obrigatório na integração.
- B2. 202 aguardando sem notificacao gerou notificacaoSituacao aceita. Usar null. Com enfileirada o valor foi preservado corretamente. Não inferir entrega nem aceite.
- B3. 409 com erro idempotencia_conflito entrou em ATENDIMENTO_HUMANO. Diferenciar de responsavel_alterado, reconciliar sem inventar quem assumiu.
- B4. 200 com sucesso true e resultado aceita retornou AGUARDANDO_CONSULTOR. Tratar repetição de todos os resultados do J5 sem repetir avisos nem reativar o bot.

Claude pode seguir F07.1, Antigravity pode avançar F09.1 em simulação com regressões B1–B4. Nenhuma alteração nos módulos das outras frentes.

### 16/12/2026 · Codex · terceira auditoria e entrega do receptor

Worktree C:/Apps/iahub, feature/ia-talk em 52a1bb39. Autorização explícita do responsável nesta sessão para segurança e persistência locais do receptor e vínculos. Produção inalterada. Sem commit. Preservar o trabalho das outras pastas.

- index.js registra routes/jaade-talk-webhook.js antes do parser JSON global. Parâmetros em apps/IAHUB/backend/parametros/catalogo.js. Migração 110 do IA Service em backend/database/migrations.js. services/jaade-talk-fila.js recebe e reserva eventos, respeita bloqueio humano e cifra o conteúdo. services/jaade-talk-contatos.js usa confirmação pelo endereço do SE e reaproveita o transporte de radar-email-service.js. Configurações iniciais escolhidas para validação local: código por 5 minutos, cinco tentativas, intervalo mínimo de um minuto e vínculo por 30 dias. Não confundir com política oficial.
- F01.4: jade-pa-service.js seleciona chamados existentes em WFPROCESS/WFSTRUCT, atividade Aguardar Retorno JAADE e DYNITSM sem responsável, com demais filtros SQL_ELEGIVEIS. O SOAP atual permite a abertura auxiliar ITSM-02-I.A-P.A, entidade itsm02iapa, ATV-01. Não abrir o auxiliar como novo chamado. Para F04 validar processo principal ITSM-02 publicado, entidade, atividade inicial, campos obrigatórios, anexos, usuário executor, retorno do protocolo, correlação e gatilho único do PA com exemplo sanitizado e acesso autorizado de homologação.
- Matriz inicial de 25 campos, somente leitura confirmada no import/softexpert-sqlserver-adapter.js: empresa DP/CNPJCPF, pessoa CDUSER/IDUSER/NMSOLICITANTE/EMAIL/TELERAMAL, data DT, conteúdo TEXTO31/PARAGRAFO3, catálogo PRODUTO/FAMILIA/MD/SERVICOS, SLA IDSLA/SLAHORAS. Os outros nove requerem confirmação de origem e tipo: MATRILOGADO, CODIGOUSUARIO, FUNC, CDUSAT, IDSLAPA, CDLEVEL, TEXTO62, PAPELFUNCIONAL, OIDSERVICO. Confirmar vínculo com DYNSERVICOS.OID, inclusive registros antigos vazios. Leitura não prova permissões ou formatos de escrita.
- F02.1: telefone administrativo do IAHub, identificação técnica do Radar e consultor do Talk não concedem acesso a chamados do cliente. Vínculo por empresa, fonte ativa, aplicação, canal, contato e telefone. Conferir ADUSER ativo, CDUSER e departamento padrão ADUSERDEPTPOS/ADDEPARTMENT. Fonte ambígua requer seleção autorizada, nunca escolher a primeira. Não autorizar LID sem telefone. Conferir autorização em cada operação futura.
- Testes em apps/IA Service/tests/jaade-talk-receptor.test.js, radar-email, radar-log, jade-pa, softexpert-contrato e tests/parametros-empresa.test.js com node --test --test-concurrency=1, 133/133. Outras worktrees com NODE_PATH da principal, suites jaade-conversa* e j1 a j5 do Talk, 72/72 (20 e 52). Saídas 0. C1 e A1–A5 passaram. Amostra adicional em memória usando a fixture J2 com setor ligado, assinatura real do Talk, receptor HTTP local, chamada manual de processarProximo com OrquestradorJaade e POST da resposta à API local do Talk retornou 202 uma vez mesmo com repetição. Logs locais tmp/jaade-receptor-suite.log, tmp/jaade-auditoria3.log e tmp/jaade-ciclo.log. Não houve tráfego real com clientes ou SE.
- Próximo passo: integrar o consumidor ao ciclo existente com o orquestrador e adaptadores das demais branches. Hoje a rota grava, sem consumidor automático ligado. Tratar seleção de fonte/empresa, UI de revogação e revalidação, ciclo de retenção mesmo sem novas entradas, prazos de reserva e fila de falhas antes de ativar. Consumir consulta/transferência do Talk com chave estável. Não ligar os parâmetros em produção. Retorno por desativação da recepção e preservação do histórico.

### Segunda auditoria · 16/12/2026 · Claude F01.3/F06.1 e Antigravity F03.1/F03.2

Coordenação local, sem alteração nos códigos das frentes. No IA Talk da worktree Claude, node --test --test-concurrency=1 tests/j1-canal-jaade.test.js tests/j2-webhook-jaade.test.js tests/j3-despacho-jaade.test.js tests/j4-transferencia-jaade.test.js, 40/40, saída 0, provedor simulado e banco em memória. Os 526 da suíte inteira foram relatados pelo Claude. No IA Service da worktree Antigravity, node --test tests/jaade-conversa-f03-1.test.js tests/jaade-conversa-auditoria-f03-2.test.js, 14/14, saída 0. As sete regressões originais e o descarte de 409 passaram. Sondagens adicionais em memória, com dados sintéticos, sem envio externo:

- C1 · Claude. Na prova J4 de repetição, repetir a versão de origem com consultor ids.rafael e motivo diferente, depois de uma transferência sem consultor. Recebi HTTP 200 e Idempotent-Replayed true. A versão impede novo efeito, porém não identifica o pedido. Conferir autorização antes de reconhecer repetição, comparar intenção original e retornar conflito se divergir. Não confundir a situação atual com o aceite do consultor originalmente solicitado. Propor chave por aplicação e transferência, com comparação de conversa, versão, setor, consultor e motivo. A alteração de persistência F06.2 aguarda decisão do responsável.
- A1 · Antigravity e Codex. Capturar argumentos do adaptador transferirHumano ao pedir consultor. Chegaram apenas empresa, canal, conversa e motivo. O adaptador real precisa resolver setor autorizado, consultor opcional e responsavel_versao. Tratar fila confirmada e notificação não enviada separadamente. O HTTP 202 do Talk não equivale a aceite humano.
- A2 · Antigravity. Simular transferirHumano retornando sucesso falso com recusa definitiva. Após transferencia_indisponivel o contexto permaneceu aguardando_humano e a mensagem seguinte foi ignorada. Em falha definitiva, manter a conversa com a Jaade se a responsabilidade estiver confirmada. Em resultado incerto, reconciliar antes de responder.
- A3 · Antigravity e Codex. Enviar atualizarResponsavel humano v3 antes da primeira mensagem. O módulo retornou conversa_nao_encontrada e aceitou uma mensagem v1. Guardar a restrição anterior à criação do contexto, inclusive sem contato. Codex deverá preservar a ordem também no receptor.
- A4 · Antigravity. Criar conversa com humano v3 e chamar atualizarResponsavel com jaade e responsavel_versao null. Resultado indevido, reativação como v4. Não fabricar versão. Exigir atribuição explícita, válida e mais recente.
- A5 · Antigravity. Repetir o fluxo F03.2 de correção para homologação. A prévia v3 vira v4 e “sim” sem versaoRascunho é aceito como v4 em simulação. Cobrir respostas antigas sem citação, expiração na entrega atrasada e duas confirmações concorrentes. Validar com relógio confiável injetável e vínculo inequívoco com a prévia mostrada. Se ambíguo, reapresentar a prévia. Nenhum chamado real foi criado.

Próxima auditoria após regressões C1 e A1–A5. F03.3 pode avançar simulada. Aguardar autorização expressa para nova tabela do Talk. Revisar o receptor C4 separado das mudanças da frente Claude.

### Revisão da etapa 2 do IA Talk · 16/12/2026

Codex repetiu os testes no diretório apps/IA Talk da worktree jaade/claude com NODE_PATH da raiz principal, provedor simulado e bloqueios locais ativos. Comando `node --test --test-concurrency=1 tests/j1-canal-jaade.test.js tests/j2-webhook-jaade.test.js`, 19/19, saída 0. Os 505/505 da suíte completa são o resultado relatado pelo Claude. A migração 26 aparece na worktree do Claude. Reconferir na integração. Nenhum acesso real, homologação ou publicação.

Despachante de webhooks assina a tentativa com o timestamp do ciclo de entrega. Aplicar os 300 s à assinatura, sem descartar por idade da mensagem. Receptor IA Service ainda pendente. Antes do piloto, Claude deve cobrir em teste a retirada de acesso ao canal depois de enfileirar e verificar a versão do responsável no despacho final ao WhatsApp. A primeira lacuna foi observada em leitura de backend/webhooks/despachante.js, sem teste específico de revogação nesta revisão.

Coordenação em 16/12 — rever os casos F03.1 abaixo após o retorno do Antigravity. Planejar receptor C4 com o Claude e apresentar o impacto antes de alterações de persistência ou segurança. A v1.1 está consolidada na pasta central. As cópias em outras worktrees podem ser anteriores.

### Auditoria F03.1 · 16/12/2026 · Codex

Pasta central feature/ia-talk em db1d7e2f. Código local do Antigravity em jaade/anthropic, arquivos ainda sem commit. Revisão documental, sem alterar aplicações, produção ou diários de terceiros. O diagnóstico do Claude informa 505 testes locais aprovados no Talk, sem repetição desta suíte pelo Codex. Conferidos os campos no atendimento/servico.js, rotas/v1.js e docs/contratos.md da worktree Claude. Receptor do IA Service pendente.

Na pasta apps/IA Service do Antigravity, node --test tests/jaade-conversa-f03-1.test.js retornou 5/5, saída 0. Provas extras com node - em memória reproduziram os comportamentos abaixo. A saída 0 dessas sondagens indica execução do diagnóstico, não aprovação dos cenários. Referência em backend/services/jaade-conversa/orquestrador.js, métodos processarMensagem, atualizarResponsavel e _validarEntrada.

Use instância nova por cenário, entrada sintética E1/S1/A1/C1/V1/P1/M1, texto Ola, donoCanal talk, responsavel jaade e responsavel_versao 1. Transformar os sete casos em regressões na frente Antigravity.

1. Promise.all com duas chamadas iguais de processarMensagem(M1) resultou em duas aceita. Exigir uma decisão e no máximo uma resposta.
2. Reusar M1 com conversa V2 e contato P2 devolveu P1 no resultado. Exigir conflito sem dados, texto ou efeito anterior. Testar também alteração de fonte e aplicação.
3. Remover donoCanal fez a mensagem ser aceita. No compartilhado, bloquear sem arbitragem comprovada. O receptor deve normalizar a decisão de origem conforme o contrato.
4. Enviar “Quero falar com o consultor” e depois M2 com humano, versão 2, retornou saudação em aguardando_humano. Exigir silêncio também nessa transição.
5. Iniciar com humano versão 3, chamar atualizarResponsavel com jaade versão 2 e processar M2 antigo. Houve resposta. Impedir retorno por versão obsoleta e testar troca enquanto houver operação em andamento.
6. Habilitar transferirHumanoReal sem adaptador e pedir consultor. A resposta anunciou encaminhamento. Exigir resultado positivo do adaptador antes de confirmar.
7. Habilitar identificarContatoReal e consultarChamadoReal, injetar apenas identificarContato retornando status verificado e solicitante sintético. Perguntar “Alguma novidade sobre meu chamado?”. A resposta anunciou sucesso sem adaptador de consulta. Tratar indisponibilidade explicitamente.

Próxima revisão — rodar a suíte original e as regressões, conferir o descarte de 409 responsavel_alterado, a correlação de avisos e a separação de escopo. F03.1 em validação, F03.2 permitida em simulação. Não houve homologação.

Confira o contrato do chamado principal em softexpert-soap-client.js e o vínculo de solicitantes em radar-clientes-service.js. Entregue a diferença entre PA e abertura principal, a matriz inicial dos campos e os exemplos de identidade aceitos e recusados.

## Controle das tarefas

| Tarefa | Estado | Evidência e ambiente | Dependência ou entrega à outra frente |
|---|---|---|---|
| F01.4 | Concluída | Diagnóstico local | Contrato principal para F04 |
| F02.1 | Concluída | Mapeamento local | Fonte validada pelo IA Service |
| F02.2 | Em andamento | Serviço interno | Ligar à conversa e seleção de fonte |
| F02.3 | Em validação | Testes isolados | Homologar seleção e revogação |
| F04.1 | A verificar | — | — |
| F04.2 | A verificar | — | — |
| F04.3 | A verificar | — | — |
| F04.4 | A verificar | — | — |
| F05.1 | A verificar | — | — |
| F05.2 | A verificar | — | — |
| F05.3 | A verificar | — | — |
| F08.1 | A verificar | — | — |
| F08.2 | A verificar | — | — |
| F08.3 | A verificar | — | — |
| F10.3 | A verificar | — | — |
| F10.4 | A verificar | — | — |

## Registro por entrega

Acrescente uma entrada datada por tarefa. Atualize o quadro e a seção de retomada. Siga o protocolo da seção 36 do plano geral.

- Ferramenta, responsável, branch, HEAD, escopo, arquivos próprios e alterações alheias
- Decisões, aprovações, contratos utilizados, versões e pendências externas
- Comando, ambiente, resultado, código de saída, testes e critério de aceite
- O que foi simulado, integrado, homologado ou publicado, com evidências sanitizadas
- Pedido para outra frente, responsável, impedimento, alternativa e risco
- Próximo passo, arquivo, função e resultado esperado
