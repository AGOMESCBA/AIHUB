# Jaade IA | Diário de continuidade do atendimento por WhatsApp

**Plano vigente** — [Prompt completo](prompt-jaade-whatsapp.txt), seção 31. Consulte também as seções 32 a 36.
**Registro inicial** — 16/12/2026 · Codex · C:\Apps\iahub · branch feature/ia-talk · HEAD observado 00fe2067.
**Escopo desta sessão** — organização documental. Nenhuma fase técnica foi atestada neste registro. Os componentes preexistentes serão conferidos na retomada.

## Retomar aqui

**18/12 — Atualização do piloto.** Conversa contextual e confirmação segura validadas localmente. A aba Solicitações WhatsApp consulta `jaade_solicitacoes`. Abertura manual e por ciclo, IDPROCESS e aviso implementados em simulação. Conferir configurações gravadas antes de publicar. Ver “Conversa contextual e confirmação segura” no diário do Codex.

**18/12 — Parecer local vigente.** RC1–RC4 e P-INT1 aceitos em simulação com contingência positiva. Próxima etapa é revisar a composição da versão e obter autorização para commit. A guarda de arquivos fora do Git impede liberar o pacote. Antes de ativar, confirmar prazo de contingência maior que zero, setor humano supervisionado, contato de teste e acesso à tela. Ver “Parecer local após RC1–RC4 e P-INT1” no [diário do Codex](continuidade-jaade-codex.md). Não houve homologação pelo WhatsApp real.

**17/12 — Candidata integrada e interface em auditoria, piloto bloqueado.** A principal já contém as três frentes e a execução permanente. Claude assume RC1/RC2 e o teste integrado de P-INT1. Antigravity assume P-INT1 no orquestrador e RC3/RC4 na interface. Ver “Auditoria da candidata integrada Piloto 1.0” no [diário do Codex](continuidade-jaade-codex.md). Esta entrada substitui as orientações anteriores sobre aguardar a base da interface.

**17/12 — Decisão aprovada pelo usuário.** Conversa em tempo real e gravação local imediata após confirmação da solicitação. Integração manual ou automática com o SoftExpert em fase posterior. Ver [contrato](contrato-jaade-atendimento.md).

**Piloto 1.0 — P2.2 aprovada localmente.** 39/39, 40/40 e 6/6. Matriz 23/23 nos dois filtros isolados e na sequência integrada. Próximo passo é reservar a interface para Antigravity e concluir a integração permanente com Claude. Ver “Piloto 1.0 — encerramento da P2.2” no [diário do Codex](continuidade-jaade-codex.md). Piloto real ainda não liberado.

**17/12 — Divisão vigente.** Codex assume auditoria independente. Claude assume integração técnica e backend, exceto jaade-conversa. Antigravity assume diálogo, notificações e interface de Solicitações WhatsApp. C10.1 e P2.1 aceitos em simulação. Ver [passagem e evidências](continuidade-jaade-codex.md#1712--passagem-para-auditoria-independente), inclusive P2.2. Usar as instruções atuais no início dos prompts de cada frente.

**Próximo marco — F10.3.** Antes do teste restrito no aparelho, reunir F02, F03 e F04 local com o Talk, validar contingência e reversão, revisar P2.2 e obter autorização específica. Conversa em tempo real e protocolo local, sem escrita no SoftExpert. Não ativar o piloto agora.

### Histórico de retomadas anteriores

**17/12 — Ensaio integrado das três frentes.** O fluxo sintético chegou ao protocolo local e a remoção do contato bloqueou a próxima resposta. Claude corrige C10.1, Antigravity P2.1. Codex mantém a composição de execução desligada e prepara integração após as correções. Ver “Integração das três frentes” no diário Codex. Não houve teste no número real ou publicação.

**17/12 — Avanço Codex.** Reinício em SQLite temporário com quatro processos aprovado. Página completa validada com sessões simuladas. Para e-mail ambíguo, aceitar nome cadastrado como filtro adicional e sempre exigir código. Continuam pendentes a alternativa humana para casos inconclusivos, as entregas das duas frentes e a validação da versão reunida. Ver diário Codex, seção “Verificação de cliente, reinício em disco e página completa”.

**17/12 — Após J9 e retomada local.** Claude autorizado pelo usuário a implementar lista por setor, vazia bloqueia só a automação. Antigravity corrige P1–P3 da auditoria de retomada no diário Codex. Codex integrou o adaptador local e testou a restauração em memória. Reunir e testar a versão isolada após as correções, com contingência humana, confirmação de permissões e desligamento. Sem autorização para publicar ou ativar.

**Prioridade de 17/12 — F02 e F04 local.** Orientações vigentes na primeira seção de docs/prompt-jaade-codex.txt, docs/prompt-jaade-claude.txt e docs/prompt-jaade-anthropic.txt da pasta principal. A tela desta etapa é do Codex. F09, escrita no SE e intermediação no celular ficam desligadas e fora deste primeiro teste. Consulte o diário Codex para a evidência local. O piloto ainda não foi liberado.

| Frente | Entrega antes de testar no canal publicado | Evidência necessária |
|---|---|---|
| Claude | Conter o piloto no canal, setor e contatos autorizados. Preservar precedência do Command e encaminhamento humano. | Testes com contatos de dentro e fora do piloto, desligamento, indisponibilidade e troca em lote |
| Antigravity | Concluir F03 para rascunho restaurável e confirmação local. Preservar o contrato de prévia até integrar a nova interface. | Retomada, correção, cancelamento, confirmação tardia e duplicada, sem promessa de abertura no SE |
| Codex | Fechar F02 e F04 local, integrar as três pastas, preparar tela e validar o conjunto. | Código verificado, fonte inequívoca, protocolo único após reinício, acesso por empresa, regressões e retorno com fila preservada |

**Liberação em duas etapas.** Primeiro reunir e testar a versão em ambiente isolado, com os recursos desligados por padrão. Verificar migrações e backup, publicar somente com autorização e repetir os testes dos fluxos existentes ainda com o piloto desligado. Depois de autorização específica, habilitar somente o escopo de teste, medir uma conversa completa e verificar a consulta do registro local. Diante de resposta duplicada, perda de atribuição, exposição ou regressão, interromper a entrada e a saída do piloto, preservar a fila, restaurar a configuração anterior do setor e conferir os fluxos de rotina. Não apagar dados nem reprocessar pendências sem conciliação.

**17/12 — Revisão das três frentes.** C7.1–C7.5 aceitos localmente. Claude prepara validação do canal de teste e resolve lacunas de transferência em lote. Antigravity segue NOT5–NOT11 e F09.3. Codex prioriza F02 e registro local em F04.2. Proposta de teste técnico restrito no diário Codex, sem abertura no SE. Não há autorização de ativação. Piloto formal mantido em F10.3.

**Sexta auditoria de 16/12** — B5 aceito em simulação. F09.1 e F09.2 em validação. Antigravity corrige NOT5–NOT11 do diário Codex e segue com F09.3 simulada. Claude mantém os ajustes da quinta auditoria. Codex segue F02 e F04. Sem homologação real.

**Quinta auditoria de 16/12** — F07 em validação. Claude deve corrigir C7.1 a C7.5 no diário Codex e repetir testes. A homologação real segue pendente. As demais frentes mantêm as ações da quarta auditoria.

**Quarta auditoria de 16/12** — Esta atualização prevalece sobre as anteriores. Consumidor F02 testado localmente nas três pastas com identidade simulada e uma resposta 202. B2–B4 passaram. B1 parcial. Antigravity deve corrigir B5 e NOT1–NOT4 no diário Codex antes da entrega de avisos. Claude segue F07. Codex segue F02 e F04. Sem homologação, ativação ou publicação.

**Fechamento local de 16/12, terceira auditoria** — Substitui os estados anteriores. Receptor C4 e identificação básica implementados localmente. Codex integra consumidor, seleção de fonte e SoftExpert. Claude pode seguir em F07.1 e Antigravity em F09.1 com simulações. C1 e A1–A5 passaram. Não houve homologação ou publicação.

**Atualização após segunda auditoria** — Claude deve tratar C1 e aguarda decisão de persistência para F06.2. Antigravity deve cobrir A1–A5 durante F03.3. Codex mantém receptor C4 e F01.4/F02.1 pendentes. Ver [casos reproduzidos](continuidade-jaade-codex.md). Os marcos anteriores abaixo são históricos.

**16/12 · Coordenação v1.1** — Consulte o contrato central. Anthropic corresponde ao Antigravity. Claude implementou a emissão local C4. Codex ainda precisa integrar o receptor. Antigravity deve corrigir os casos [da auditoria F03.1](continuidade-jaade-codex.md) e pode trabalhar em F03.2 simulada. Nenhuma liberação real.

**Distribuição v1 em 16/12/2026** — Base comum eb237ed1. Consulte [o contrato](contrato-jaade-atendimento.md) e cada diário na sua worktree. A distribuição indica responsabilidade, sem atestar início ou conclusão técnica.

- **Codex** — F01.4 F02 F04 F05 F08 F10.3 F10.4. Início em F01.4 e F02.1. Pasta `C:/Apps/iahub`. Prompt `docs/prompt-jaade-codex.txt`. Diário ativo `docs/continuidade-jaade-codex.md`.
- **Claude** — F01.1 F01.2 F01.3 F06 F07. Início em F01.1. Pasta `C:/Apps/iahub-jaade-claude`. Prompt `docs/prompt-jaade-claude.txt`. Diário ativo `docs/continuidade-jaade-claude.md`.
- **Anthropic** — F03 F09 F10.1 F10.2. Início em F03.1 em simulação. Pasta `C:/Apps/iahub-jaade-anthropic`. Prompt `docs/prompt-jaade-anthropic.txt`. Diário ativo `docs/continuidade-jaade-anthropic.md`.

Somente o Codex atualiza este painel na pasta principal. Consolide os resultados dos diários ativos com evidência de versão e ambiente. Os painéis nas demais pastas são referências locais. F01 e F10 exigem registros de ambas as frentes.

**Decisões vigentes** — usar o IA Talk com o mesmo número e canais do IA Service. A experiência básica funciona por texto. A comunicação pelo WhatsApp do consultor depende de correlação segura. O chamado principal no SoftExpert e o processo auxiliar de PA precisam ser diferenciados.

## Quadro de fases

A última coluna indica a primeira tarefa a conferir em cada fase. Respeite as dependências da seção 31. Substitua o traço pela referência ao registro de entrega e pelo ambiente comprovado quando houver evidência.

| Fase | Entrega | Estado | Responsável | Evidência e ambiente | Próxima tarefa |
|---|---|---|---|---|---|
| F01 | Diagnóstico e viabilidade do IA Talk | Concluída em simulação | Claude | J1–J10 112/112 | Integração definitiva pendente |
| F02 | Identificação e cadastros | Em andamento | Claude | E-mail, empresa e código em simulação | Contingência humana e integração |
| F03 | Orquestrador de atendimento | Validado em simulação | Antigravity | 39/39 com P2.2 | Homologar adaptadores na base reunida |
| F04 | Registro local e futura abertura no SE | Em andamento | Claude | Protocolo local e retomada simulados | Validar versão reunida. SE fora do piloto |
| F05 | Consulta e complementação | A verificar | Claude | — | F05.1 |
| F06 | Atendimento humano e notificação individual | Concluída em simulação | Claude | J4/J5 com C1 | Integração com consumidor e interface |
| F07 | Atendimento intermediado pelo WhatsApp | Simulada, sem homologação | Claude | J1–J7 83/83 em 17/12 | Transferência em lote e citação no aparelho de teste |
| F08 | Radar, investigação e Primeiro Atendimento | A verificar | Claude | — | F08.1 |
| F09 | Notificações e escalonamento | Em validação | Antigravity | 31/31 na suíte de conversa e casos adicionais na sexta auditoria | NOT5–NOT11 |
| F10 | Interface, homologação e piloto | Em preparação | Antigravity (.1–.2), Claude (.3), Codex (auditoria .4) | Tela simulada | Validar conjunto antes de teste real |

## Controle de tarefas

Mova cada código da coluna “A verificar” para a coluna adequada ao iniciar o trabalho. Indique o estado das tarefas abertas e o registro que comprova cada conclusão. Mantenha os códigos estáveis entre ferramentas.

| Fase | A verificar | Abertas e estado | Concluídas e evidência |
|---|---|---|---|
| F01 | — | — | F01.1 a F01.4, terceira auditoria |
| F02 | — | F02.2 e F02.3 integração pendente | F02.1, diário Codex |
| F03 | — | — | F03.1 a F03.3 simulação 20/20 |
| F04 | F04.1, F04.4 | F04.2 e F04.3 parciais, apenas registro local | — |
| F05 | F05.1, F05.2, F05.3 | — | — |
| F06 | — | — | F06.1 a F06.3, J4/J5 local |
| F07 | — | Homologação no aparelho pendente | F07.1 a F07.3 em simulação, C7.1–C7.5 aceitos em 17/12 |
| F08 | F08.1, F08.2, F08.3 | — | — |
| F09 | F09.3 | F09.1 e F09.2 em validação, NOT5–NOT11 | — |
| F10 | F10.1, F10.2, F10.3, F10.4 | — | — |

## Como atualizar

1. Antes de editar, confira a versão atual do diário. Registre tarefa, responsável, escopo e arquivos previstos. Preserve as entradas de outros colaboradores.
2. Ao testar, decidir, encontrar bloqueio ou encerrar a sessão, acrescente uma entrada abaixo. Atualize os dois quadros e “Retomar aqui” na mesma entrega.
3. Use os estados da seção 36. Separe execução local, simulação, homologação, piloto e produção. Marque uma fase como concluída somente após conferir as tarefas, o critério de aceite e a evidência da seção 31.
4. Se o ambiente mudar, transfira o prompt, este diário e os arquivos necessários, inclusive os novos ainda sem commit. Remova dados sensíveis da transferência. Revalide o que divergir da worktree.

## Histórico de entregas

### 16/12 · Segunda auditoria

Codex repetiu 40/40 testes J1–J4 do Talk e 14/14 da conversa. Ver segunda auditoria em continuidade-jaade-codex.md. F01.3 conferida no Talk simulado. F06.1, F03.1 e F03.2 aguardam regressões adicionais. Integração entre worktrees, homologação e publicação pendentes.

### 16/12 · Conferência J1 e J2 pelo Codex

19/19 aprovados localmente no IA Talk simulado. F01.3 em andamento. Faltam os testes de eco, aviso próprio e outra aplicação, o receptor no IA Service e a validação integrada. Conferir as duas condições de despacho do contrato v1.1 antes do piloto. Ver diário Codex, revisão da etapa 2.

### Registro inicial · 16/12/2026

Prompt revisado com 10 fases e 33 tarefas. Nenhum teste da aplicação ou acesso à produção nesta revisão. Alterações locais de outras frentes devem ser conferidas antes da implementação. Não há autorização de publicação neste registro.

### Modelo para a próxima entrada

- Identificador da entrega, data, hora, ferramenta, responsável, fase e tarefa
- Branch, HEAD, worktree, versão testada e alterações ainda sem commit
- Objetivo, decisões, aprovações, restrições e arquivos alheios a preservar
- Arquivos, funções, rotas, contratos, permissões e dados afetados
- Evidência do fluxo, provedor, canal, empresa, responsável pela conversa e limitações, quando aplicável
- Testes, comando reproduzível, ambiente, código de saída, totais, falhas e referência sanitizada à evidência
- Critério de aceite, resultado observado, estado e alcance comprovado
- Bloqueios, responsável pela decisão, riscos e plano de retorno
- Próxima tarefa, arquivo, função, dependência e resultado esperado
