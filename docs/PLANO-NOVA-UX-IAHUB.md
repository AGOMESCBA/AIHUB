# Plano de implantação: nova interface do IAHub

Data: 28/12/2026. Situação: primeira versão pronta em pasta separada (`C:\Apps\iahub-aurora`, ramo `ux/aurora`), sem commit e sem publicação. O que foi provado e o que falta está no [inventário](INVENTARIO-AURORA.md).
Referência visual: [mockup final](mockups/ux-web-2026-12/final/index.html).

## 1. Objetivo

Levar para o sistema as três telas aprovadas (login, início e rotina), encaixando todas as rotinas que já existem e criando as funções novas que aparecem no mockup. O conteúdo das rotinas não é refeito.

### Regra obrigatória: nenhuma funcionalidade a menos

Exigência do usuário em 28/12/2026: a Aurora precisa ter, no mínimo, todas as funcionalidades atuais funcionando 100%. O que está em produção foi pedido e validado pelos usuários-chave.

1. **Inventário antes do código.** Cada sistema tem uma lista de tudo o que a interface atual faz: rotinas, botões, atalhos, avisos, regras de permissão e de empresa, comportamento no celular e no acesso incorporado. O inventário sai do código e é conferido por você e pelos usuários-chave.
2. **Cada item com prova.** Todo item recebe um teste, automático ou manual com roteiro, executado na Clássica e na Aurora. O resultado precisa ser o mesmo.
3. **Um item pendente bloqueia o sistema.** Enquanto houver diferença, o sistema abre na Clássica, mesmo para quem usa a Aurora.
4. **Nada é retirado ou simplificado por conta própria.** Item que pareça sem uso é levado a você para decisão.
5. **Clássica intacta.** Os testes atuais continuam passando, e a Clássica é testada de novo a cada etapa.
6. **Validação dos usuários-chave.** Cada sistema só é liberado depois do aceite de quem validou as funções originais. No IA Command, com usuários das três empresas.

## 2. Decisão principal: uma camada sobre as telas atuais

A primeira ideia era uma casca nova, que reescreveria menu, guias e empresa por guia dos cinco sistemas. Na implementação isso foi trocado: refazer o que já foi validado seria o maior risco de perder função.

**A Aurora é uma camada de estilo e de botões sobre as mesmas telas.** Os botões novos acionam os originais, que continuam na página. Menu, permissões, guias e troca de empresa são o código de hoje.

| | Camada (feito) | Casca nova (descartada) |
|---|---|---|
| Funções atuais | O mesmo código continua funcionando | Reescritas uma a uma |
| Quem está na Clássica | Recebe os arquivos como antes | Também não mudaria |
| Rotina nova no menu | Aparece nas duas aparências sozinha | Precisaria ser incluída nas duas |
| Guias de sistemas diferentes lado a lado | **Não.** Abrir rotina de outro sistema troca de sistema, como hoje | Sim |

O último ponto é a única diferença em relação ao mockup. A sessão de hoje guarda um sistema por vez, e mudar isso mexeria na segurança de todos.

**Arquivos atuais alterados:** a entrada das páginas em `index.js`, uma chamada no `shell.html` do IA Talk e outra no do IA Licita, e os campos de aparência em `administracao.html`. No IA Licita também foi corrigido um defeito antigo, que mostrava código de estilo como texto no alto da tela; **isso muda a Clássica do IA Licita**. Nenhum arquivo do IA Command foi alterado.

### Skin por usuário (pedido de 28/12/2026)

A chave liga/desliga vira uma escolha de skin no cadastro do usuário, no IA Gestão.

| Skin | O que é |
|---|---|
| **Clássica** | A interface atual. Padrão para todos |
| **Aurora** | A interface nova aprovada |

- **O que a skin muda:** início, menu, guias e cabeçalho. O conteúdo de cada rotina, as permissões e os dados são os mesmos nas duas.
- **Onde é decidida:** no servidor, nos endereços de entrada que já existem (`/app/ia-service`, `/app/ia-command` e os demais) e na página principal. Sem skin gravada, ou em caso de falha na leitura, vale a Clássica.
- **Quando vale:** no próximo acesso do usuário. Quem está trabalhando não tem a tela trocada no meio.
- **Quem altera:** o administrador, no IA Gestão, com registro na auditoria.
- **Login:** a tela aparece antes de o sistema saber quem é a pessoa. Por isso não pode ser por usuário: é uma opção geral em Identidade, no IA Gestão.
- **Fora da skin:** Radar e acessos externos, que não usam o login do IAHub.
- **Gravação:** em rota própria. A edição atual de usuário regrava vários campos com valores padrão e poderia apagar a escolha.
- **Custo:** enquanto houver duas skins, toda rotina nova precisa aparecer nas duas. O teste que compara a lista única com os menus atuais acusa o que faltar.

## 3. Onde fica cada coisa

### Cabeçalho e menu atuais

| Hoje | Na nova interface |
|---|---|
| Página de cartões dos sistemas | Faixa de sistemas no Início; troca de sistema no alto do menu lateral |
| Menu de cada sistema | Menu lateral recolhível, com os mesmos grupos e nomes |
| Título da rotina no cabeçalho | Nome na guia |
| Abas, arrastar para reordenar, rolagem | Guias finas; arrastar continua |
| Empresa por aba e trocar em todas | Seletor à direita das guias, com a opção "usar em todas" |
| Início | Ícone da casa |
| Guia de cada sistema | Menu do usuário, abrindo o guia do sistema em uso |
| Guia de API (IA Talk) | Dentro do guia do IA Talk |
| Mensagens da equipe (IA Service) | Menu do usuário, com número nas iniciais |
| Tema claro e escuro | Sol e lua no menu do usuário, um só para todos os sistemas |
| Alterar senha e Sair | Menu do usuário |
| Ajuda da rotina e Tela cheia das listas | Continuam dentro da rotina |

### Rotinas por sistema

| Sistema | Situação |
|---|---|
| IA Service | 5 grupos. O Radar continua abrindo em outra janela, com o login por WhatsApp |
| IA Command | 9 grupos, com dois subgrupos (ERP Protheus e Agente Local), que o mockup mostra abertos em lista única |
| IA Talk | 3 grupos. Processo separado, com sessão própria |
| IA Licita | 3 grupos. Processo separado, com sessão própria |
| IA Recruit | 5 grupos |
| IA Gestão | 4 grupos. Hoje é uma página só, com seções; precisa de um modo sem o menu dela |
| Master Crypto | Fora da primeira versão. O cartão aparece na Aurora para quem tem acesso e abre o sistema na skin Clássica, com volta ao Início |

As permissões não mudam: cada item continua ligado à mesma rotina de hoje, inclusive os que usam a permissão de outra e os exclusivos do administrador. Esconder no menu não substitui a conferência no servidor, que continua.

## 4. O que precisa ser criado

| Função | O que falta | Tamanho |
|---|---|---|
| Lista única de rotinas | Reunir em um lugar o que está no código de cada menu. É a base do menu, da pesquisa, das favoritas e do "continue de onde parou" | Médio |
| Casca nova | Menu, guias, empresa por guia, endereço por rotina, celular | Grande |
| Login em um passo | Entrar na última empresa usada; se não houver ou não valer mais, na primeira permitida | Médio |
| Logo da empresa no Início | Novo campo "Logo para fundo escuro" no IA Gestão; sem ela, mostra o nome | Pequeno |
| Pesquisa (Ctrl K) | Busca por nome de rotina, só entre as permitidas | Pequeno, depois da lista |
| Favoritas e rotinas recentes | Guardar por usuário no servidor | Médio |
| "Precisa de você" | Uma contagem por sistema, respeitando empresa e permissão | Grande |
| Skin por usuário | Campo no cadastro, no IA Gestão, com a Clássica como padrão | Pequeno |
| Skin do login | Opção geral em Identidade, no IA Gestão | Pequeno |

"Precisa de você" começa com o que já tem origem no IA Service: validações pendentes, homologação e fila de notícias. Cada contagem carrega sozinha; se uma falhar, o Início abre normalmente sem ela.

## 5. Etapas

| Etapa | Situação |
|---|---|
| 0. Inventário das funcionalidades | Feito; faltam as conferências manuais |
| 1. Lista única de rotinas e aparência por usuário | Feito |
| 2. IA Service | Feito, falta aceite |
| 3. Início e login | Feito, falta aceite |
| 4. Favoritas e recentes | Feito |
| 5. IA Gestão, IA Recruit, IA Talk e IA Licita | Feito, falta aceite e teste com a sessão real do Talk e do Licita |
| 6. IA Command | Feito em ambiente isolado; falta avaliação com as três empresas |
| 7. "Precisa de você" | Começou com chamados da pessoa e perguntas agendadas com falha |
| 8. Liberação | Não iniciada. Depende de aceite e de autorização |

Ficou para depois: campo "Logo para fundo escuro" por empresa.

## 6. Riscos e cuidados

| Risco | Cuidado |
|---|---|
| Rotina aberta na empresa errada | A empresa é informada por guia e validada no servidor; testes com duas empresas abertas ao mesmo tempo |
| Entrar em empresa sem acesso pela "última usada" | O servidor confere a permissão a cada entrada |
| Perder regras do login atual | Manter troca obrigatória de senha, bloqueio por tentativas e administrador sem empresa |
| Sessão do IA Talk e do IA Licita ser de uma empresa só | Verificar antes da etapa 5; se for, manter esses sistemas em uma empresa por vez |
| Sistema aberto dentro de outro site (empresas com site autorizado) | Testar o acesso incorporado; manter a casca atual nesses casos até validar |
| Logo atual removida por engano | O campo atual continua: o Radar e o Agente Local também usam |
| Conflito com trabalhos em andamento (Pessoas e CENTRAL) | Pasta de trabalho separada e arquivos novos |
| Testes locais dispararem perguntas agendadas a pessoas reais | Não subir o IAHub local completo; usar ambiente isolado |

## 7. Voltar atrás

- **A própria pessoa:** "Voltar à aparência Clássica", no menu da conta, se a troca estiver liberada.
- **Um usuário, pelo administrador:** escolher Clássica no cadastro dele.
- **Uma abertura:** acrescentar `?skin=classica` ao endereço.
- **Todos:** `IAHUB_AURORA_DESLIGADA=1` no `.env` e reiniciar o serviço.
- **Falha da camada:** a tela volta sozinha para a Clássica.
- Os dados novos ficam em arquivo próprio (`aparencia.json`). A Clássica não usa.
- A publicação segue o pacote único do IAHub, com todos na Clássica.

## 8. Decisões

1. **Skin por usuário no IA Gestão:** pedida em 28/12/2026 e implementada com os nomes Clássica e Aurora. O login é opção geral, em Identidade.
   - Decidido em 28/12/2026: a Clássica é sempre o padrão, e cada pessoa muda para a Aurora e volta quando quiser.
   - O botão nasce bloqueado e é liberado em Identidade, para a publicação não abrir a Aurora a todos de uma vez.
2. **Master Crypto:** decidido em 28/12/2026. Fora da primeira versão, acessível pela Aurora e aberto na Clássica.
3. **Última empresa, favoritas e recentes no cadastro do usuário:** autorizado em 28/12/2026.
