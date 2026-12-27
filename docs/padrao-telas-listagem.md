# Padrão de telas de listagem do IAHub

Este é o padrão obrigatório de interface para novas telas de listagem com grade e para revisões de layout das existentes. Vale para todos os sistemas do IAHub, incluindo IA Service e IA Talk, e para qualquer pessoa ou agente que trabalhe no repositório. Consulte os [tokens de design do IAHub](../.claude/DESIGN.md) e os componentes disponíveis no sistema antes de implementar.

Antes de criar ou alterar cadastros de pessoas, usuários, acessos ou vínculos por celular, WhatsApp, e-mail ou outro identificador, leia o [padrão obrigatório de Pessoas e acessos](../docs/padrao-pessoas-acessos.md). Avalie e priorize o cadastro unificado. Estenda-o com abas e validações próprias do sistema ativo. Documente a justificativa técnica para qualquer cadastro separado.

## Princípios

- **Mesmo padrão em todas as telas.** Ao abrir qualquer listagem, o usuário encontra título, ações e grade sempre no mesmo lugar e se sente "em casa". Não crie organização própria para uma tela isolada.
- **Simetria e alinhamento.** Título, faixas e grade compartilham as mesmas margens. Os botões ficam sempre alinhados à direita e novos botões entram nessa mesma faixa enquanto houver espaço.
- **Máximo de espaço para os registros.** Cada faixa acima da grade precisa justificar sua altura. Remova rótulos que repetem o título, barras vazias e textos que cabem em **Ajuda** ou numa dica.

## Organização da tela

| Área | À esquerda | À direita |
| --- | --- | --- |
| Cabeçalho da tela | Título da listagem | **Ajuda** primeiro, depois as ações da tela, como Atualizar. A ação principal, como **Novo número**, vem por último. |
| Barra da grade | Ícone de **Agrupar campos**, inicialmente recolhido, com seta para abrir | Contagem de registros, quando disponível, e o ícone de **Tela cheia** na extremidade direita |
| Grade | Cabeçalho das colunas, filtros por coluna e registros, em sequência | Ações por registro na coluna de ações, quando houver |

- Use duas faixas compactas antes dos títulos das colunas: o cabeçalho da tela e **uma única** barra da grade, numa linha só. A barra da grade nunca abre uma segunda faixa vazia; regras genéricas da página (ex.: `details { margin/borda }`) não podem atingir o painel de agrupar. Alinhe as ações da tela ao título e elimine títulos repetidos, barras vazias e espaços verticais entre seções da mesma listagem.
- Alinhe título, faixa e grade pelas mesmas margens. Mantenha espaçamentos e alturas de controle consistentes entre telas. Agrupe os botões de ação à direita e acrescente novas ações visíveis quando forem necessárias e couberem na faixa. Use **Mais ações** para as ações secundárias quando houver pouco espaço.
- Use superfícies distintas e suaves. A primeira faixa recebe um tom discreto da cor de destaque do sistema, a barra da grade usa um fundo neutro secundário e os registros preservam o fundo de leitura. Use os tokens compartilhados para os temas claro e escuro.
- Mantenha avisos necessários à operação visíveis. Coloque descrições de apoio e orientações longas em **Ajuda**, acessível por teclado e toque.
- Deixe a grade ocupar a largura e a altura disponíveis na área de conteúdo. Em telas estreitas, mantenha a ordem dos controles, permita a quebra das faixas e use a rolagem horizontal dentro da grade quando as colunas não couberem. Preserve o tamanho de leitura e a área de toque.
- Dê prioridade à leitura por linha. Em colunas compostas como **Nome / telefone**, mantenha o nome como informação principal e o telefone logo abaixo, sem quebrar os dígitos em várias linhas. Informações secundárias devem acompanhar o registro sem alargar desnecessariamente a coluna.

## Controles da grade

- Prefira o Tabulator local e reaproveite os componentes de grade e os estilos existentes. A rota comum do IAHub é `/vendor/tabulator`. Sistemas com hospedagem própria, como o IA Talk, podem usar o fornecedor local servido pelo próprio sistema.
- **Os botões da barra da grade são ícones leves, sem texto**: ícone de linha de 16 px na cor do texto secundário, destacado na cor de destaque ao passar o mouse ou quando ativo. Cada um tem uma dica (`title`) que diz o que faz, por exemplo "Tela cheia: expandir a grade (Esc para voltar)", e um nome acessível (`aria-label`) igual ao nome da ação ("Agrupar campos", "Tela cheia", "Sair da tela cheia"). Os testes localizam os botões por esse nome. Use os componentes que já fazem isso: `IaServiceGrade.botaoIcone` / `telaCheia` / `painel` no IA Service (`grade-agrupamento.js`) e `TalkIcones` com `talk-ui.js` no IA Talk. Não escreva botões de grade com texto ou emoji (⤢, ⛶).
- **Botões de ação nas linhas da grade** (Editar, Excluir, Inativar, Ativar, Histórico…) também são só ícone, com dica explicando o que fazem e nome acessível com o registro ("Excluir grupo Operações"). Use `IaServiceGrade.botaoAcao` (elemento) ou `botaoAcaoHtml` (formatter do Tabulator). Ações destrutivas usam `perigo: true`. A coluna de ações fica fixa à direita (`frozen: true`) quando a grade rola na horizontal. Links de conteúdo dentro da célula, como "Ver todos", continuam como texto.
- Ações do cabeçalho da tela mantêm o texto: a ação principal (ex.: **Novo número**) precisa ser lida sem passar o mouse. Ações secundárias do cabeçalho podem virar ícone com dica quando o espaço faltar.
- **Agrupar campos** abre as opções sob sua faixa ou em um painel ancorado nela. O agrupamento dos registros e a abertura do painel são estados independentes. Recolher a barra preserva os campos selecionados.
- **Contagem com o nome do registro**: "6 grupos", "1 canal" e, com filtro ou paginação, "2 de 6 grupos". Nunca um número solto ou entre parênteses. No IA Talk use `TalkUI.contagem(visiveis, total, ['singular', 'plural'])`.
- **Ajuda** segue o padrão do IA Command (Histórico de Interpretações): botão "? Ajuda" como **primeiro item das ações** do cabeçalho e **gaveta lateral à direita** com seções em títulos curtos ("O que é esta tela", "Como usar"…), fechada por ×, clique fora ou **Esc**. O rodapé da gaveta traz o cartão **Abrir guia completo** (nova aba) apontando para a seção certa do guia. Componente único: `packages/ui/frontend/js/ajuda-tela.js` (carregado pelo `sidebar.js` do IA Service e pelo `talk-ui.js` do IA Talk). Na tela, escreva só o conteúdo:
  `<details class="listagem-ajuda" data-guia="/iaservice/guia#secao"><summary>Ajuda</summary><div class="listagem-ajuda-texto"><h3>O que é esta tela</h3><p>…</p></div></details>` — o componente transforma em botão + gaveta. Não crie modal, balão ou gaveta própria de ajuda. O "?" ao lado de um campo de formulário (ajuda por campo) é outra coisa e continua.
- Os filtros ficam numa **linha própria abaixo dos títulos**, com um campo por coluna, todos do mesmo tamanho e alinhados. Nunca coloque campo de filtro dentro da célula do título, porque isso desalinha a coluna.
- **Ordenação por coluna em todas as colunas de dados**, como no Histórico de Interpretações: clique no título ordena crescente, novo clique inverte; o título mostra ▲/▼ e uma dica. Datas dd/mm/aaaa e números ordenam pelo valor; vazio ("—") fica no fim. No IA Service as tabelas HTML ganham isso de `IaServiceGrade.tabela` (valor próprio da célula em `data-ordem`; tabela que já ordena sozinha usa `th.sortable[data-sort]` + `aria-sort`, ou `data-sem-ordenacao`). No Tabulator não desligue `headerSort` em coluna de dados; coluna de lista/objeto usa `sorter: TalkUI.ordenarPor(valor)`. Só seleção e ações ficam sem ordenação.
- **Mesmo visual nas duas tecnologias do IA Service** (tabela simples e Tabulator), aplicado por `grade-agrupamento.js`: seta discreta ↕ logo após o título e ▲/▼ em destaque na coluna ordenada; mão de apontar (`cursor:pointer`) no título que ordena, mesmo quando ele também arrasta para agrupar; filtro de 26 px, fonte 11,5 px normal; última coluna **Ações** com título, alinhada à esquerda e fixa à direita (Tabulator `frozen: true`; tabela simples fica fixa automaticamente, `data-acoes-soltas` desliga), com a grade rolando para o lado por baixo dela; Situação como etiqueta colorida (`badge`). Não repita tamanhos de filtro no CSS da tela; ela define só cores, se precisar. O sobretítulo `.page-kicker` vem do `iahub.css`.
- **Todo botão Atualizar anima**: o ícone (↻, ⟳ ou SVG) gira do clique até as requisições terminarem, pelo componente único `/js/botao-atualizar.js` (o `sidebar.js` do IA Service já carrega; outras telas incluem o script). Reconhece texto "Atualizar…", ícone ↻/⟳, id `atualizar`/`btn-atualizar`/`refresh…` ou `data-atualizar`; `data-sem-animacao` desliga. Coluna fixa do Tabulator usa divisória fina de 1 px, nunca a borda grossa padrão.
- Habilite filtros no cabeçalho de todas as colunas de dados. Colunas de seleção e ação ficam sem filtro. Remova buscas ou filtros externos que repetem a mesma consulta da grade.
- Preserve filtros que alteram a consulta ao servidor, como período e escopo, ou que incluem resultados além da página carregada. Reúna os controles complementares em **Mais filtros** e sinalize quando houver filtros ativos. Mantenha visível o contexto da consulta quando ele for essencial para interpretar os dados.
- **Tela cheia** amplia a grade e mantém agrupamento, filtros e ações por registro disponíveis. O ícone e a dica mudam para **Sair da tela cheia**. O botão e **Esc** restauram a visualização com os mesmos filtros e agrupamentos.
- Formulários de cadastro e edição ocupam a área de conteúdo em uma vista própria ou em tela cheia.

## Menus do cabeçalho

- Reúna ações e filtros secundários em painéis que abrem a partir do próprio controle. Deixe a ação principal visível e mantenha a indicação de filtros ativos com o painel recolhido.
- Quando houver troca de empresa no cabeçalho, destaque a empresa ativa no painel e apresente separadamente as empresas disponíveis para troca. O rótulo deve indicar se a troca vale para a aba ou para o sistema. Mantenha os controles acessíveis por teclado e toque.

## Como conferir uma alteração

- Compare a posição do primeiro registro com a tela anterior, na mesma resolução. O ganho de espaço deve vir da remoção de faixas redundantes e de espaçamentos, com leitura preservada.
- **Rolagem no celular:** dentro das abas do shell do IA Service, quem rola é o documento da aba. Não crie área intermediária com `overflow: auto` e `overscroll-behavior: contain` ocupando a tela, porque ela prende o gesto do dedo e a tela não rola. O shell (`tab-manager.js`) já neutraliza o `.page-content`.
- A auditoria automática `node tmp/auditar-telas.cjs` confere cabeçalho, Ajuda, ações à direita, botões em ícone com dica, contagem, filtros por coluna e erros de JavaScript nas telas dos dois sistemas, em desktop e celular.
- Confira em desktop e celular, dentro da navegação usual do sistema. Verifique a disposição das faixas, o acesso aos filtros, a rolagem, a abertura do agrupamento e a saída de tela cheia por botão e por **Esc**.
- Ao adaptar várias telas, compartilhe a estrutura da interface sempre que os componentes existentes permitirem. Use este documento para decidir a organização da tela e consulte o código de cada listagem para confirmar seus filtros, dados e ações.
