# Pessoas e acessos no IAHub

Regra de projeto para desenvolvedores, revisores e agentes de IA em todos os sistemas, inclusive os novos. Aplica-se à interface, às APIs, a importações, a integrações e às rotinas que criam ou alteram identidades, contatos, vínculos ou permissões.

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

## Revisão e testes

- Demonstre abertura e fechamento da aba sem troca de sistema ou perda da rotina anterior. Verifique também os modelos Padrão e Órbita quando houver alteração visual.
- Teste campos obrigatórios no contexto aplicável, salvamento sem campos de sistemas alheios e preservação dos demais vínculos.
- Teste usuário sem permissão, mudança de empresa durante a edição, chamada direta à API e identificadores compartilhados. Use dados isolados.
- Consulte o [padrão de listagens](padrao-telas-listagem.md) e os [testes de Pessoas e acessos](../apps/IAHUB/tests/pessoas/).
