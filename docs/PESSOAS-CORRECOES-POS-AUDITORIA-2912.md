# Pessoas e acessos — revisão de 29/12/2026

## Uso gradual

Preservar Antigo nas sete rotinas e manter desligadas as variáveis de gravação. Um administrador habilita cada rotina na empresa e depois autoriza a operação correspondente. A volta a Antigo invalida a geração anterior de gravação. Conferir o estado na nova abertura. A rota de disponibilidade também passa pelo proxy local. Se a consulta falhar ou superar 1,5 segundo, a navegação segue para a rotina anterior.

## Cuidados por sistema

- IAHub. A criação é vinculada à ficha por ID e instante de criação, registrados no diário. Para suspender o acesso após uma criação, usar Atualizar conta no IAHub, selecionar Não em Ativo, conferir e confirmar. Preservar o registro e suas referências. A criação não concede acesso adicional aos produtos. A alteração parcial distingue ausência de propriedade, valor nulo e texto vazio.
- IA Service. Resolver o papel importado para a identidade da empresa. Contas vinculadas precisam constar no catálogo do Service. Conferir divergências entre plataforma e consultor antes de prosseguir. A reversão remove as inclusões da operação e preserva os papéis de outros produtos.
- IA Talk. Usar o arquivo existente do serviço sem iniciar migrações. A inativação depende de não haver conversa aberta sob responsabilidade do usuário. A alteração de acesso e a revogação das sessões são confirmadas na mesma transação. Uma conta que passou a ser compartilhada impede reverter os dados globais.
- IA Command. O escopo é restritivo. Aceitar somente empresas e filiais comprovadas pelos grupos já sincronizados no cadastro oficial do Protheus. Ampliações e escopos ambíguos precisam de conferência no fluxo oficial. Preservar usuario_id, ultimo_sync_em, wa_lid, identificadores e agendamentos.

## Recuperação

A operação registra o resumo do estado posterior com as bases de destino ainda sob transação. Uma falha depois da confirmação do destino e antes da conclusão no IAHub pode ser reconciliada na retomada. Quando o estado observado não corresponde ao anterior nem ao previsto, tratar como conflito e conferir as origens. No Service, plataforma e consultores usam dois arquivos SQLite independentes. Uma interrupção entre suas confirmações exige conferência se houver divergência. Não reaplicar automaticamente operações em conflito.

## Antes de publicar

1. Conferir arquivos novos e modificados de todo o cadastro, inclusive transacao-sistema.js, os gravadores, a interface, o proxy e o gravador legado. O pacote oficial depende do HEAD. Validar o conjunto versionado antes de empacotar.
2. Repetir em cópias descartáveis o teste de concorrência e reversão com as três empresas, incluindo os modelos TRADICIONAL e LOBO_GUARA e códigos de filial coincidentes em grupos diferentes. Não efetuar chamadas reais ao ERP.
3. Validar disponibilidade, retorno à rotina antiga e ausência de requisição à API principal com o recurso desligado. Ensaiar a implantação com as variáveis de gravação ausentes e sem alterar os dados de produção.
4. Em caso de regressão, suspender novas gravações, voltar a Antigo e conferir as operações em andamento. Desligar as variáveis técnicas e reiniciar os processos afetados. A desativação não desfaz gravações anteriores. Usar reversão controlada quando aplicável. Se necessário, retornar à versão anterior pelo procedimento oficial do IAHub.
