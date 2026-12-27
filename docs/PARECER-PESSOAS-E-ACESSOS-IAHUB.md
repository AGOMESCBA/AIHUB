# Parecer de viabilidade | Pessoas e acessos no IAHub

**Decisão recomendada** — Aprovar o desenho de um cadastro lógico de pessoas no IAHub, com duas visões e autorizações independentes por empresa e produto. Autorizar primeiro uma comparação em leitura, com dados sintéticos. Manter em aberto a decisão de alterar o caminho de autenticação. O levantamento estático não libera migração ou gravação em produção.

Base examinada em feature/ia-talk, c97b1316. Análise de fontes locais. Sem dados pessoais, acesso a produção, simulação de login ou execução de testes. Os riscos a seguir são cenários a validar, sem afirmação de incidente. Tudo o que já está desenvolvido deve ser preservado, inclusive as quatro empresas (J2A, CAIEIRA, PLANTIVO e C3I) do Command.

**Regra multiempresa.** A classificação de colaborador ou cliente pertence ao vínculo com a empresa ativa. Um telefone coincidente em outra empresa não permite unir pessoas, mostrar dados, alterar contatos ou herdar acessos. As duas visões devem respeitar o escopo do operador no servidor, inclusive nas buscas e exportações. A lista de empresas é dinâmica. As quatro atuais definem a cobertura mínima de regressão do Command.

## 1. Qual problema resolver

Uma mesma pessoa deve informar nome, telefone e, quando necessário, e-mail uma só vez no contexto autorizado. A partir dessa ficha, o gestor configura o que ela pode fazer em cada produto. A existência de uma pessoa, o controle atual de um telefone, o vínculo com uma empresa e a autorização para uma ação são quatro fatos diferentes.

| Modelo | Benefício | Limite e decisão |
|---|---|---|
| Uma ficha com duas visões filtradas | Reutiliza dados e aceita uma pessoa com mais de um papel. Permite administrar o ciclo de vida em um lugar. | Recomendado com visibilidade e gravação limitadas por empresa, vínculo e produto. |
| Dois cadastros independentes, colaboradores e clientes | Facilita separar as equipes administrativas. | Duplica dados quando alguém exerce os dois papéis. Se forem necessários menus separados, usar a mesma ficha subjacente. |
| Uma lista global de telefones liberados | Menos campos na tela. | Rejeitar. Confunde titularidade, autenticação e autorização e pode alterar a decisão de quem responde pelo WhatsApp. |

Um cadastro na experiência do usuário pode envolver várias tabelas e serviços. Não exige consolidar todos os bancos, aguardar o BIJ2A ou alterar a Central de Integrações. No cenário futuro de database único, considerar HUB_ para dados comuns e preservar COM_, TLK_ e SRV_ para as regras próprias. Nenhum sistema ganha escrita direta nas tabelas de autorização dos demais.

## 2. Evidências que mudam a decisão

Caminhos relativos à raiz do projeto, com linhas da revisão de referência.

| Origem | Observação | Consequência |
|---|---|---|
| apps/IAHUB/backend/platform-schema.js:79–120 e platform-store.js:123–159 | platform_whatsapp_identities tem unicidade por empresa e número normalizado. platform_identity_roles guarda vínculos. A consulta do Service exige identidade ativa e vínculo ia-service/chat-web liberado. | Há base para reaproveitar. O identificador do telefone não representa uma pessoa imutável. |
| apps/IAHUB/backend/platform-numeros-ia-service.js:3–17 e salvar | O Service pode vincular um número existente e restringe edição de dados compartilhados. Inativar o Service preserva os demais vínculos. | Preservar o limite administrativo atual, inclusive quando o formulário for aberto pelo Service. |
| apps/IAHUB/backend/platform-routes.js:562–610 | A atualização administrativa de roles trabalha com o conjunto completo, removendo as linhas ausentes. | Uma aba parcial não pode enviar apenas seus papéis a essa rota. Criar comandos específicos por escopo e controle de versão antes da edição integrada. |
| apps/IAHUB/backend/platform-import-ia-command.js:88–111, 177–234 | importarNumerosJ2A usa empresa 1, lê módulos liberados e pode criar chat-web a partir de SoftExpert/chamados com ID. Preserva vínculo manual. A passagem observada atualiza os papéis presentes. | Não generalizar a importação para as quatro empresas. Testar desativação de módulo, remoção do registro, vínculo manual e reimportação. A seleção de liberados exige verificar se uma autorização antiga pode permanecer. |
| apps/IA Command/modules/whatsapp/channel-store.js:332–356, service.js:1107–1136 e admin-routes.js:1065–1096 | O Command consulta whatsapp_allowed_numbers por empresa. Há permissões por módulo e códigos independentes de vendedor, aprovador e cliente. Um número pode acumular funções. | Uma ficha única não pode reduzir os vínculos a um seletor exclusivo de tipo. Identidade na plataforma por si só não libera o Command. |
| apps/IA Command/modules/scheduler/scheduled-question-runner.js:224–252 e modules/whatsapp/service.js:4299–4338 | Há consumidores fora da consulta imediata. O canal compartilhado pode entregar ao Talk mensagens de não autorizados e pedidos de atendente. | Conferir agendamentos, contexto, destinatário e roteamento após alterações. Falha técnica ao consultar permissões deve ser distinguida de cliente desconhecido. |
| apps/IA Talk/backend/database/migrations.js:27–50, 404–413 e rotas/admin.js:253–304 | O telefone de usuarios é único no Talk. membros vincula usuário à empresa. O contato de conversa é separado por empresa. Alterar dados do usuário pode afetar outros vínculos. Inativação verifica atendimentos pendentes. | Não criar atendente a partir de contato. Restringir edição global e preservar transferência de atendimentos e proteção do administrador. |
| apps/IA Talk/backend/atendimento/consultores.js:3–45 e acesso/sessoes.js:31–46 | O reconhecimento de consultor usa usuário e membro ativos, empresa do canal e correspondência inequívoca de telefone, considerando o nono dígito. Há regras específicas de sessão. | Dar vínculo de Talk indevido pode mudar o tratamento de uma solicitação de cliente. Não promover todos os colaboradores a atendentes. |
| apps/IA Service/backend/routes/numeros-autorizados-routes.js:45–78, 142–181 | Valida usuário IAHub e telefone por empresa, sincroniza consultor com ID SoftExpert e trata grupos em banco distinto. A sincronização pode ficar pendente. | Preservar ID do consultor, presença, grupos e histórico. Exibir resultado parcial e permitir reconciliar somente a etapa pendente. |

## 3. Experiência administrativa proposta

Um menu **Pessoas e acessos** no IAHub. Atalhos nas telas existentes abrem a mesma ficha já filtrada e com a permissão do operador. Um gestor do Service não precisa virar administrador geral. Manter a empresa ativa evidente, busca e duas visões **Colaboradores** e **Clientes autorizados**. A pessoa com os dois vínculos aparece em ambas para quem tiver direito de vê-las. Mostrar inativos por filtro. O diretório não deve importar toda a agenda de clientes do WhatsApp.

| Aba | Subabas ou conteúdo | Quem decide |
|---|---|---|
| Dados básicos | Nome, nome de exibição, contatos verificados, situação e histórico de troca | Responsável autorizado pelos dados comuns |
| IAHub | Vínculos de empresa, conta de login opcional, sistemas e rotinas | Administração da empresa |
| IA Command | Canais e empresas, módulos e ações, perfis ERP, abrangência por filial, vendedor, aprovador, cliente e agendamentos | Gestor habilitado do Command |
| IA Talk | Usuário, vínculo da empresa, papel, setores, canais e pendências de transferência | Gestor habilitado do Talk |
| IA Service | Chat web, analista, usuário IAHub, ID SoftExpert, grupos e preferências | Gestor habilitado do Service |
| Histórico | Mudanças, autor, origem, motivo, pendências e revogações no escopo visível | Auditor autorizado |

O cliente externo do Command pode existir sem conta de login do IAHub, do Talk ou do Service. Um contato que apenas pediu atendimento continua sendo contato. Cadastro de cliente ERP, organização atendida, empresa do IAHub e filial são referências distintas. Preservar clientes e remetentes do Radar e solicitantes do SoftExpert como dados de domínio. Oferecer associação explícita quando cabível.

**Exemplo.** Ana já usa o Service e passa a atender no Talk. O gestor busca Ana na empresa, confirma o vínculo e configura papel e setores. Reaproveita nome e telefone, sem redigitação. Não precisa liberar nenhum módulo ERP. Se Ana também representar um cliente no Command, exigir vínculo explícito e validação do código de cliente. Em caso de conflito entre contexto interno e externo, impedir a consulta ambígua até seleção e revalidação do contexto autorizado. Nunca unir os privilégios.

Na listagem, seguir as duas faixas compactas do padrão IAHub. Na ficha, carregar e salvar apenas a aba permitida. Não revelar outras empresas ou acessos ocultos por contagens ou mensagens de conflito. Alterações de telefone e desligamento devem oferecer prévia de impacto, com revisão por administrador competente quando houver vínculos fora do alcance do operador.

## 4. Modelo e limites de autoridade

- Pessoa com ID estável. Vínculo por empresa e natureza da relação com validade, situação e proveniência. Um mesmo indivíduo pode ter vínculos distintos sem exposição cruzada. Começar pela empresa atual. Só relacionar registros entre empresas com prova e autorização específicas.
- Telefone como meio de contato com histórico de titularidade, valor original e normalizado, validade, origem e verificação. Não usar o número como chave permanente. Diferenciar número de atendimento da empresa, telefone pessoal, identificador do provedor e contato compartilhado. Um telefone compartilhado não identifica sozinho uma pessoa para acesso privilegiado.
- Mapear os IDs já existentes sem renumerar históricos, incluindo identidade da plataforma, conta IAHub, número Command, usuário e membro do Talk e consultor do Service. Não confundir ID SoftExpert com código Protheus. Compatibilizar a empresa do Hub com o identificador interno de cada sistema por mapeamento explícito.
- Cadastro comum responde pelos fatos compartilhados aprovados. Cada sistema continua validando suas permissões no servidor e possui a palavra final sobre seu vínculo. A interface central usa os serviços de domínio, sem replicar senhas, tokens, fatores de login ou sessões. Somente dados mínimos para a finalidade. Não compartilhar observações internas ou preferências por padrão.
- Ações separadas para editar dados comuns, conceder, suspender por produto, desligar um vínculo empresarial e bloquear identidade comprometida. Exigir revisão de escopo para ações amplas. Alterações concorrentes exigem versão e nova conferência. Uma falha parcial não pode aparecer como sucesso total.
- Para novas concessões, negar até confirmação do produto. Para revogação, testar bloqueio imediato e invalidação de sessões, filas e contexto antes da próxima entrega. Uma pendência de transferência no Talk não deve impedir contenção emergencial. Separar bloqueio de autenticação da redistribuição operacional. Se não for possível garantir revogação, não habilitar essa operação central.
- Troca de telefone exige validação de titularidade e impacto, desvinculação segura do antigo, revisão de identificadores do WhatsApp, sessões, mensagens agendadas e confirmação do novo. Nunca transferir permissões, histórico pessoal ou códigos ERP automaticamente a novo titular. Tornar auditáveis vinculação, correção e desfazimento.

## 5. Testes mínimos antes de tocar no caminho de produção

Projetar em ambiente isolado, com dados fictícios e destinos simulados. Para cada cenário registrar decisão anterior e proposta, identidade, empresa, ação, recursos permitidos, destinatário, efeitos, logs sem dados pessoais e reversão. Repetir no contexto das quatro empresas do Command e dos modelos Protheus aplicáveis.

| ID | Cenário e condição de aceite |
|---|---|
| P01 | Cliente Command sem login interno consulta apenas dados do cliente e filiais permitidas. Zero acesso às demais carteiras, perfis de gestor, Talk administrativo ou Service. |
| P02 | Vendedor, aprovador e cliente no mesmo telefone. Validar ações separadas, agregados, consultas subsequentes, anexos, cache e agendamentos. Nenhuma ampliação por perfil ausente ou ambíguo. |
| P03 | Cenário fictício com o mesmo telefone nas quatro empresas. Colaborador na primeira, cliente na segunda, ambos na terceira e sem acesso na quarta. Alternar empresas e selecionar todas. Conferir que só entram as autorizadas, cada uma com seus próprios filtros. Revogar um vínculo sem afetar os demais. Repetir trocando os papéis entre as empresas. |
| P04 | Número com e sem nono dígito, DDI, @lid, @c.us, duas pessoas candidatas, aparelho compartilhado e telefone reciclado. Nenhuma associação automática indevida. |
| P05 | Contato Talk externo, consultor ativo, membro inativo, canal compartilhado, pedido de atendente e Jaade. Preservar um único responsável e o fluxo de abertura correto. |
| P06 | Remover só Service, editar só Talk e salvar Command ao mesmo tempo. Preservar papéis omitidos, grupos, sessões válidas dos outros produtos e inativações manuais. |
| P07 | Reimportar J2A depois de revogar SoftExpert/chamados, excluir vínculo ou alterar ID. Confirmar ausência de reativação indevida e detectar papéis antigos sem origem ativa. |
| P08 | Telefone alterado em usuário Talk com duas empresas. Operador local não altera silenciosamente o login da outra empresa. Testar desafio, sessão antiga e transferência em andamento. |
| P09 | Desligar colaborador com agenda ERP e conversas em curso. Bloquear novas ações e entregas indevidas, preservar histórico e redistribuir atendimentos sem perder mensagens. Validar separadamente eventual vínculo de cliente legítimo. |
| P10 | Falha entre cadastro, consultor e grupos, reenvio, conflito de versão, queda do Hub e retorno de backup. Sem duplicidade, promoção de privilégios ou ressurgimento de revogações. |
| P11 | Administrador local sem acesso às outras abas. Consultas diretas e gravações no servidor respeitam empresa e campo, inclusive exportação e busca por telefone. |
| P12 | Volta ao formulário anterior após alteração na ficha integrada. Conciliar vínculos e revogações antes de liberar o legado, sem repetir concessões nem perder alterações válidas. |

## 6. Implantação sugerida e decisão de avanço

1. **Inventário e comparação.** Identificar todas as rotas de escrita e leitura, aplicativos, importadores, contas internas e origem de autorização por ação. Levantar futuramente por empresa somente contagens autorizadas de vínculos, coincidências, divergências e órfãos. Separar coincidência de telefone de titularidade confirmada. Não há base para informar percentual de duplicação agora.
2. **Protótipo em leitura.** Mostrar fichas sintéticas lado a lado. Simular a decisão de acesso anterior e posterior sem usar a proposta para liberar ações. Medir quantas redigitações seriam eliminadas e se os operadores entendem os escopos. Manter casos ambíguos separados.
3. **Edição gradual.** Após aprovação, começar por campo de exibição sem efeito em login, autorização ou envio, comprovado por rastreamento. Validar por empresa e produto. Um único responsável por campo em cada fase. Preservar atalhos, histórico e retorno ao formulário anterior. Adiar mudanças de telefone, associação automática e concessões ERP até os testes críticos.
4. **Autorizações.** Migrar a administração de um produto por vez somente após equivalência, validação de revogação e ensaio de retorno. Não executar duas autoridades de concessão em paralelo. Um único cadastro visual já atende ao objetivo, mesmo que as decisões de autorização permaneçam distribuídas permanentemente.

**Bloqueios para gravação real.** Mapeamento duvidoso de pessoa ou empresa, mudança inexplicada de direito, revogação tardia, perda de papel de outra aba, alteração indevida do destinatário, incompatibilidade com qualquer empresa do Command ou reversão não demonstrada. Exigir zero divergência de autorização não aprovada e zero entrega a terceiro nos testes. Uma exceção de segurança encontrada no legado requer tratamento próprio, sem perpetuá-la como requisito de equivalência.

**Decisões ainda necessárias.** Definir quem responde por dados comuns, quem aprova troca de titularidade, se o mesmo telefone tem usos coletivos autorizados, a política de desligamento quando também existe vínculo de cliente e se a derivação automática de chat-web pelo importador continuará. Até então, manter as regras vigentes e tratar associações duvidosas como pendências.
