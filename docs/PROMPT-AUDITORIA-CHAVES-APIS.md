# Auditoria independente: chave Antigo/Novo das APIs do IAHub

Você é um auditor sênior de Node.js. Faça uma segunda checagem independente do projeto em `C:\Apps\iahub` (branch `feature/ia-talk`, alterações ainda sem commit). Responda em português do Brasil, em linguagem simples.

## O que precisa ser provado

O IAHub está trocando chamadas de API antigas por componentes comuns. Cada rotina tem uma chave por empresa:

- **Antigo**: tem de fazer exatamente o que o sistema fazia antes (compare com o commit `5b4800b2`).
- **Novo**: usa o componente comum e tem de dar o mesmo resultado para quem chamou.

Responda à pergunta principal: **todo ponto que usa essas APIs consulta a chave antes de enviar, usa a empresa certa e roda só um dos dois caminhos?** Não confie na lista abaixo: procure pontos que ela esqueceu.

## Regras

- Somente leitura. Não altere, crie ou apague arquivo do projeto.
- Não faça commit, push, pacote ou publicação. Não use `git stash`, `checkout` ou `restore`.
- Não abra `.env`, `data/`, `tmp/`, `_prod_compare/` nem bancos de dados. Não mostre senhas, tokens ou dados pessoais.
- Não inicie o IAHub nem outro serviço: ligar o servidor local pode mandar mensagens a pessoas reais.
- Não chame SoftExpert, WhatsApp, Telegram, e-mail, IA ou qualquer endereço externo.
- Pode rodar os testes listados no fim. Eles usam banco temporário e destinos falsos.

## Como funciona

- Seletor: `apps/IAHUB/backend/central-apis/chaves.js`, funções `novo()` e `usar()`.
- Tabela `central_apis_chaves` (rotina, empresa, modo). Sem linha, sem tabela ou sem banco, vale o Antigo.
- Componentes do Novo: `packages/ia-command-cliente`, `packages/softexpert` e `apps/IAHUB/backend/parametros/alertas-reserva.js`.

## Rotinas com chave (10)

| Chave | Onde a decisão acontece |
|---|---|
| `jobs-alerta` | `modules/jobs/alerta.js` |
| `svc-noticias-grupos` | `apps/IA Service/backend/services/noticias-agenda-service.js` |
| `svc-jaade-avisos` | `apps/IA Service/backend/services/jade-pa-aviso-service.js` |
| `svc-login-chat` | `apps/IA Service/backend/routes/login-externo-routes.js` |
| `cmd-telegram` (uma só, sem empresa) | `apps/IA Command/modules/whatsapp/operational-alerts.js` |
| `svc-jaade-abertura` | `softexpert-abertura-service.js` → `softexpert-soap-client.js` (IA Service) |
| `svc-jaade-pa` | `jade-pa-service.js` → `softexpert-soap-client.js` |
| `svc-retorno-se` | `retorno-softexpert-executor.js` → `softexpert-soap-client.js` |
| `rec-se-flow` | `apps/IA Recruit/backend/integracoes/SEApiConfigurator/engine.js` |
| `rec-se-curriculo` | `apps/IA Recruit/backend/integracoes/SECurriculo/service.js` |

## Pontos que a primeira auditoria diz estarem sem chave (6)

Eles seguem sempre pelo código antigo. Confirme que nada mudou neles e que não há outros:

1. IA Talk, código de login pelo WhatsApp do IA Command: `apps/IA Talk/backend/acesso/envio-codigo.js`
2. IA Talk, código de login por e-mail: mesmo arquivo
3. IA Recruit, e-mail do processo seletivo: `processo-seletivo/email-imap.js` e `processo-seletivo/routes.js`
4. IA Gestão, teste da chave de pesquisa: `apps/IAHUB/backend/platform-routes.js`
5. IA Service, Agente Local: `services/agente-local-provider.js`
6. IA Command, Agente Local: `erp/providers/ApiProxyProvider.js`, `connections-routes.js` e `cloud_extension/agente-local-routes.js`

## O que verificar

1. **Pontos esquecidos.** Procure no código todo chamadas ao SoftExpert, rotas internas do IA Command, Telegram, e-mail, Agente Local, IA e busca. Para cada uma: tem chave, está na lista sem chave ou foi esquecida?
2. **Antigo intacto.** Compare com `git diff 5b4800b2`. Endereço, cabeçalhos, corpo, tempo limite, erros e retorno são os mesmos?
3. **Empresa certa.** Siga a empresa desde a origem até `usar()`. Existe caso em que chega vazia, zero ou de outra empresa?
4. **Um caminho só.** Existe chance de rodar os dois, repetir pelo Antigo após falha no Novo ou misturar os dois na mesma operação? Avalie a abertura de chamado, que faz vários envios e lê a chave em cada um.
5. **Novo equivalente.** Quem chama trata retorno, recusa, tempo esgotado e "resultado em dúvida" do mesmo jeito? Um envio em dúvida pode virar chamado duplicado?
6. **Anexos e acentos.** Anexo grande, codificação e nomes de arquivo saem iguais no SoftExpert?
7. **Outros processos.** IAHub-Jobs e o serviço de WhatsApp do IA Command rodam separados. Eles leem a mesma chave, sem precisar reiniciar?
8. **Registro.** A aba Chamadas mostra o caminho que de fato rodou? Falha no registro pode derrubar um envio? Algum dado sensível é gravado?
9. **Porta de entrada.** Em `porta.js`, `proprias.js`, `servicos.js`, `consultas.js` e `publicacoes.js`: começa desligada? Um sistema consegue sair da empresa dele, da lista liberada ou do limite? Consegue mandar SQL ou publicar sem aprovação?
10. **Volta.** Trocar de Novo para Antigo vale na próxima chamada e não perde nada?

## Testes permitidos

Rode na pasta `C:\Apps\iahub`:

```
node --test tests/chaves-rotinas.test.js tests/softexpert-chaves.test.js tests/softexpert-central.test.js tests/softexpert-heranca.test.js
node --test tests/central-apis.test.js tests/porta-entrada.test.js tests/apis-prontas.test.js tests/servicos-central.test.js
```

Passar nos testes não basta: diga o que eles não cobrem.

## Como responder

1. **Conclusão em uma linha:** pode ligar as chaves, pode com ressalvas ou não pode.
2. **Tabela das 10 rotinas:** consulta a chave, empresa certa, Antigo intacto, Novo equivalente. Use Sim, Não ou Não comprovado.
3. **Pontos sem chave:** os 6 confirmados e os que faltaram na lista.
4. **Problemas**, do mais grave ao menos grave: arquivo e linha, o que acontece na prática, como reproduzir e correção sugerida.
5. **O que não deu para comprovar** só lendo o código.

Não invente. Sem prova em arquivo e linha, escreva "não comprovado". Se não achar problema, diga isso.
