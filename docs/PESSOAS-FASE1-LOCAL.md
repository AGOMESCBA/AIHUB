# Pessoas e acessos | Fase 1 local

## Atualização de 27/12/2026

A homologação local agora oferece a rotina em aba interna nos sistemas habilitados, com autorização administrativa do IAHub. Os cadastros operacionais continuam responsáveis pelos acessos reais. Para novos desenvolvimentos, siga o [padrão obrigatório de Pessoas e acessos](padrao-pessoas-acessos.md).

## Estado e limites do laboratório em 26/12/2026

Base inspecionada em 26/12/2026, branch `feature/ia-talk`, HEAD `c97b1316f7e9d3d382058f8b7d27dfc67d76852a`. A árvore já continha documentos, mockups e tmp não rastreados. Foram mantidos. Os dois bloqueios locais em .env estavam em 1. Nenhum dado operacional foi lido ou escrito.

O servidor de teste é exclusivo do laboratório, em 127.0.0.1 e porta aleatória. Serve o HTML de IA Gestão com recursos locais, sessão fictícia e o seletor da amostra. A aplicação real continua sem menu ou rota nova. O servidor não abre bases existentes. Recebe chamadas autenticadas por uma chave efêmera gerada no processo, com escopo atribuído no servidor. O navegador só recebe a projeção da empresa escolhida. A sessão local não substitui a autenticação real.

Os quatro ambientes Command informados (J2A, CAIEIRA, PLANTIVO e C3I) permanecem com os mesmos caminhos. Sem dependência de IDs desses clientes. A V5 de integrações inclui empresa inválida, separação entre aplicações, proteção de dados, backup, repetição e jobs. Não reutilizar fallback de empresa, contrato de aplicação ou restauração enquanto esses temas estiverem em aberto. Nenhum arquivo de trabalho da V5, BIJ2A, IA-OWNER, autenticação ou implantação foi alterado.

## Inventário de servidor

Caminhos relativos a apps, exceto onde indicado. Evidências por leitura de código. Os fluxos legados continuam responsáveis por toda ação real.

| Origem e localização | Dados, cardinalidade e leitura | Escrita, histórico e consequências |
|---|---|---|
| IAHUB/backend/usuarios/routes.js, repassado por modules/usuarios/routes.js e index.js:629 | Conta com nome, usuário, celular, e-mail, papel, ativo, referências ERP e várias empresas ou all para admin. Conta e número autorizado podem existir separadamente. | GET, POST, PUT e DELETE administrativos em /api/usuarios. Inativação ou troca de senha encerra sessões. Senha própria tem fluxo e auditoria próprios. Exclusão impede remover o próprio usuário conectado. Nenhuma credencial integra o espelho. |
| IAHUB/backend/platform-schema.js:79–120, platform-routes.js:562–621 | platform_whatsapp_identities única por empresa e número normalizado, com nome, número, wa_lid, ativo, metadados e origem. Uma identidade admite vários platform_identity_roles por sistema, módulo, papel, código e liberação. Timestamps e origem não fornecem histórico de titularidade. | Salvamento administrativo de conjunto completo remove papéis omitidos. Exclusão remove vínculos. Não enviar formulários parciais a esse contrato. |
| IAHUB/backend/platform-import-ia-command.js:16–83,88–111,131–231 | importarNumerosJ2A usa empresa fixa 1 e busca por origem ou número. Só lê módulos liberados. roleDefaults combina papel, tipo ERP e código. Pode adotar papel sem origem e gravar proveniência Command. | chat-web automático deriva de softexpert/chamados com codigo_identidade. Preserva chat-web configurado com origem diferente da automática. Não generalizar precedência manual a todos os papéis. Há resumo em platform_import_runs. Módulo removido ou revogado pode ficar fora da passagem sem retirar papel anterior. Não executar para a central. |
| IAHUB/backend/platform-numeros-ia-service.js:47–242 e platform-store.js:123–257 | Empresa e identidade ativa com ia-service/chat-web liberado. ID SoftExpert e preferência podem vir de metadados do Service ou papel. Usuário Hub opcional. Estilo de resposta por telefone e empresa. | Vincula número existente, restringe edição compartilhada, marca vínculo como manual. definirLiberado atua no Service, mantendo os demais sistemas. A leitura por telefone pode localizar empresas distintas. |
| IA Command/modules/admin-routes.js:519–574,705–774,841–970,1076–1183 | whatsapp_allowed_numbers por empresa, número, ativo e identificadores. erp_id de vendedor, cod_aprov_erp e cod_cliente_erp independentes. Gestor muda filtros. whatsapp_numero_modulos mantém ERP, módulo, liberado, papel e código por número e empresa, com espelho legado. Empresas e filiais Protheus têm gestão separada por número. | Cadastro, edição, reativação, manutenção em outras empresas e exclusão com auditoria. Não traduzir ausência de filiais para acesso zero ou total na central. O contrato legado admite empresa inteira. Loja no exemplo é sintética. A correspondência com a loja ERP precisa de comprovação própria antes de qualquer adaptador real. |
| IA Command/modules/whatsapp/channel-store.js:50–60,337–350, whatsapp/service.js:1115,6267 e scheduler/scheduled-question-runner.js:220–228,340,632 | Sender por LID ou variantes de número. Seleção por empresa e papel, inclusive gestor. Agenda resolve destinatários e empresa do job. Contexto, filtros herdados, cache e anexos são dados operacionais. | Não replicar equivalências do canal na identidade. Não classificar vínculo pelo código de cliente. Preservar histórico, restrições e destinatários. Antes da fase seguinte verificar grupo, empresa, filial, loja e consultas sem filtro no modelo LOBO_GUARA. |
| IA Talk/backend/database/migrations.js:27–73,377–393,590, rotas/admin.js:289–315, rotas/publico.js:76–87 | usuarios com telefone global, possível hub_usuario_id e administrador de plataforma. membros liga usuário à empresa com papel e situação. Setores N:N via setor_membros. Sessões e desafios próprios. | Atualização global pode atingir outra empresa. Inativação exige transferir atendimentos em andamento, revoga atuações locais e mudança de papel ou situação revoga sessões da empresa. Evento de auditoria. Não presumir que alteração apenas de telefone encerra sessões. |
| IA Talk/backend/rotas/canais.js:107–137, atendimento/consultores.js, atendimento/transferencia-lote.js | Empresa dona e atendimento_empresa_id podem divergir. Canal de integração pode não ter atendimento. canal_setores vincula setores. Reconhecimento do consultor depende da empresa. | Manter conversa, contato externo, responsável, transferências e automação na origem. Não criar membro a partir de remetente ou número de canal. |
| IA Service/backend/routes/numeros-autorizados-routes.js:50–176, repositories/consultor-repository.js, services/login-externo-service.js | Analista ou gestor, acesso web, consultor, telefone, ID SoftExpert, grupos e conta opcional. Consultor por empresa, com validação de unicidade quando há usuário. Busca externa pode atravessar empresas antes da escolha validada. | POST valida grupos e sincroniza consultor. Bancos distintos admitem falha parcial. PUT de liberação separado. Preservar listas, preferência e histórico de acesso. Clientes, remetentes de radar-email-service.js e solicitantes de jaade-solicitacoes.js ficam na origem. |

## Como testar o cadastro

Abra [abrir-cadastro.cmd](../apps/IAHUB/tests/pessoas/abrir-cadastro.cmd) no Windows. O atalho inicia Node e Chromium com Playwright, sem usar o navegador habitual. Mantenha a janela aberta e use dados fictícios. O atalho chama o primeiro comando abaixo. Para abrir no navegador habitual, use o segundo comando e o endereço completo impresso no terminal. Nesse modo é possível fechar e reabrir a aba enquanto o processo continuar ativo. Não compartilhe o endereço.

```powershell
node apps/IAHUB/tests/pessoas/shell.test.js --visualizar
node apps/IAHUB/tests/pessoas/servidor.js
```

1. Em Oficina 1, abra Novo colaborador. Preencha nome e telefone fictícios. Em IA Command, informe os papéis separados por vírgula. Revise, registre e consulte Propostas. O espelho da origem continua igual.
2. Abra uma ficha, altere uma proposta e confira Histórico. Troque para Oficina 4 para verificar o cenário com apenas Service.
3. Em Oficina 1, abra Conferência. Compare as duas fichas de Lia. Deixe pendente, mantenha separadas ou desfaça a decisão. Na prévia, confira os totais, confirme e abra de novo para revisar a reversão.
4. Feche o Chromium do atalho ou use Ctrl+C no servidor direto. O encerramento normal apaga o SQLite temporário, inclusive propostas e auditoria da simulação. Uma nova execução começa do zero. Encerramento abrupto pode deixar arquivo órfão no diretório temporário.

## Arquivos e interface

- packages/ui/frontend/js/rotina-abas.js e css/rotina-abas.css oferecem cabeçalho e abas optativos. Nenhuma outra tela passou a carregá-los.
- apps/IAHUB/tests/pessoas contém abrir-cadastro.cmd, servidor.js, central.js, destino.js, amostra.js, cenario.js, previa.js, montar.js, tela.js, tela.css, previa.test.js, central.test.js e shell.test.js.
- docs/evidencias/pessoas-fase1 contém [Padrão desktop](evidencias/pessoas-fase1/padrao-desktop.png), [Órbita desktop](evidencias/pessoas-fase1/orbita-desktop.png), [Conferência desktop](evidencias/pessoas-fase1/conferencia-desktop.png), [Prévia desktop](evidencias/pessoas-fase1/previa-desktop.png), [Padrão celular](evidencias/pessoas-fase1/padrao-celular.png), [Órbita celular](evidencias/pessoas-fase1/orbita-celular.png), [Conferência celular](evidencias/pessoas-fase1/conferencia-celular.png) e [Prévia celular](evidencias/pessoas-fase1/previa-celular.png).

A tela usa Tabulator local, IaServiceGrade, Ajuda e Atualizar. Diferenças do mockup incluem o shell real com menu existente, indicador de teste, título abreviado e comparação empilhada no celular. Propostas por campo são texto para análise sem tradução para permissões. As fichas novas não aparecem como registros ativos. O cabeçalho permite consultar propostas separadamente. Não há associação manual ou sincronização automática.

## Funcionamento do laboratório

- central.js limita a sessão à empresa, aos produtos e às filiais antes da consulta. O perfil parcial só lê os campos de amostra permitidos do produto autorizado. O perfil completo pode registrar propostas e decisões. Relatório e prévia global exigem escopo integral da empresa. Cada gravação valida a referência de origem, o operador e a versão do histórico. Não existe endpoint de alteração das fontes.
- A prévia lê o conjunto completo da empresa, identifica as origens por empresa, produto, entidade e ID e compara com o lote vigente. Erros, inativos, separados, divergentes, novos, já vinculados e atualizados somam os registros lidos. Pessoas com comprovação são um total independente. Ausências aparecem separadamente. Fonte indisponível impede confirmar e calcular exclusões. A amostra usa relações pré-definidas no gabarito, sem fusão por telefone, nome ou igualdade de IDs. Uma origem por produto cabe na ficha. Colisões incompatíveis bloqueiam o lote. A tela ilustra a primeira contraparte coincidente por ficha.
- destino.js usa HUB_Pessoa com UUID estável no laboratório, HUB_Vinculo por tipo, HUB_Titularidade com período observado, HUB_Origem com versão e justificativa, HUB_Lote e HUB_Evento. Propostas e decisões são eventos com autor e instante. A confirmação cria uma versão integral do espelho quando há diferenças. O incremental compara versões e substitui o conjunto vigente de forma atômica, sem atualizar linhas antigas. Revogações e ausências não afetam a origem.
- Há um escritor no processo, trava por empresa, transações SQLite imediatas, índice único para lote em preparação e checkpoints de quatro fichas. A preparação é invisível ao espelho vigente. A repetição sem mudança mantém o mesmo lote. A reversão aponta para a versão anterior e conserva eventos. A lista principal exibe a fonte atual, portanto reverter o destino não modifica a lista de origem.
- A retomada foi verificada com falha injetada e reabertura do mesmo arquivo no teste. Não há restauração automática do banco de uma execução anterior do laboratório. Associações reais exigirão prova verificável de titularidade, período, origem, justificativa, responsável, revisão independente e evento inverso sem transferência de permissões.

## Evidências

```powershell
node --test apps/IAHUB/tests/pessoas/central.test.js apps/IAHUB/tests/pessoas/previa.test.js
node apps/IAHUB/tests/pessoas/shell.test.js
```

Ambos terminaram com código 0. Foram 15 testes Node aprovados e dois percursos Chromium, 1440×900 e 390×844. Cobrem filtro de Lia com 2 de 7, agrupamento, tela cheia, Esc, retorno, busca, subabas, proposta de dois papéis, decisões, prévia, confirmação, reversão e troca de empresa. Padrão claro e Órbita escuro. O teste recusa requisições fora da origem local e falha em erro de JavaScript. A comparação profunda cobre fixtures e permissões antes e depois. Não houve teste em produção. No trabalho inicial, houve falhas de sessão fictícia, seleção do agrupamento, evento de filtro e rótulos, corrigidas no laboratório.

| Empresas | Origens | Prévia, carga SQLite e reexecução |
|---|---:|---:|
| 30 | 426 | 1.775,9 ms |
| 50 | 706 | 2.734,3 ms |
| 100 | 1.400 | 6.183,5 ms |

Uma medição local em série com empresas pequenas e uma segunda passagem idempotente. A busca de coincidências é quadrática por empresa. Medir grandes carteiras antes de dimensionar produção.

| Cenário | Cobertura e lacuna |
|---|---|
| P01 | Espelho de cliente sem login, filial autorizada e filial recusada. Isolamento ERP real pendente. |
| P02 | Códigos simultâneos, papéis e proposta múltipla. Agregados, cache, anexos e agendamentos reais pendentes. |
| P03 | Quatro empresas, número comum, vínculo duplo, ausência e remoção em fixture. Sem seleção real de todas. |
| P04 | Variantes, LID, homônimos e IDs iguais sem fusão. Período é observação do laboratório, sem prova de titularidade real. |
| P05 | Subabas e projeção Talk. Atendimento, contato externo e Jaade não executados. |
| P06 | Gravações concorrentes deram 200 e 409. Testado bloqueio de campo extra e preservação das fontes. Sessões legadas não exercitadas. |
| P07 | Versão desatualizada rejeitada e revogação sintética reconciliada. Importação J2A não chamada. |
| P08 | Isolamento de dados de membro e exclusão de token e conversas. Desafio, transferência e troca de telefone real pendentes. |
| P09 | Inativação e ausência na carga. Desligamento, entregas e redistribuição reais pendentes. |
| P10 | Indisponibilidade, exclusão mútua, falha no quarto item, reabertura, retomada e repetição sem duplicar. Falta desastre completo e restauração operacional. |
| P11 | HTTP local sem sessão, administrador restrito, empresa inválida, filial, ações diretas, pesquisa, contagem e relatório. Falta integrar com os perfis reais. |
| P12 | Retorno visual e reversão do lote mantendo decisão e histórico. Nenhuma troca de autoridade foi feita. |

## Reversão e bloqueios da Fase 2

Fechar o laboratório encerra o servidor local e remove o banco no encerramento normal. Para retirar os arquivos, conferir git status e remover apenas os itens desta entrega e o relatório, preservando alterações posteriores. Não houve mudança de index.js nem migração. Para a Fase 2 ainda faltam contratos de autorização reais, adaptadores por domínio, prova temporal, múltiplas origens do mesmo produto, resolução de loja e filial, precedência manual, validação V5, recuperação operacional e P01–P12 ponta a ponta em ambiente controlado. Importar dados reais ou migrar para SQL Server requer nova autorização.

