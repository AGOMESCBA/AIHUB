# Pessoas e acessos — 3.4 • Nome da conta IAHub

## Estado da entrega

Desenvolvimento e testes em cópias descartáveis. A auditoria externa está pendente. Não ativar na base de testes nem publicar nesta etapa.

| Navegação | Gravação | Resultado |
| --- | --- | --- |
| Antigo | Desligada | Cadastro anterior |
| Novo | Desligada | Cadastro unificado local, sem escrita na conta |
| Novo | Ligada | Prévia e confirmação do nome de uma conta elegível, somente no IA Gestão com o piloto local liberado |
| Antigo | Ligada | Combinação recusada pelo servidor |

A autorização técnica adicional é IAHUB_PESSOAS_GRAVACAO_NOME. Somente o valor literal 1 permite ao servidor local disponibilizar o gravador. O valor padrão é desligado. A configuração não foi criada no .env. A origem do arquivo é fixa no servidor e a API não aceita caminhos. Os testes injetam arquivos próprios no serviço isolado.

## Controles e operação

1. O administrador com acesso à empresa e ao IA Gestão encontra a coluna Gravação em Pessoas e acessos → Chaves. As outras seis rotinas permanecem sem escrita. A navegação precisa estar em Novo para permitir Ligar gravação em Usuários e permissões.
2. Na ficha importada, a aba IAHub oferece Alterar nome do IAHub quando o piloto está liberado. A edição da conta é separada de Salvar ficha e da simulação. A saída de uma ficha local alterada pede confirmação de descarte.
3. Conferir alteração mostra empresa, conta, nome atual e proposta. A prévia vale dez minutos e fica vinculada à empresa, operador, versão da chave, ficha, lote e conteúdo da conta. Até 100 prévias vigentes por operador e empresa. Confirmar gravação altera exclusivamente o nome.
4. A aba Auditoria registra operador, horário, conta, identificador da operação e resultado. Os nomes não são copiados para o diário de operações. O espelho de origem já existente no lote é necessário para a reversão.
5. Reverter nome do IAHub usa nova prévia e confirmação. A conta deve continuar exclusiva, ativa e íntegra. Uma edição posterior divergente impede a reversão. A listagem local continua sendo um espelho e depende de atualização da importação.
6. Desligar gravação ou voltar para Antigo bloqueia inclusive reversões. A desativação não desfaz nomes já confirmados. Trocar outra vez para Novo não religa a escrita.

## Integridade e recuperação

- O diário HUB_OperacaoNome registra a intenção antes da substituição do arquivo. Uma transação imediata do destino serializa o controle e a gravação. O mesmo gravador de usuarios.json do cadastro antigo relê o arquivo sob a trava comum e compara o conteúdo da conta antes de alterar o nome. Não usa a rota PUT de formulário completo.
- Na abertura do serviço com o piloto disponível, uma intenção pendente é comparada com a conta. O estado final é aplicada se coincidir com o resultado previsto, interrompida se coincidir com a versão inicial ou conflito em caso de divergência. A recuperação não reescreve a conta. Conflitos exigem revisão. Não se presume atomicidade conjunta de JSON e SQLite.
- Um formulário legado aberto antes da mudança ainda pode enviar dados antigos ao salvar. A trava protege a operação no servidor, sem garantir a versão desde a abertura do formulário. Escritores externos que não usem a trava, queda de energia e SQL Server ficam fora da validação atual.
- Em caso de interrupção antes da substituição, arquivos temporários do gravador antigo podem sobrar junto ao arquivo de destino. Avaliar limpeza controlada, permissões e retenção antes de liberar uso operacional.

## Verificação

Usar bloqueio de rede, TDN bloqueado e agendamentos desativados. Testes em apps/IAHUB/tests/pessoas/fase34.test.js e fase34-tela.test.js, além de simular-base-local.js --simular e da suíte de Pessoas. A simulação copia o espelho em modo de leitura e usa conta descaracterizada, verificando o conteúdo completo após aplicação e reversão. A execução do shell deve usar diretório temporário.
