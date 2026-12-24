# Jaade · Agendas por processo

## Uso

Na tela da Jaade, escolha **Agendamento → Configurações** e confirme a empresa e a fonte SoftExpert. Em **Agendamento → Timers**, os processos já habilitados mantêm as frequências anteriores. Use **Editar** para alterar esses intervalos. **Novo agendamento** oferece as rotinas do catálogo ainda sem agenda visível na fonte. Configurar o intervalo de uma rotina desligada não ativa o canal.

Há quatro processos reais. O PA trata a fila de primeiro atendimento. A coleta lê a caixa do Radar. A abertura de e-mail trata os itens do Radar no SoftExpert. A rotina do WhatsApp processa solicitações confirmadas, avisos e pendências. A conversa via webhook continua em tempo real. Quando coleta e abertura vencem juntas, a abertura pode consultar a fila antes de a coleta terminar. Se for necessário reduzir a espera, configure a abertura com intervalo menor que o da coleta.

A frequência é um intervalo inteiro de 1 a 60 minutos. O PA mantém a contagem a partir da conclusão da leitura automática. As auxiliares legadas conservam a frequência original e tomam o início automático como referência. As auxiliares personalizadas avançam o vencimento quando o executor inicia, pulando períodos perdidos. O horário é uma previsão. A varredura, a capacidade do Jobs, a execução anterior e as retentativas podem atrasar o início.

- **Executar agora** solicita uma execução avulsa, mantendo o horário da agenda. Um pedido aceito ainda pode estar na fila. Consulte o histórico e o painel Jobs para confirmar.
- **Reiniciar contador** reagenda para um intervalo completo a partir de agora, sem processar itens.
- **Pausar** congela o saldo individual. Um PA em curso termina. As auxiliares verificam a pausa entre itens. Um PA pausado na Jaade deixa de reservar vaga automática até a retomada. A execução manual no painel administrativo Jobs segue a política própria daquele painel.
- **Pausar agenda** atua em toda a fonte. Retomar preserva as pausas individuais. As pausas de IA Gestão → Jobs continuam independentes.
- **Parar job** permanece a chave geral existente. Para guardar o tempo restante, use a pausa em Timers.
- Os controles do PA respeitam a rotina da tela. Os novos comandos e o histórico das auxiliares e o controle coletivo em Timers exigem administrador. Os botões de adicionar processos de exemplo do protótipo não fazem parte da aplicação.

## Contratos e armazenamento

A rota de painel em /api/ia-service/base-historica/fontes/:id/jade-pa retorna agendas, versão, relógios, ações disponíveis e processos elegíveis. POST no sufixo /agendas usa JSON com acao e versao, mais id do job para ações individuais. Criar e salvar recebem minutos e pausada. A versão desatualizada gera conflito. O histórico recente usa GET no sufixo /agendas/historico com job na consulta. O contexto de empresa é validado pelo middleware do IA Service. O histórico não devolve log bruto.

Na versão 132, jaade_agendas.execucao_agendada_id identifica a execução automática que avançou cada relógio personalizado. Após erro ou timeout, o painel e o executor consultam a espera registrada em Jobs. Na primeira falha, a base de 30 segundos varia entre 24 e 36 segundos. Se uma auxiliar ceder vaga ao PA, ela pode retornar na próxima varredura com capacidade. Uma interrupção pela tela Jobs mantém o horário regular.

O campo proxima_em guarda o horário regular mesmo durante a espera. Uma retentativa antecipada bem-sucedida mantém esse horário. Alterar o intervalo, reiniciar ou pausar desvincula a execução anterior. Salvar sem mudanças preserva o vínculo. As agendas legadas sem personalização continuam usando o início da última execução automática.

A migração 131 do IA Service é aditiva. Mantém o intervalo e vencimento do PA em jade_pa_config, guarda o intervalo original das auxiliares, congelamento, versão e referência capturada pela trava. jaade_agendas guarda as personalizações das auxiliares. jaade_agenda_eventos registra comandos aceitos, usuário e resultado do pedido. As execuções e concessões continuam nos bancos originais. O registro do pedido e a execução não são uma transação distribuída. Após queda entre os dois passos, confira o histórico de Jobs antes de solicitar de novo.

## Implantação e retorno propostos

1. Somente com autorização, homologar numa cópia isolada do esquema anterior, sem integrações reais. Conferir fontes ativas e inativas, histórico, pausas administrativas, capacidade, vencimentos, modo e intervalos antes e depois. Garantir que o limite geral comporte as reservas de PA e as vagas das auxiliares.
2. Usar o fluxo único de deploy do IAHub conforme deploy/INSTRUCOES.md. Conferir se todos os arquivos novos e alterações revisadas estão no commit que será empacotado. Coordenar parada do site e IAHub-Jobs, aguardar ou reconciliar trabalhos em curso e verificar backup consistente de ambos os bancos, inclusive WAL, antes da atualização.
3. Atualizar site e serviço na mesma janela. O site aplica as migrações. Verificar as versões 131 e 132 em schema_migrations, saúde, autoridade, batimento e ausência de erros de migração antes de liberar a operação. Nunca manter um executor antigo processando enquanto o novo usa pausas por processo.
4. Conferir por empresa e fonte o comportamento inicial sem alterar frequências em massa. Validar um piloto aprovado antes de personalizar outras fontes. Observar pelo menos um intervalo completo da rotina mais lenta, mais a tolerância da varredura. Conferir pedidos, duplicidades, pendências, avisos e falhas.
5. Em caso de regressão, interromper novas execuções pelos controles administrativos compatíveis com ambas as versões, registrar trabalhos em andamento e parar os dois componentes. Preservar cópia do estado atual. Voltar os binários juntos pelo procedimento de retorno do IAHub. A versão anterior ignora as pausas e os intervalos individuais. Verificar e ajustar o intervalo único e os bloqueios antes de retomar. Evitar remover colunas ou restaurar cegamente bancos antigos após efeitos externos. Se a recuperação do banco for necessária, reconciliar primeiro chamados, cursores, pedidos e mensagens desde o backup para evitar repetição ou perda.
