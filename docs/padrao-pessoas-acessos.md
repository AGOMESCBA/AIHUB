# Pessoas e acessos no IAHub

Regra de projeto para desenvolvedores, revisores e agentes de IA em todos os sistemas, inclusive os novos. Aplica-se à interface, às APIs, a importações, a integrações e às rotinas que criam ou alteram identidades, contatos, vínculos ou permissões.

## Regra de implantação gradual

- Toda rotina nova começa desligada em **Antigo** para todas as empresas. A ausência de configuração, a indisponibilidade da consulta e qualquer resposta sem decisão explícita válida mantêm o fluxo original. Atalhos exclusivos do novo caminho ficam indisponíveis.
- Somente a escolha explícita **Novo** para a empresa e a rotina muda o destino. Nenhuma instalação, atualização, importação, simulação ou habilitação de outra rotina pode ativá-la. Preserve as escolhas já gravadas em reinícios e atualizações.
- Ao voltar para **Antigo**, confira o destino na próxima abertura. Recarregue o sistema para atualizar os atalhos adicionais e feche previamente as abas em edição.
- As sete chaves controlam navegação na homologação. Qualquer autorização futura de gravação operacional deve começar desligada e ser independente das chaves de navegação.
- Em ambiente descartável, teste a matriz de sete chaves antes de qualquer liberação. Ative uma de cada vez, confira as demais e outra empresa, reabra o banco e volte ao padrão.

## Antes de implementar

1. Consulte o [cadastro unificado](../apps/IAHUB/frontend/pessoas/), as [regras e fontes no servidor](../apps/IAHUB/backend/pessoas/) e o fluxo atual do sistema. Identifique o que já existe para pessoa, empresa, telefone, WhatsApp, e-mail, perfil e permissões.
2. Reutilize a pessoa e os campos comuns. Prefira acrescentar uma aba ou seção específica ao cadastro unificado quando a necessidade for própria de um sistema. Mantenha uma única implementação da rotina compartilhada.
3. Registre na tarefa ou na revisão o que será reaproveitado, quais informações pertencem ao sistema e quais validações serão necessárias. Se a reutilização for inviável, documente o motivo, quem mantém cada dado e como evitar duplicidade ou divergência antes de criar um cadastro separado.

## Como deve funcionar

- **Navegação.** Abra Pessoas e acessos em aba interna do sistema em uso, pelo menu ou cartão. Preserve o cabeçalho, a empresa, as demais abas e o trabalho em andamento. A abertura do cadastro não deve trocar o sistema da sessão ou redirecionar para a IA Gestão.
- **Campos obrigatórios.** Valide os dados comuns e as exigências do sistema em que a pessoa está trabalhando. Ao habilitar ou editar um vínculo de outro sistema, valide também as exigências daquele vínculo. Um campo exclusivo de um sistema alheio à operação não pode bloquear o salvamento. Indique na aba e no campo o que precisa ser corrigido.
- **Exemplo.** Se uma rotina do IA Talk exigir celular, indique a pendência ao configurar esse acesso. Um campo de ERP do IA Command só deve ser exigido quando o vínculo ou a operação correspondente o exigir.
- **Segurança.** O IAHub determina o usuário, a empresa e as permissões. Confira no servidor o acesso à rotina, ao sistema, à empresa e à ação, inclusive em chamadas diretas. Revalide o contexto ao salvar. O menu e a URL não concedem acesso. Preserve os limites por empresa, filial e perfil.
- **Identidade.** Celular ou e-mail coincidente é um indício para conferência. Não una pessoas, conceda acessos ou transporte permissões entre empresas automaticamente. Preserve vínculos e dados de outros sistemas.
- **Implantação.** Respeite os limites da fase vigente e as aprovações de segurança e persistência do projeto. Na homologação da Fase 1, propostas e lotes ficam separados dos acessos operacionais. A regra não autoriza migração, publicação ou remoção dos cadastros antigos.

## Homologação das entregas 2.1 a 2.4 e 2.6

O menu fica abaixo da Central de APIs quando ela está disponível. A rotina continua restrita ao ambiente local e às sessões autorizadas pelo IAHub. A referência da edição inclui operador, empresa, sistema, versão das fontes e histórico da empresa.

- Em **Chaves**, as sete rotinas ficam visíveis. As que pertencem a produtos indisponíveis aparecem bloqueadas, sem expor os dados desses produtos. A alternância entre Antigo e Novo está disponível para **IAHub · Usuários e permissões (2.4)**, **IA Service · Números autorizados e Consultores e SoftExpert (2.5)** e **IA Talk · Usuários e papéis (2.6)**. O **IA Command (2.7)** tem três chaves independentes em homologação local. Todas começam em Antigo.
- A chave 2.4 controla a abertura de **Usuários** na IA Gestão local. Com **Antigo** ou sem configuração, abre a grade original. Com **Novo**, abre Pessoas e acessos na mesma empresa. O botão **Contas e permissões do IAHub** dá acesso à administração oficial, inclusive para criar contas. Em uma ficha importada de Usuários, na aba IAHub, escolha a conta pelo identificador de origem. A edição oficial pode afetar várias empresas. Salvar uma ficha local não cria conta, muda senha nem aplica permissões.
- A decisão usa a empresa da sessão e é consultada a cada abertura de Usuários. A coluna Último uso registra a escolha do servidor, sem invalidar edições da ficha. Se a consulta estiver indisponível, a IA Gestão mantém o caminho anterior. Para voltar, selecione **Antigo** e confirme. A próxima abertura usa o cadastro original. As fichas locais são preservadas.
- No IA Service, as duas chaves são independentes por empresa. Em Antigo, Números Autorizados abre o cadastro original. Em Novo, o menu e o cartão de Início abrem Pessoas e acessos na própria aba interna do Service. Consultores e SoftExpert só aparece no menu local em Novo. Ao alterar essa chave por outro sistema, recarregue o shell do Service para atualizar o menu.
- Use os botões do Service na listagem ou na aba IA Service da ficha para abrir os editores oficiais. Salvar a ficha local não cria login, não dispara mensagens e não grava no Service. Salvar nos editores oficiais continua sendo uma operação real do Service. A troca de empresa de Pessoas e acessos usa o cabeçalho do sistema.
- Para voltar, selecione Antigo em cada chave. Feche os editores já abertos e recarregue o Service. A restauração das abas de menu consulta a decisão atual. Em falha da consulta, Números Autorizados mantém a abertura original e o atalho adicional de Consultores fica indisponível.
- No IA Command, **Números autorizados** controla a entrada WhatsApp → Números Autorizados. **Empresas e filiais** controla a entrada Usuários Protheus. **Permissões por módulo** acrescenta um atalho abaixo de Números Autorizados apenas em Novo. O editor oficial de módulos é o próprio cadastro de números. A matriz local não atualiza o Protheus, o SoftExpert, o WhatsApp ou os acessos do chat web.
- No Service e no Command, a troca pelo cabeçalho reavalia as abas abertas pelo menu. A aba Pessoas e acessos acompanha a empresa da sessão. Os editores oficiais abertos de propósito continuam oficiais. Se uma chave for alterada em outra janela, recarregue o shell para atualizar os atalhos. Voltar a Antigo não desfaz operações feitas nos editores oficiais.
- No IA Talk, somente **Usuários e papéis** participa da migração. **Setores e respostas** permanece no Talk, incluindo filas, horários e respostas rápidas. A ficha local continua permitindo indicar os setores do atendente. O menu e os cartões de Início respeitam a decisão por empresa para o administrador da plataforma que entrou pelo IAHub e tem a rotina. Em Novo, abrem a aba interna Pessoas e acessos. Colaboradores, Clientes, Conferência e a aba IA Talk da ficha oferecem acesso aos formulários oficiais. O botão de uma conta específica usa o usuário correspondente ao vínculo importado, se a origem ainda corresponder ao espelho. Para atualizar o vínculo, importe a origem novamente.
- Acesso por telefone, indisponibilidade da central ou divergência de empresa mantêm a tela original do Talk. Ao restaurar a sessão, o Talk consulta novamente as chaves das abas abertas pelo menu para a empresa do cabeçalho. A restauração de formulários oficiais de usuários e setores exige que a permissão continue vigente. Restaurar uma aba com F5 consulta a chave sem registrar novo uso. A troca de empresa pelo cabeçalho sincroniza a empresa selecionada com o IAHub usando a sessão autorizada. Se o IAHub negar a seleção, o Talk tenta desfazer a troca. A chave não concede permissão. Para testar o retorno, selecione Antigo, confirme e entre outra vez pelo menu.
- Em **Importar dados**, selecione as origens. Em **Conferência**, examine as coincidências. Em **Unificações**, escolha a principal e a segunda ficha, confirme a titularidade e justifique. A principal define nome, contato e situação. As abas preservam as demais origens e vínculos. Para desfazer, abra **Unificações** e reverta primeiro a união mais recente daquele grupo.
- Em **Colaboradores** ou **Clientes**, selecione um ou ambos os vínculos. Informe um contato. Nas sessões de IA Talk, IA Service e IA Command, informe celular. Na aba de cada sistema, ative a configuração local para preencher os campos específicos. Os campos de origem ficam disponíveis para consulta. Os contatos por e-mail da ficha local não são importados pelos adaptadores atuais.
- Em **Auditoria**, acompanhe as movimentações da empresa. As edições, uniões, reversões e chaves usam eventos no destino isolado de homologação. Reverter um lote restaura os espelhos daquele lote e mantém o histórico local. Mudanças de titular no espelho podem suspender unificações e exigir revisão. Confira a titularidade antes de reaplicar dados locais. Também é possível começar sem os dados anteriores. A listagem mostra até dez coincidências por pessoa, prioriza pendências e carrega as demais ao abrir a conferência. O histórico de cada ficha inclui também decisões fora dessa amostra.

As integrações 2.4 e 2.6 controlam a entrada na rotina e a abertura dos editores oficiais. A sincronização de fichas com contas operacionais continua pendente. Os valores informados nas abas são validados localmente e não são conferidos nos serviços externos. Nenhuma chave autoriza migração ou publicação.

## Estrutura local preparada para as próximas etapas

As fichas permitem vários vínculos locais em IA Service e IA Command. O modelo continua isolado dos sistemas oficiais.

- IA Service usa Analista ou Gestor para chat web. Consultor também é editável. ID SoftExpert é obrigatório com Chat web ativo. O usuário IAHub deve estar ativo, ter acesso ao Service na empresa e estar disponível para o vínculo. Na mesma ficha, Consultor e Analista ou Gestor podem compartilhar a conta IAHub. Outra pessoa não pode reutilizar essa conta. Escolha os grupos ativos no catálogo da empresa.
- IA Command admite vários papéis do Protheus no mesmo módulo com liberação coerente, além de módulos SoftExpert com código de identidade opcional para Gestor. Tipo, códigos e escopo Protheus são comuns ao número da empresa. O perfil Gestor ou restrito deve respeitar também os espelhos importados do mesmo celular na empresa. A matriz local continua registrando esses valores por linha por compatibilidade. Loja é opcional. A ficha exige empresas e filiais para Chat web ativo. Consultas restritas por filial continuam exigindo escopo comprovado. A identificação de WhatsApp indica a presença do LID sem exibir seu conteúdo.
- Uma prova de titularidade pode reunir origens diferentes do mesmo sistema. Mantenha os dados de cada uma e recuse identificadores repetidos. Não conclua titularidade a partir de um telefone em comum.
- Reimporte os registros em homologação para obter os novos detalhes das fontes. A abertura de uma conta do IA Talk usa o identificador de usuário do vínculo atual. Para espelhos antigos sem esse identificador, mantenha a conferência de versão.

## Prévia e ensaio de nome no IAHub — 3.1 e 3.2

Na homologação local, entre em Pessoas e acessos → Colaboradores → Novo colaborador → IAHub. Escolha **Exemplo fictício · exclusiva**, selecione um cenário, clique em **Gerar prévia** e depois em **Simular na cópia**. Para conferir o impedimento de uma mudança global, escolha **Exemplo fictício · compartilhada**. Volte à listagem sem salvar a ficha.

Em uma ficha importada, escolha **Conta desta ficha** na aba IAHub. O campo **Nome proposto na ficha** acompanha o nome em Identificação nos dois sentidos. A prévia compara o nome importado, o nome lido da origem e a proposta. Os demais campos da ficha não entram no pedido. A simulação é independente de **Salvar ficha** e dos editores oficiais. [Consulte as regras e os resultados do piloto](PESSOAS-FASE-3-1-3-2.md).

## Fase 3.3 — arquivo descartável do IAHub

Na mesma aba, selecione **Aplicar e desfazer em arquivo**, gere a prévia e clique em **Simular na cópia**. [Escopo, testes de recuperação e limites](PESSOAS-FASE-3-3.md).

## Fase 3.4 — piloto de nome

As sete rotinas mantêm a navegação e a gravação separadas. A coluna Gravação nasce em Desligada. Só a rotina Usuários e permissões do IAHub possui um piloto de escrita. O servidor local e a empresa precisam autorizar o piloto. Voltar para Antigo desliga a escrita. [Consulte os limites, testes e a recuperação](PESSOAS-FASE-3-4.md).

## Revisão e testes

- Demonstre abertura e fechamento da aba sem troca de sistema ou perda da rotina anterior. Verifique também os modelos Padrão e Órbita quando houver alteração visual.
- Teste campos obrigatórios no contexto aplicável, salvamento sem campos de sistemas alheios e preservação dos demais vínculos.
- Teste usuário sem permissão, mudança de empresa durante a edição, chamada direta à API e identificadores compartilhados. Use dados isolados.
- Consulte o [padrão de listagens](padrao-telas-listagem.md) e os [testes de Pessoas e acessos](../apps/IAHUB/tests/pessoas/).
