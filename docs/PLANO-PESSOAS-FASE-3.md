# Pessoas e acessos — Fase 3

Plano de gravação operacional gradual • 28/12/2026 • Proposta para homologação

## Decisão de partida

As sete chaves Antigo/Novo continuam controlando a navegação. A escolha de Novo, a importação de um lote e a unificação de duas fichas não autorizam escrita nas origens. Os editores oficiais mantêm seus efeitos atuais. A ficha unificada deve informar claramente o que foi salvo localmente, o que está pendente e o que foi confirmado na origem.

Proponho iniciar com uma prévia sem gravação. O primeiro ensaio será corrigir apenas o nome de uma conta IAHub sintética com vínculo em uma única empresa. Uma segunda conta compartilhada por duas empresas deve interromper o ensaio e indicar o impacto. Não usar dados reais nos exemplos. O piloto operacional depende de autorização específica para persistência e segurança e de nova revisão dos resultados. Este documento não cria tabelas, rotas, parâmetros ou permissões.

## Entregas e critérios de aceite

| Etapa | Entrega | Evidência para avançar |
| --- | --- | --- |
| 3.1 | Prévia por empresa, sistema, registro e campo. Comparar a proposta, o espelho importado e a leitura atual da origem. | Listar diferenças, conflitos e dependências. Demonstrar zero gravações e nenhuma chamada externa. |
| 3.2 | Simulador de aplicação e retorno em bancos descartáveis. Executar uma operação por vez, com repetição segura e conferência posterior. | Duplo clique, falha entre etapas, reinício, troca de empresa e mudança concorrente conservam os registros corretos. Confirmar por releitura independente. |
| 3.3 | IAHub. Exercitar primeiro o nome de uma conta existente. Avaliar separadamente criação, contato, vínculo empresarial, inativação e permissões. | Alterar somente o campo aprovado. Login, senha, perfil, situação, empresas, sistemas e dados ERP permanecem iguais. Contas globais exigem avaliação própria. |
| 3.4 | IA Service. Reconciliar identidade da plataforma, consultor, chat web e grupos. | Preservar consultores.id, vínculos e preferências. Falhas após cada escrita deixam resultado verificável e recuperação ensaiada. |
| 3.5 | IA Talk. Separar dados do usuário global e do membro da empresa. | Manter IDs, usuários de outras empresas, atendimento em curso e acesso por telefone. Validar as regras oficiais de inativação e revogação. |
| 3.6 | IA Command. Tratar separadamente dados do número, módulos por ERP e escopo Protheus. | Validar os dois modelos de empresa, as três operações em produção por cenários representativos isolados e os casos de LID. Nenhuma ampliação de privilégio implícita. |
| 3.7 | Auditoria independente e decisão de piloto por operação. | Matriz de testes e riscos, responsáveis, capacidade de interromper novas operações e retorno comprovado. Definir explicitamente a empresa e a operação autorizadas antes do piloto. |

Até a autorização de escrita, inclusive nos ensaios 3.3 a 3.6, usar somente ambientes descartáveis. A base local espelhada pode fornecer dados de leitura. Não presumir que as cinco empresas do espelho representam exatamente as três operações produtivas. Publicação e SQL Server continuam decisões separadas.

## Regras da prévia

1. Revalidar sessão, operador, empresa, sistema de origem e acesso à rotina de destino no servidor. Abrir a central pelo menu não amplia direitos. Repetir a validação ao confirmar e ao retomar uma operação interrompida.
2. Resolver cada destino pela empresa, entidade e identificador estável de origem. Manter todos os vínculos durante unificações. Telefone, e-mail e nome são sinais de conferência. Nunca usá-los sozinhos para selecionar uma conta, criar acesso ou transferir titularidade.
3. Distinguir campo omitido, limpeza solicitada e valor informado. Campo ausente permanece intacto. Um valor mascarado ou uma legenda de exibição não pode ser convertido em dado operacional. A origem oficial permanece responsável por credenciais, permissões, IDs e vínculos técnicos.
4. Comparar o valor do espelho, o atual e o proposto. Se o atual já corresponde ao proposto, informar que a mudança já está aplicada. Se a origem mudou desde a leitura, exigir nova prévia. Se faltam dados, titularidade ou escopo, bloquear o item com motivo específico.
5. Mostrar sistemas e empresas afetados, valores permitidos ao operador, efeitos indiretos e campos preservados. Não incluir credenciais, tokens, LID bruto ou dados pessoais desnecessários em logs e relatórios. Nunca transformar uma proposta local antiga em operação automática.

### Exemplo de aceite da 3.1

| Situação simulada | Resultado esperado |
| --- | --- |
| Conta da empresa A, nome importado e atual iguais, nome proposto diferente | Prévia com uma mudança e zero gravações |
| Nome já aplicado na origem | Nenhuma alteração necessária |
| Origem editada desde a importação | Conflito com orientação para atualizar |
| Conta global ou compartilhada entre A e B | Bloqueio no primeiro piloto e indicação do impacto compartilhado |
| Mesmo celular em duas fichas sem vínculo comprovado | Conferência manual, sem escolha automática |
| Origem ausente, permissão retirada, sessão ou empresa alterada | Recusa sem retornar dados de outro escopo |
| Proposta inclui perfil, telefone, senha ou empresa no piloto de nome | Recusa da operação fora do escopo |

## Verificações técnicas por produto

- **IAHub.** [Cadastro de usuários](../apps/IAHUB/backend/usuarios/routes.js) e [acessos por sistema](../apps/IAHUB/backend/sistemas/routes.js). A edição monta vários campos com valores padrão. Enviar somente o nome à rota atual pode alterar perfil, situação, empresas e outros dados. Antes de integrar, definir uma operação restrita que preserve campos omitidos sob controle de concorrência e reutilize as validações oficiais. Não copiar credenciais para a central.
- **IA Service.** [Números autorizados](../apps/IA%20Service/backend/routes/numeros-autorizados-routes.js). A gravação do número, a sincronização de consultor e a atualização dos grupos podem terminar com resultados diferentes. Há falhas registradas em log e retorno com gruposErro. Conferir cada destino mesmo com HTTP de sucesso. Ensaiar a mesma conta IAHub para Consultor e Analista da mesma pessoa, tentativas de reutilização em outra pessoa, grupos inativos e exigência de ID SoftExpert no chat.
- **IA Talk.** [Administração](../apps/IA%20Talk/backend/rotas/admin.js). Preservar usuarios.id e membros.id. A inativação confere atendimentos em andamento e pode revogar autorizações por número. Não contornar a transação oficial nem reativar permissões automaticamente ao desfazer. Manter Setores e respostas fora do escopo.
- **IA Command.** [Rotas administrativas](../apps/IA%20Command/modules/admin-routes.js) e [regras de domínio](codex/ia-command.md). A edição individual do número exclui permissões e ativação dessa operação. Não substituir por atualização global de contatos. Preservar whatsapp_allowed_numbers.id, referências numero_id, wa_lid, agendamentos, grupos e matriz whatsapp_numero_modulos. Testar Gestor e restrito, vendedor, aprovador e cliente simultâneos, códigos divergentes, módulos SoftExpert e permissões de chat web. Em TRADICIONAL e LOBO_GUARA, usar dados sintéticos com grupos distintos, códigos de filial iguais, empresas não vinculadas e escopo ausente. Conferir acesso efetivo antes e depois, inclusive fora da empresa selecionada.
- **Central.** [Leitura e referência](../apps/IAHUB/backend/pessoas/central.js), [espelhos](../apps/IAHUB/backend/pessoas/fontes.js) e [eventos locais](../apps/IAHUB/backend/pessoas/fase2.js). A referência da Fase 2 ajuda a detectar edição obsoleta. A confirmação operacional também precisa revalidar o destino dentro da operação de escrita. Reverter um lote local não reverte sistemas oficiais.

## Aplicação e recuperação propostas para a 3.2

- Começar com um único destino e um único campo. Uma autorização operacional futura deve ser restrita por empresa, sistema e operação, desligada por padrão e independente das sete chaves. Não adicionar modo Observar.
- Vincular a confirmação à prévia exata e usar um identificador de operação único. Antes de repetir após timeout ou reinício, consultar o resultado anterior e reler a origem. Reutilização do identificador com outra proposta deve ser recusada.
- Em cada origem, validar a versão e gravar de forma atômica quando o mecanismo permitir. Para bancos distintos ou arquivos JSON, planejar controle de concorrência e recuperação específicos. Não prometer uma transação única entre todos os sistemas.
- Quando houver mais de um destino, registrar o resultado de cada etapa e interromper dependências ao detectar falha. Mostrar o que foi concluído, o que ficou pendente e qual conferência é necessária. Só compensar uma mudança se o valor atual ainda corresponder ao que foi escrito e se a compensação for autorizada e segura. Preservar alterações posteriores de terceiros.
- Testar queda antes da gravação, depois da gravação e antes da confirmação, perda de sessão, mudança de empresa, resposta duplicada, falha parcial e nova edição antes do retorno. Interromper novas operações em caso de divergência. Voltar o menu a Antigo não desfaz dados.
- A decisão de armazenar histórico operacional, estados de recuperação ou novos controles de autorização requer aprovação prévia. Definir retenção, acesso, minimização e trilha de auditoria antes de persistir qualquer novo dado.

## Saída esperada

Cada entrega deve registrar o cenário, o resultado esperado e observado, as alterações efetivas, os campos preservados, o teste de retorno e os riscos restantes. Antes de uso real, exigir revisão independente e autorização expressa. Os resultados de navegação da Fase 2 não comprovam gravação operacional segura.
