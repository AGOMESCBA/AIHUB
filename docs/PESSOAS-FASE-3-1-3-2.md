# Pessoas e acessos — prévia e simulação de alteração de nome

## Escopo

O piloto reutiliza a aba IAHub, o formulário, a identificação da empresa e as proteções da central local. Só aceita o nome de uma conta existente do IAHub. A consulta verifica o identificador da origem, a empresa exclusiva, a situação da conta, as pendências de titularidade e as diferenças entre espelho e fonte atual. A demonstração cria um exemplo fictício identificado na própria interface. Não importa contas nem cria colaboradores.

Os sete controles Antigo/Novo permanecem exclusivos da navegação. O ensaio não chama os editores oficiais, não registra eventos de alteração de conta e guarda os metadados do ensaio apenas na homologação local.

## Ensaios

| Cenário | Resultado esperado |
| --- | --- |
| Aplicar e desfazer | Uma alteração, repetição sem duplicação e releitura após retorno |
| Falha antes de confirmar | A transação interrompida é desfeita e a operação pode ser repetida |
| Resposta perdida | O registro já confirmado é reconhecido ao reabrir a imagem SQLite |
| Edição concorrente | A mudança posterior impede a compensação e permanece na cópia |

O simulador cria uma base SQLite em memória com nome e identificador do ensaio, campos de controle sintéticos e uma segunda empresa fictícia. A recuperação reabre uma imagem desse banco. Não testa queda real do servidor ou durabilidade no banco operacional. O registro de simulações usa a tabela HUB_SimulacaoNome em pessoas-homologacao.db, criada na abertura do serviço local. Cada empresa e operador pode manter até 500 prévias válidas durante dez minutos. O limite devolve HTTP 429. A próxima prévia limpa registros vencidos. A tabela contém a empresa, o identificador derivado do operador, a operação, o resumo criptográfico, o prazo, o cenário e o resultado sem nomes ou contatos. A retomada exige o mesmo pedido, contexto, operação e cenário, com autorização e dados ainda válidos.

## Revisão da auditoria independente

| Achado | Tratamento |
| --- | --- |
| F3-001 | Processos Node separados testam interrupção antes e depois da confirmação do registro. A conta simulada continua em memória. Recuperação entre JSON e bancos distintos permanece pendente. |
| F3-002 | Transação imediata no registro compartilhado por instâncias locais. A repetição devolve o resultado confirmado. |
| F3-003 | Trava por empresa na releitura e no ensaio síncrono, liberada inclusive após erro. Reavaliar ao introduzir operações assíncronas. |
| F3-004 | Homônimo isolado gera aviso para conta exclusiva comprovada. Contatos coincidentes pendentes também são verificados nos espelhos importados. |
| F3-005 | O simulador usa usuarios/alterar-nome.js, que preserva os demais campos. A rota oficial de edição completa continua inadequada para atualização parcial. |
| F3-006 | Outra edição antes de aplicar devolve HTTP 409. |
| F3-007 | A dependência do SQLite permanece para revisão antes da migração. |
| F3-008 a F3-010 | Simular é ação secundária. A ficha sincroniza o nome, anuncia erros e solicita confirmação ao voltar com alterações pendentes. O fechamento externo da aba fica fora dessa proteção. |

## Validação local

- 53 testes aprovados na suíte de Pessoas e acessos, além do shell isolado em desktop e celular. O teste de processos verifica também dois executores disputando a mesma operação. Após ampliar a proteção de contatos, os oito testes específicos passaram novamente.
- A cópia descartável das cinco empresas avaliou 108 origens e dez prévias. Uma conta exclusiva passou pelo ensaio. Foram verificadas 31 combinações de chaves, cinco retornos de lote e duas unificações.
- Evidências temporárias em tmp/rev-f3-final.log, tmp/rev-f3-shell.log, tmp/rev-f3-contatos.log e tmp/rev-f3-sim2.log.

## Limites para a próxima etapa

A [etapa 3.3](PESSOAS-FASE-3-3.md) usa arquivos descartáveis. Antes de qualquer alteração oficial, validar uma operação que preserve campos omitidos, controle de concorrência na origem, autorização, recuperação após reinício real e auditoria. Não enviar uma atualização parcial à rota de edição completa de usuários.
