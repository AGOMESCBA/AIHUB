# Inventário da aparência Aurora: o que existe hoje e a prova de que continua

Data: 28/12/2026. Complementa o [plano](PLANO-NOVA-UX-IAHUB.md).

**Onde foi testado:** servidor isolado, com os arquivos reais das telas e os módulos reais de login, sessão, empresa, sistemas e permissões, mas com dados fictícios e as demais respostas simuladas. Nada foi testado com dados reais, no servidor de produção nem por usuários-chave.

Legenda: **A** = teste automático no navegador. **M** = falta conferir à mão, com dados reais.

**Versão 1.1 (29/12/2026):** novo Início dos sistemas que têm essa tela (IA Service, IA Command, IA Talk e IA Licita): saudação e pesquisa no alto, até cinco cartões com as favoritas e as últimas rotinas da pessoa, e todas as rotinas em colunas. "Recolher tudo" e abrir ou fechar cada grupo continuam. O IA Recruit não tem Início e não mudou. A Clássica não mudou.

## Comum a todos os sistemas

| Funcionalidade de hoje | Onde fica na Aurora | Prova |
|---|---|---|
| Menu com seções e rotinas permitidas | Menu lateral, mesmos itens | A |
| Fixar e recolher o menu | Botão no alto do menu | A |
| Abrir rotinas em várias guias | Guias no alto | A |
| Fechar guia | × na guia | A |
| Arrastar guia para reordenar | Igual (IA Service, IA Command, IA Recruit e IA Talk) | A |
| Guias voltam depois de recarregar | Igual, nos sistemas que já faziam isso | A |
| F5 recarrega só a rotina aberta | Igual (IA Service, IA Command, IA Recruit) | A |
| Empresa por guia | Botão à direita das guias | A |
| Trocar a empresa de todas as guias | Conta do usuário | A |
| Trocar de sistema | Alto do menu lateral | A |
| Início do sistema | Ícone da casa | A |
| Guia do sistema | Conta do usuário | A (item presente), M (conteúdo) |
| Tema claro e escuro | Sol e lua na conta | A |
| Alterar senha e Sair | Conta do usuário | A (Sair), M (Alterar senha) |
| Rotina que abre em outra janela (Radar) | Igual. Vinda de outro sistema, pede um clique, porque o navegador bloqueia a abertura automática | A |
| Uso no celular | Barra embaixo: Início, Buscar, Abertas e Menu | A, em 390 px |
| Ajuda, tela cheia, filtros e botões da rotina | Dentro da rotina, sem alteração | M |

## Rotinas abertas, uma a uma, nas duas aparências

Cada rotina do menu foi aberta na Clássica e na Aurora. Quantidade e nomes foram os mesmos nas duas, e nenhum erro de página apareceu só na Aurora.

**Rotinas que antes só tinham sido abertas com página simulada.** Em 28/12/2026 foram abertas com a tela real, em servidor isolado e com dados fictícios: Console do Servidor, Central de APIs, SE API Configurador, Jobs, Atendimento do IA Talk (com o simulador do próprio IA Talk) e Radar. Abriram nas duas aparências, com a mesma estrutura e sem erro exclusivo da Aurora. O Radar abre em outra janela, na tela de sempre. Não foram testados: ações com efeito real, como executar um job, chamar uma API ou enviar mensagem.

Corrigido nesse teste, só na Aurora: sobrava uma faixa vazia abaixo das telas embutidas do IA Gestão e do Jobs do IA Service, e o Jobs ficava em outro tom no tema escuro.

## Telas com layout próprio

Não são convertidas para o padrão de grade. A Aurora muda a moldura (menu, guias e topo). Dentro da rotina, só esconde a faixa de empresa repetida e, no tema escuro, ajusta o tom do fundo e das bordas.

| Tela | Elementos comparados | Estrutura diferente | Layout ou fonte diferente | Outras diferenças |
|---|---|---|---|---|
| Jaade - Atendimento Inteligente | 1.326 | 0 | 0 | Área geral 38 px mais alta; tom do fundo e das bordas |
| Central de Notícias | 783 | 0 | 0 | Área geral 38 px mais alta; tom do fundo e das bordas |

Comparação com a tela real, no tema escuro, sem dados (listas vazias).

### Todas as rotinas de menu (28/12/2026)

Cada rotina aberta nas duas aparências, com o quadro no mesmo tamanho, comparando estrutura, layout, fonte e largura de cada elemento.

| Sistema | Rotinas | Resultado |
|---|---|---|
| IA Service | 16, mais o Radar | Iguais. Na Jaade, em uma das medições, faltou 1 elemento que fica oculto nas duas aparências |
| IA Command | 45 | Iguais. Em Consumo IA, 1 px de arredondamento na largura das colunas |
| IA Recruit | 16 | Iguais |
| IA Talk | 16 | Iguais |
| IA Licita | 8 | Iguais |
| IA Gestão | 12 abas | Iguais |

Não entram nessa medição: cores no tema escuro (o tom do fundo e das bordas muda de propósito), telas com dados reais e janelas que só abrem depois de um clique dentro da rotina. O Master Crypto fica na aparência atual.

| Sistema | Rotinas | Erros de página |
|---|---|---|
| IA Service | 16, mais o Radar | 3 rotinas, iguais nas duas |
| IA Command | 45 | 2 rotinas, iguais nas duas |
| IA Recruit | 16 | 3 rotinas, iguais nas duas |
| IA Talk | 16 | Nenhum |
| IA Licita | 8 | Nenhum |
| IA Gestão | 12, mais o Início | Nenhum |

Nas três rotinas do IA Service (Histórico de Acessos, Números Autorizados e Base Histórica) falta o ajudante de tela cheia. No IA Command e em duas do IA Recruit falta a conexão ao vivo, que o servidor de teste não oferece. A outra é o Dashboard do IA Recruit. **A causa em produção não foi verificada.**

## Por sistema

| Sistema | Particularidade | Prova |
|---|---|---|
| IA Service | Mensagens da equipe, na conta do usuário | A (item presente), M (contagem e envio) |
| IA Service | Atendimento (IA Talk) dentro da guia | A (não repete o menu), M (com o IA Talk real) |
| IA Command | Subgrupos do menu | A |
| IA Talk | Entrada por telefone, sem sessão do IAHub: tela de hoje, sem mudança | A (servidor simulado do Talk), M (entrada real) |
| IA Talk e IA Licita | Entrada pelo IAHub com a sessão própria | A (telas com a política de segurança de cada um), M (a entrada em si) |
| IA Licita | O menu ganhou botão de fixar, que não existia | A |
| IA Gestão | Links do menu agrupados como na tela Início | A |
| Master Crypto | Abre na aparência atual, a partir do cartão do Início | M |

## Login e Início

| Funcionalidade | Prova |
|---|---|
| Entrar direto na última empresa usada, ou na única liberada | A |
| Primeira vez com mais de uma empresa: pede a escolha | A |
| Trocar a empresa antes de entrar | A |
| Troca obrigatória de senha e bloqueio por tentativas | M |
| Logo da empresa no Início; sem logo, o nome | A |
| Pesquisa de rotinas de todos os sistemas liberados | A |
| Favoritas e "Continue de onde parou" | A |
| "Precisa de você" | A (regra no servidor), M (com chamados reais) |
| Usuário comum não vê sistema nem rotina sem permissão | A |
| Pessoa muda a própria aparência e volta, só se a troca estiver liberada | A |
| Usuário comum não altera a aparência dos outros nem libera a troca | A |

## Auditoria de 28/12/2026

| Achado | Situação |
|---|---|
| O número de um usuário excluído é reaproveitado, e o novo cadastro herdaria favoritas e aparência | Corrigido, com teste |
| Se o arquivo da camada não chegasse ao navegador, a tela ficaria sem cabeçalho | Corrigido: volta para a Clássica |
| Falha ao ler as preferências mostrava "nenhum sistema liberado" no Início | Corrigido: volta para a Clássica |
| A imagem do sistema, configurada em IA Gestão › Sistemas, era ignorada | Corrigido |
| A cor do sistema, configurada em IA Gestão › Sistemas, não vale na Aurora, que usa as cores do mockup | Decidido em 28/12/2026: fica assim, com as cores do mockup aprovado |
| Política de segurança do IA Talk e do IA Licita poderia bloquear a camada | Verificado: não bloqueia; virou teste |
| Junção com o trabalho de Pessoas | Simulada em 28/12: sem conflito de texto; o resultado juntado não foi testado |

### Segunda auditoria (Antigravity)

Parecer: aprovado com ajustes. Cada achado foi conferido no código e nas telas antes de corrigir.

| Achado | Situação |
|---|---|
| IA Gestão: nas abas com empresa própria, o seletor aparecia repetido e a lista abria longe do botão | Corrigido e testado nas 5 abas |
| IA Talk dentro de site externo abria na Aurora | Reproduzido e corrigido: abre na Clássica |
| Pesquisa: o Tab saía da janela; faltava o rótulo do botão no celular | Corrigido |
| Trabalho repetido a cada segundo e observador sem fim | Corrigido |
| Arquivo de preferências com lista no lugar do cadastro perderia gravações | Corrigido, com teste |
| Sem aviso no IA Gestão quando a Aurora está desligada no servidor | Aviso criado |
| Troca de `<html` ao vestir a página | Mantido: nenhuma página tem esse caso, e a mudança sugerida não o resolveria |

### Incluído depois da segunda auditoria

| Item | Situação |
|---|---|
| Logo para fundo escuro por empresa (IA Gestão › Empresas › Identidade visual), opcional. Sem ela, vale a logomarca do login; sem nenhuma, o nome | Testado: envio, troca, remoção e arquivo ausente |
| Pessoas e acessos na pesquisa e nas favoritas, só para administrador e só onde a rotina está ligada (hoje, homologação local). Rever a condição quando Pessoas for liberado em produção | Testado com a versão de Pessoas do último commit |
| O nome da empresa no topo demorava até 1 segundo para mudar em algumas abas do IA Gestão | Corrigido |

## Falta antes de liberar

1. Conferir os itens **M** com dados reais, em ambiente isolado.
2. Abrir o IAHub dentro de um site autorizado de empresa, nas duas aparências.
3. Aceite dos usuários-chave de cada sistema. No IA Command, das três empresas.
