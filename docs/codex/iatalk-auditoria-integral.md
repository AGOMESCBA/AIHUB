# IA Talk — auditoria integral e retenção

## Escopo decidido

- Registrar as interações individuais efetivamente atendidas pelo IA Talk e as interações dos grupos classificados como corporativos e ativos. Grupos somente detectados não têm conteúdo gravado.
- Em canal compartilhado, não incluir conversas atendidas exclusivamente pelo IA Command. A captura para auditoria não deve alterar a decisão de roteamento nem os fluxos do IA Command.
- Incluir respostas feitas pelo celular quando puderem ser vinculadas com segurança a um atendimento do IA Talk; não atribuir automaticamente mensagens ambíguas a um atendimento.
- Manter o material sem expiração automática. A futura limpeza manual deve alcançar mensagens individuais ou de grupos, por período ou todos os grupos, com autorização de administrador da plataforma ou da empresa dentro do respectivo escopo, confirmação explícita e registro da ação.
- A limpeza atinge somente dados ativos; backups antigos são preservados e podem restaurar registros removidos.
- Manter após a limpeza somente a referência técnica necessária para impedir reimportação e a trilha da ação, sem preservar o conteúdo apagado.
- Este documento não autoriza uma limpeza real, implantação ou migração em produção.

## Constatações verificadas no código

1. `backend/canais/supervisor.js:_receber` pode descartar mensagens fora da lista de teste e atualiza `recebido_ate` antes da gravação do atendimento.
2. `backend/atendimento/servico.js:receber` só abre/atualiza o atendimento quando o uso do canal, empresa, setor e identidade do remetente são válidos. No modo compartilhado, depende de decisão do IA Command; falta de identificação pode impedir a gravação.
3. `backend/provedores/wweb.js:_receber` ignora mensagens próprias individuais. O fluxo de grupos observa mensagens próprias e recebidas, mas a captura está sujeita ao vínculo e à classificação do grupo.
4. O provedor possui limites de recuperação de conversas individuais, ignora alguns tipos de evento e depende do que o WhatsApp disponibiliza. Identificação ambígua, desconexão, erro de gravação ou perda de eventos podem criar lacunas. Não há base para prometer captura perfeita.
5. O armazenamento de anexos aceitava até 16 MB e tipos específicos. Falha, tamanho ou tipo podem produzir registro de indisponibilidade em vez de arquivo. Arquivos já apagados não são recuperados pela mudança de retenção.
6. O backup rápido do IA Talk inclui banco e chave, mas não as mídias; o backup completo também inclui mídias e sessões. A política operacional de backup precisa ser revista antes de considerar os anexos protegidos.
7. Mensagens e anexos podem estar relacionados em `conversa_itens`, `conversa_mensagens`, `mensagens`, `mensagem_observacoes` e `midias`. Uma limpeza correta deve considerar todos os vínculos, mensagens pendentes e arquivos, além de impedir que a recuperação volte a importar conteúdo apagado. Backups e cópias externas exigem tratamento próprio.

## Alteração local iniciada

`backend/midias/armazem.js` mantém anexos existentes sem expiração automática e deixa de negar acesso apenas por uma data antiga. `backend/servidor.js` não agenda mais limpeza por prazo. Arquivos ausentes são indicados como indisponíveis. A mudança não reconstitui arquivos já removidos.

O atualizador solicita backup completo e confere a presença e o tamanho das mídias e da chave antes de parar os serviços. A cópia de arquivos com o serviço ativo não substitui um teste de restauração completo nem garante que anexos já ausentes na origem sejam recuperados.

**Retorno de versão:** a migração 19 altera as datas dos arquivos ativos e protege futuras gravações no banco migrado, inclusive feitas por código antigo. Essa proteção não existe em backups anteriores à migração e não protege uma instância antiga que já esteja executando durante a migração. Em caso de falha, manter o serviço parado e preservar banco, chave e mídias; testar o retorno em cópia isolada antes de qualquer uso. Não restaurar dados antigos sem avaliar as alterações posteriores.

## Trabalho ainda necessário

- Projetar e implementar captura durável de entradas e saídas efetivamente atribuídas ao Talk, sem avançar pontos de recuperação antes de confirmação de gravação; lidar com repetição, concorrência e eventos de identidade desconhecida sem misturá-los.
- Preservar separação entre empresas e grupos e não interferir no roteamento do IA Command; testar os cenários das três empresas em ambiente isolado.
- Registrar lacunas, falhas de captura e anexos indisponíveis de modo consultável; avaliar recuperação respeitando limites reais do provedor.
- Implementar limpeza manual com prévia, filtros, proteção de envios pendentes, confirmação, trilha auditável, isolamento e tratamento consistente entre banco e arquivos. Impedir reimportação do que foi limpo e esclarecer o tratamento de backups.
- Definir e testar backup completo, restauração e plano de retorno; validar o comportamento com aparelhos e ambiente reais antes de apresentar a solução como pronta.
