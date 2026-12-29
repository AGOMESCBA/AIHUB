# Pessoas e acessos — preparação para homologação

Base de revisão em 7f2c62f3, com as alterações locais de Pessoas e acessos. Esta revisão inclui a integração com o tema Aurora.

## Evidências

- Suíte do cadastro em pasta temporária com bloqueio de rede e agendamento desativado. Passaram 79 de 79 testes, incluindo o shell e a navegação entre sistemas.
- Ensaio em cópia descartável com 5 empresas, 108 origens, 31 combinações de chaves e uma gravação de nome revertida.
- A correção FINAL-02 posterior ao relatório independente respeita a migração v53. Analistas distintos podem compartilhar o ID SoftExpert. Telefone e usuário IAHub mantêm as respectivas regras de unicidade. Na verificação em memória foram concluídos 10 ciclos do Service e 46 do Command, com comparação dos registros após a reversão.

## Antes da publicação

Conferir o commit completo, inclusive os arquivos novos. O pacote oficial usa o HEAD. A revisão da árvore de trabalho não substitui o teste da versão efetivamente empacotada. Manter ausentes ou desligadas as variáveis IAHUB_PESSOAS_HABILITADO e IAHUB_PESSOAS_GRAVACAO_{NOME,HUB,SERVICE,TALK,COMMAND} em produção. Na instalação nova, conferir sete rotinas em Antigo e cinco autorizações de gravação desligadas. Uma instalação já configurada pode preservar suas escolhas.

## Acesso HTTPS antes da ativação

Se o proxy preserva o endereço público no cabeçalho Host, o IAHub aceita a origem HTTPS correspondente sem configuração adicional. Se o proxy troca o Host pelo endereço interno, configure no processo do IAHub a variável abaixo com a origem exata usada pelo navegador, sem caminho nem barra final. Inclua a porta apenas se for diferente de 443.

```dotenv
IAHUB_PESSOAS_ORIGEM_PUBLICA=https://app.c3isystems.com.br
```

Reinicie o processo após mudar a configuração. Essa variável não ativa o cadastro nem libera gravações. A validação não usa X-Forwarded-Host ou Sec-Fetch-Site como autorização. Antes de habilitar gravações, abra a listagem pelo domínio público com uma sessão administrativa autorizada e confira a empresa. Se houver HTTP 403, confira o endereço público, a sessão e o encaminhamento do Host. Mantenha a rotina em Antigo enquanto investiga.

## Primeira homologação do IAHub

1. Usar o ambiente local isolado e uma empresa piloto. Com as rotinas em Antigo, abrir Usuários e permissões e confirmar o fluxo atual.
2. Após autorização, mudar somente Usuários e permissões dessa empresa para Novo. Manter os gravadores desligados. Abrir o cadastro pela mesma rotina, conferir a empresa, as abas e o retorno.
3. Conferir que uma segunda empresa e os demais produtos continuam no cadastro antigo. Ensaiar a prévia e a simulação em cópia.
4. Voltar para Antigo, fechar a aba de edição e reabrir a rotina. Conferir que o fluxo anterior retornou e que a gravação permanece desligada. Registrar evidências sem dados pessoais.
5. Autorizar a gravação em etapa separada. Desligar a navegação não desfaz operações já aplicadas. Em caso de divergência, suspender gravações e reconciliar o diário antes de repetir a operação.
