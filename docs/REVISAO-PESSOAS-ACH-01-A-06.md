# Pessoas e acessos — revisão de ACH-01 a ACH-06

28/12/2026 · Homologação local · IAHub, IA Service, IA Talk e IA Command

## Resultado por achado

- **ACH-01** — A restauração do IA Talk usa Consultar rotina do Talk sem registrar uso. O clique continua usando Abrir rotina do Talk. O teste de navegador mede o histórico antes e depois de recarregar em Novo e Antigo.
- **ACH-02** — No código encontrado, menu() já incrementava a sequência antes de testar a permissão. A navegação direta pelo gerenciador de abas ainda podia deixar uma consulta pendente. Service e Command agora cancelam a abertura atrasada ao ativar outra aba ou voltar ao Início. Os testes simulam um segundo de latência e duas formas de mudar de aba.
- **ACH-03** — A associação de eventos usa os dois identificadores gravados na decisão. Os testes conferem o histórico nas duas pontas do 31º par, separação e reversão, inclusive depois de corrigir o nome de uma ficha local.
- **ACH-04** — O mesmo usuário IAHub pode ser compartilhado por um vínculo de Consultor e um vínculo de chat na mesma ficha. O cadastro continua verificando a disponibilidade na empresa e recusando repetição no mesmo papel ou em outra pessoa.
- **ACH-05** — A lista indexa decisões por pessoa e materializa no máximo dez itens por ficha, com prioridade para pendências. A conferência completa continua acessível. Uma interrupção ao encontrar dez separações poderia esconder pendências posteriores e foi descartada.
- **ACH-06** — O perfil Protheus considera também os espelhos importados do número normalizado da mesma empresa. Testes nos dois sentidos recusam misturar Gestor e perfil restrito e permitem o perfil compatível. A mudança limita a ficha local e não escreve no ERP.

## Evidências e limites

A simulação em cópia descartável cobriu 5 empresas, 108 origens, 46 números do Command, 8 contas Talk, 31 combinações de chave e empresa e 5 retornos de lote. Os registros projetados das fontes permaneceram iguais. O teste medir-separados.js mediu a projeção de mil homônimos com 499.500 decisões já carregadas em 269 ms e, ao deixar um par pendente, em 309 ms. A conferência da primeira ficha recuperou todos os 999 pares.

O volume de decisões possíveis ainda cresce quadraticamente com o número de homônimos. A indexação consome tempo e memória proporcionais ao número de decisões gravadas. O teste sintético não mede a leitura do SQLite, a montagem de todo o histórico ou o tráfego de rede de meio milhão de eventos. Permanecem pendentes a revisão de escala e portabilidade antes do SQL Server e as garantias de escrita operacional nos dois modelos Protheus. Não houve provisionamento, publicação, pacote ou alteração de permissões oficiais.

A suíte integrada passou em 89 de 89 testes, incluindo as 142 verificações de interface do Service. O shell isolado passou em desktop e celular. Logs temporários em tmp/ach-28-final.log, tmp/ach-28-final-shell.log e tmp/ach28-simular.log. Após reiniciar o IAHub local, a API respondeu 401 sem sessão nas portas 3000 e 3050. A conferência somente leitura encontrou zero chaves em Novo.
