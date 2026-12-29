# Pessoas e acessos — revisão local das etapas 2.5 a 2.8

## Resultado

Apto para homologação local controlada da navegação e do cadastro isolado. A conferência em modo somente leitura encontrou zero chaves reais em Novo. A decisão de publicar, migrar para SQL Server ou provisionar identidades automaticamente permanece pendente. Este relatório é uma revisão do próprio implementador.

## Escopo e decisões

- 2.5 — IA Service. Números Autorizados mantém o editor original em Antigo. Consultores e SoftExpert é um atalho adicional em Novo. Os editores oficiais continuam gravando nos sistemas de origem quando o operador confirma uma alteração.
- 2.6 — IA Talk. Apenas Usuários e papéis participa da troca. Setores e respostas permanece no Talk. Foram verificados o vínculo do usuário, a origem da sessão, as abas restauradas e a seleção de empresa. Uma ficha local não autoriza entrada por telefone.
- 2.7 — IA Command. As três chaves são independentes. Números autorizados corresponde ao cadastro de WhatsApp. Permissões por módulo abre a central via atalho adicional e usa o mesmo editor oficial de números. Empresas e filiais corresponde a Usuários Protheus. O cadastro local não grava em tabelas operacionais, não altera autenticação ou IA-OWNER e não executa consultas ao ERP.
- 2.8 — Integração com a central do IAHub, decisão por empresa, navegação, preservação de vínculos, reversão, concorrência e simulação sobre cópia descartável. O formulário local usa um perfil comum Protheus e mantém o formato por linha nos eventos locais. A validação local não substitui as regras do ERP.

## Achados tratados

1. A troca da empresa pelo cabeçalho do Service podia manter o destino da empresa anterior. Service e Command agora reavaliam as abas abertas pelo menu e atualizam o atalho adicional. Teste de ida e volta com decisões diferentes em apps/IAHUB/tests/pessoas/atalhos.test.js.
2. A restauração de abas precisava distinguir editor oficial, abertura direta de Pessoas e acessos e abertura pelo menu. A rotina compartilhada em packages/ui/frontend/js/pessoas-navegacao.js preserva a escolha explícita do editor e reconsulta a chave do menu. O seletor individual não permite desalinhar a central da empresa do cabeçalho.
3. A ajuda das chaves mencionava apenas Gestão e Talk. A mensagem agora inclui os quatro produtos e informa quando voltar a Antigo retira um atalho adicional.
4. Os testes de vendedor de Compras e Estoque inicializam SQLite e excluem números de teste. A regressão rodou em cópia temporária de modules e dos testes, com banco novo sob tmp. Não executar esses testes diretamente sobre o banco local.
5. Na preparação da suíte foram corrigidas duas falhas do teste, uma variável de escopo no navegador e uma contagem que misturava uma ficha sintética ao lote. A simulação passou a criar o perfil sintético após o retorno do lote.

## Evidências reproduzíveis

Bloqueio de saída com bloqueio-rede.js, agendamentos desabilitados e TDN bloqueado. Dados pessoais omitidos.

| Verificação | Evidência local |
|---|---|
| IAHub, IA Service e IA Talk em série | 84/84, zero ignorados, tmp/fase28-final.log |
| Interface do Service, incluída na linha anterior | 142 verificações em 15 páginas, desktop e celular |
| Teste adicional command-origem.test.js | 1/1, tmp/fase28-lid.log. Mesmo número e ID em duas empresas sintéticas, LID preenchido em uma, papéis, filiais e agendamentos distintos. A projeção indicou apenas a presença do LID e o valor original ficou intacto. |
| shell.test.js em diretório temporário | Desktop e celular OK, tmp/fase28-final-shell.log |
| Command, cinco arquivos de restrições de vendedor em cópia | 5/5, tmp/regressao-command27.log |
| simular-base-local.js --simular | 5 empresas, 108 origens, 15 importadas antes, 46 números do Command, 8 contas Talk, 31 combinações de chave e empresa, 5 reversões de lote e 2 unificações desfeitas, tmp/simular27.log |
| medir-listagem.js --stress | 10 mil pessoas distintas em 520 ms de mediana para listar e 3.503 ms para confirmar. Mil homônimos com telefone comum em 61 ms de mediana para listar. Ambiente local, sem garantia de latência. |

A simulação comparou os registros projetados de cada origem antes e depois, inclusive referências de números, matriz de módulos e escopo disponível. Rejeitou conflito de gestor e vendedor, códigos divergentes no mesmo número e tentativa de enviar numero_id e wa_lid na ficha nas cinco empresas. As chaves foram alternadas somente na cópia e voltaram a Antigo. O teste de navegador usou servidores locais e sessões simuladas. As evidências em tmp são transitórias.

## Riscos e limites

- O espelho tem cinco empresas com Command. Os testes cobrem as cinco sem afirmar equivalência exata com as três operações em produção. Nenhum dos 46 números apresentou LID preenchido. A cobertura de LID preenchido foi sintética e limitada à leitura. Uma futura escrita operacional exigirá novo teste de preservação.
- Não foram feitos login externo, disparo real, gravação oficial, teste de ERP conectado, validação de SQL produtivo ou teste exaustivo de todas as combinações de chaves, temas e tamanhos. A revisão não atesta isolamento de consultas Protheus sem escopo explícito. Conferir separadamente TRADICIONAL e LOBO_GUARA antes de uma integração operacional.
- A listagem limita a amostra de coincidências e busca as demais sob demanda. SQLite síncrono, volume de histórico e concorrência precisam de nova medição antes de escalar ou migrar. A cobertura de 10 mil registros não é teste de produção.
- As decisões da central valem na homologação habilitada, para sessão e empresa autorizadas. Uma alteração de chave em outra janela pode exigir recarregar o shell para atualizar o menu. Os arquivos novos ainda precisam ser versionados antes de um futuro pacote.

## Homologação e retorno

Manter Antigo como base. Testar uma rotina em uma empresa por vez, sem confirmar operações nos editores oficiais. Conferir Início, menu, sessão, ida e volta entre empresas, aba anterior e F5. Ao surgir divergência, retornar a chave a Antigo, fechar os editores, recarregar o shell e validar a abertura original. Alterar a chave não desfaz gravações oficiais. Não houve commit, pacote ou publicação. Solicitar revisão independente com docs/PROMPT-ANTIGRAVITY-PESSOAS-2.5-A-2.8.md.
