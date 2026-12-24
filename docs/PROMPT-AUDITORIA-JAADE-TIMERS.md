# Prompt para auditoria independente dos timers da Jaade

Atue como revisor técnico independente do IAHub, com experiência em Node.js, SQLite, processamento assíncrono, testes e interfaces operacionais. Audite as mudanças de agendamento da Jaade para decidir se há impedimentos à homologação ou publicação. Faça uma revisão crítica baseada em evidências e entregue o relatório em português do Brasil. Não modifique a implementação durante a auditoria.

## Contexto e limites

Trabalhe em C:\Apps\iahub. Leia AGENTS.md e as referências aplicáveis. A revisão foi preparada com HEAD 1a533545, branch feature/ia-talk, e alterações locais ainda sem commit. Verifique a situação atual antes de considerar esse ponto de partida válido. Consulte git worktree list, git status --short, git diff --stat, git diff, git diff --cached e git ls-files --others --exclude-standard. Inclua arquivos novos, mesmo quando ausentes do diff. Se a implementação já foi commitada, identifique os commits relacionados e compare o código com a base correta. Não reverta mudanças, não faça stash, commit, push, pacote ou deploy.

Use apenas dados sintéticos, bancos temporários, dependências simuladas e serviços locais isolados. Não inicialize o servidor da aplicação apontando para dados reais. Preserve IA_SERVICE_BLOQUEAR_TDN=1 e IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1 no .env. Não envie mensagens ou e-mails, não acione jobs reais, não execute migrações em produção e não consulte sistemas externos. Testes suplementares e logs podem ficar em tmp. Não registre segredos ou dados pessoais.

## O que revisar

Leia docs/jaade-agendas.md e confronte cada afirmação com o código. Se existirem na worktree, use tmp/PROMPT-JAADE-TIMERS.md e tmp/jaade-completa.html apenas como referências iniciais. A tela real evoluiu para grupos recolhíveis. A implementação adicionou Configurações e Timers dentro de Agendamento, preservando os grupos. Há quatro rotinas reais. Os cenários de cinco a dez relógios usam dados de teste.

Inspecione pelo menos os seguintes pontos e seus chamadores.

- index.js, modules/jobs/catalogo.js, modo.js, supervisor.js, repositorio.js, painel.js, routes.js, executor e conexão do banco Jobs.
- Em apps/IA Service/backend, database/migrations.js e index.js do banco, repositories/jade-pa-repository.js, routes/index.js, serviços de contexto e permissão, jobs/jade-pa-job.js e jobs/jaade-auxiliares-job.js.
- Em apps/IA Service/backend/services, jaade-agendas.js, jaade-auxiliares.js, jade-pa-service.js, jaade-whatsapp-se.js, jaade-consultor-whatsapp.js e os consumidores das previsões, fila e reconciliação.
- Em apps/IA Service/frontend, base-historica.html, js/jaade-agendas.js e css/jaade-agendas.css. Confira como os arquivos são servidos e empacotados.
- Testes antigos e novos, especialmente jaade-agendas.test.js e jaade-agendas-ui.test.js. Identifique premissas que as simulações possam ocultar.

## Hipóteses que devem ser verificadas de forma independente

1. **Migração e compatibilidade.** Crie uma base sintética realmente parada na versão 130, com fontes ligadas, desligadas, sem histórico, em execução e pausadas no Jobs. Aplique as versões 131 e 132 numa cópia e repita a verificação de idempotência. Teste também uma base 131 com agendas personalizadas. Compare intervalos, vencimentos e dados alheios. Confira se o serviço espera o site migrar. Teste cliente antigo enviando intervaloMinutos e salvamento geral com dados obsoletos.
2. **Autoridade e sincronização.** Reconstitua os caminhos de seleção, aquisição de posse, execução e liberação no site e no IAHub-Jobs. Teste troca de autoridade com dois processos reais locais usando as mesmas bases temporárias e executores simulados. Verifique batimento atrasado, falha entre transações dos dois bancos, pedido pendente, posse órfã, timeout, queda após avanço do relógio e retomada. Identifique qualquer lacuna que permita duplicação, perda silenciosa ou adiamento indevido.
3. **Independência e capacidade.** Com relógio controlado e ciclos sem duração, verifique 4, 1, 1 e 12 vencimentos em (0,60] minutos para PA, coleta, abertura por e-mail e WhatsApp com 15, 60, 60 e 5 minutos. Depois aplique duração, atrasos, falhas, espera crescente e limite de uma vaga. Confira que pausar o PA libera sua reserva automática e que retomar a recompõe. Avalie a visibilidade de instâncias suspensas no painel Jobs e o efeito de uma execução manual administrativa.
4. **Comandos.** Teste duas abas e dois usuários. Execute, edite, pause, retome e reinicie durante seleção ou execução. Verifique que edição recente não seja perdida ao concluir o PA. Confirme que a avulsa preserve a agenda e que reiniciar contador não execute nenhuma tarefa. Compare pausas individuais, geral, administrativa e Parar job. Confira saldos quando pausas se sobrepõem, inclusive depois de reiniciar o processo.
5. **Canais.** Confira que cadastrar uma agenda não habilita operação de negócio. Verifique leitura IMAP, abertura e reconciliação, anexos, mensagens e deduplicação. Simule coleta e abertura vencendo juntas. Valide a conversa em tempo real, a previsão ao cliente, a seleção de fonte por consultor e a distinção entre simulação e publicação. Teste desligar um canal com pendências.
6. **Escopo e permissões.** Teste localmente as rotas com duas empresas, mais de uma fonte, papéis diferentes e alterações concorrentes. Verifique o contexto da sessão, a rotina svc-base-historica, a restrição administrativa das auxiliares, o controle geral, os identificadores permitidos e o histórico. Confira se mensagens, logs, segredos ou dados de outra empresa chegam à interface. Avalie a trilha de comandos aceitos e recusados.
7. **Interface.** Teste a tela real com fonte vazia e com 1, 4, 5, 6, 7, 8, 9 e 10 itens. Confira 1787, 1366 e 390 px, tema escuro, teclado, foco, formulário lateral, alterações gerais pendentes, troca de fonte, respostas fora de ordem e perda de rede. Com oito por página, a segunda página deve mostrar “9 de 10”. Verifique se os relógios continuam coerentes com o servidor sem depender de navegador aberto.
8. **Implantação e retorno.** Verifique risco de versões mistas, compatibilidade da versão anterior com o esquema 132, backup, preservação de pausas e reconciliação antes do retorno. Não execute publicação.

## Revalidação dos achados da primeira auditoria

- **A-01** — Provoque erro, timeout e cessão de vaga ao PA em auxiliares personalizadas de 60 minutos. Use o identificador real da execução agendada. Compare a previsão do painel, listarInstancias, a concessão e a partida do filho antes e depois de aguardar_ate. Confira a retomada após cessão de vaga e a manutenção do horário regular após sucesso. O campo proxima_em isolado não representa a retentativa. Teste parada pelo operador, edição concorrente, salvamento sem mudanças e execução manual entre tentativas.
- **A-02** — Force document.activeElement nulo durante uma atualização bem-sucedida e confira os cartões no navegador.
- **A-03** — Pause e retome em Jobs antes de abrir e durante a edição de um timer. Verifique a ausência de horários previstos enquanto a pausa estiver ativa e a preservação das alterações no formulário.

## Reprodução de testes

A partir da raiz, use Node compatível com o projeto e Chromium local do Playwright. Execute as suítes relevantes uma vez por versão do código e preserve o log completo. Exemplo em PowerShell para a bateria principal:

```powershell
node --test "apps/IA Service/tests/jade-pa.test.js" "apps/IA Service/tests/jaade-auxiliares.test.js" "apps/IA Service/tests/jade-pa-origem-canal.test.js" tests/jobs-servico.test.js "apps/IA Service/tests/jaade-agendas.test.js" "apps/IA Service/tests/jaade-agendas-ui.test.js" *> tmp/auditoria-jaade-principal.log
$LASTEXITCODE
Get-Content tmp/auditoria-jaade-principal.log -Tail 12
```

Para os canais e a configuração:

```powershell
node --test "apps/IA Service/tests/jaade-whatsapp-se.test.js" "apps/IA Service/tests/jaade-consultor-whatsapp.test.js" "apps/IA Service/tests/jaade-empresa-config.test.js" "apps/IA Service/tests/radar-email.test.js" "apps/IA Service/tests/radar-log.test.js" "apps/IA Service/tests/softexpert-abertura.test.js" *> tmp/auditoria-jaade-canais.log
$LASTEXITCODE
Get-Content tmp/auditoria-jaade-canais.log -Tail 12
```

Na implementação houve uma bateria ampliada com 316 testes e uma rodada final de 193 com sobreposição. Não some esses totais. Se disponíveis, tmp/jaade-validacao.log e tmp/jaade-final.log contêm os registros anteriores. Conte apenas os testes efetivamente executados pelo auditor. Relate o que ficou sem comprovação. A validação local não substitui homologação com a infraestrutura de destino.

## Entrega da auditoria

Apresente primeiro os achados por gravidade, com arquivo e linha, condição de reprodução, resultado esperado e observado, impacto, evidência, correção mínima sugerida e teste de regressão. Separe defeitos comprovados de hipóteses. Priorize perda ou duplicação de chamados, isolamento de empresas, execução indevida, agenda travada e incompatibilidade no retorno. Não invente problemas para preencher categorias.

Inclua uma matriz de requisitos com aprovado, reprovado ou não verificado, os comandos, códigos de saída, totais, falhas e limitações. Termine com decisões separadas para homologação e produção, explicando bloqueios e condições para liberar. Não altere os arquivos da implementação nem publique nada.
