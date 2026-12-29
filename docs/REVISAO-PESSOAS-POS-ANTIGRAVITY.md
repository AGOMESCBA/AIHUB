# Pessoas e acessos — revisão após a auditoria independente

O escopo desta revisão é a homologação local das etapas 2.1 a 2.4 e 2.6. As chaves do IA Service e do IA Command continuam bloqueadas. A ficha central não grava em contas operacionais. O relatório original está em [Auditoria do Antigravity](AUDITORIA-INDEPENDENTE-ANTIGRAVITY-PESSOAS-ACESSOS.md).

## Avaliação dos achados

| ID | Resultado na homologação | Evidência e limite |
|---|---|---|
| AUD-01 | Corrigido no fluxo local do administrador autenticado pelo IAHub | O cabeçalho do Talk seleciona empresa e sistema pela API do IAHub. No teste de recusa, o Talk voltou à empresa inicial. O teste usou duas empresas simuladas, pois só uma empresa da base restaurada tinha Talk. A troca envolve duas sessões e a compensação pode falhar em caso de interrupção de rede. |
| AUD-02 | Corrigido para o cenário medido | Índices por nome e telefone na prévia. A complexidade ainda depende da quantidade de pares efetivamente exibidos. Muitos homônimos ou o mesmo contato em várias fichas podem gerar muitos pares. |
| AUD-03 | Corrigido no modelo local | Origens distintas do mesmo sistema com identificação compatível e prova explícita conservam grupos identificados. As duplicatas da mesma origem continuam bloqueadas. Sem prova, a unificação é manual. |
| AUD-04 | Ajustado no contrato local | Analista e Gestor, ID SoftExpert obrigatório, usuário da empresa, pré-análise, grupos e preferências. Consultores permanecem como origem separada. As entradas locais não provisionam acesso nem consultam o SoftExpert. |
| AUD-05 | Ajustado no contrato local | Linhas por ERP, papel e módulos, códigos simultâneos, Loja opcional e filiais condicionadas ao Chat web. O espelho sinaliza presença do LID sem expor o valor. Na consulta restrita, a ausência de escopo comprovado continua impedindo acesso. Não foi autorizada uma regra mais permissiva. Falta validar a equivalência operacional nas integrações futuras. |
| AUD-06 | Corrigido | Botão da aba Pessoas e acessos com identificação própria na IA Gestão. Visível após a autorização de homologação. |
| AUD-07 | Corrigido | F5 reavalia a chave das rotinas abertas pelo menu para a empresa do cabeçalho. Formulários oficiais abertos intencionalmente preservam a rota. |
| AUD-08 | Corrigido | Ações da ficha usam a mesma exclusão por empresa e liberação em finally das demais mutações, além da transação e da referência de edição. |
| AUD-09 | Parcial | Índices em memória eliminam o cruzamento de cada evento com todas as pessoas. Leitura incremental dos eventos já processados, com cache limitado. Persistem a reconstrução da projeção, o histórico completo na resposta e a dependência do SQLite síncrono. Uma camada assíncrona e projeções persistidas exigem projeto e validação próprios antes de migrar. |
| AUD-10 | Corrigido para novas importações | O vínculo do Talk preserva o identificador de usuário. Versão isoladamente diferente não invalida o acesso quando identidade e vínculo continuam os mesmos. Espelhos antigos sem esse identificador mantêm a comparação de versão até reimportação. |
| AUD-11 | Corrigido no proxy | Teste isolado em ::1 com recusa de cabeçalho encaminhado. O serviço local padrão continua escutando em 127.0.0.1. |
| AUD-12 | Corrigido | Em 390 px, rotina e seletor precedem as demais colunas. Há indicação de rolagem e teste da posição do seletor. |
| AUD-13 | Corrigido | Remoção dos dados da sessão anterior e ação para recarregar com nova verificação. A ação não concede acesso nem troca a empresa sem autorização. |
| AUD-14 | Decisão de produto pendente | A chave Setores e respostas foi mantida em Antigo. Recomenda-se manter o editor de expediente, filas e respostas rápidas no IA Talk. A eventual retirada da chave depende de decisão do responsável pelo produto. |

## Validação

- Execução em série com bloqueio de saída e agendamentos desabilitados. Passaram 73 de 73 testes de Pessoas e acessos e dos sete arquivos selecionados do Talk. O shell de Pessoas foi executado separadamente em diretório temporário, com desktop e celular aprovados. Logs locais em tmp/auditoria-pessoas-final.log e tmp/auditoria-pessoas-final-shell.log.
- Teste em cópia descartável com simular-base-local.js --simular. Cinco empresas, 108 origens, 15 importadas inicialmente, oito contas Talk, sete combinações de empresa e chave, cinco reversões, duas unificações desfeitas e cinco fichas criadas e editadas. Nenhuma checagem direta em produção.
- Medição com node apps/IAHUB/tests/pessoas/medir-listagem.js. Uma leitura de aquecimento e três medições de Listar, com contatos sintéticos distintos e sem tráfego HTTP. Não inclui renderização nem carregamento das origens reais.

| Pessoas | Mediana antes | Leituras finais em ms | Mediana final |
|---|---:|---|---:|
| 1.000 | 692 ms | 86, 46, 70 | 70 ms |
| 2.000 | 2.351 ms | 136, 133, 136 | 136 ms |

Os resultados não garantem um teto de latência. Uma leitura intermediária de 2.000 pessoas chegou a 260 ms. Não foram medidos 10 mil a 100 mil cadastros ou um histórico de produção prolongado.

## Próxima decisão

Recomenda-se revalidar os cinco bloqueadores com o auditor independente antes de iniciar 2.5 ou 2.7. Para o IA Command, conferir a matriz de ERP, módulos e filiais nas três empresas usuárias antes de qualquer ativação. Nenhum resultado desta revisão equivale a aprovação de publicação, sincronização operacional ou migração para SQL Server.
