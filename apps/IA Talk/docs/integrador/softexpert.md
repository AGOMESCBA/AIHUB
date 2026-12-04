# IA Talk — Integração com o SoftExpert (envio de avisos por WhatsApp)

Guia para a consultoria SoftExpert configurar o envio de mensagens de chamado pelo WhatsApp,
usando a API do IA Talk.

---

## 1. O que vocês recebem de nós

| Item | Exemplo | Observação |
|---|---|---|
| Endereço da API | `https://<dominio-informado>/app/ia-talk/api/v1/lotes` | Informado por nós. |
| Token | `tk_live_…` | Enviado **separado deste documento**, por canal seguro. Guarde no cadastro de credenciais do SoftExpert, nunca no texto do workflow nem em log. |
| Código do modelo | `msg_se_chamado` | Já cadastrado no IA Talk. O texto da mensagem é montado por nós a partir das variáveis. |
| Código do grupo (se for enviar para grupo) | `suporte_cliente_alfa` | Informado por nós, um por grupo de cliente. |

O token é do modelo: ele só envia esse modelo e não faz mais nada na API.

---

## 2. A chamada

**Método:** `POST`
**URL:** `https://<dominio-informado>/app/ia-talk/api/v1/lotes`

**Cabeçalhos:**

| Cabeçalho | Valor |
|---|---|
| `Authorization` | `Bearer <token>` |
| `Content-Type` | `application/json; charset=ISO-8859-1` se o SoftExpert enviar em ISO-8859-1 (o usual); `application/json` se enviar em UTF-8. Sem declarar, corpo em ISO-8859-1 é recusado (HTTP 400) para não chegar com acentos trocados. Confira os acentos no teste de consumo. |
| `Idempotency-Key` | Identificador único deste envio, 8 a 128 caracteres, só letras, números, `-` e `_`. Ex.: `SE-36901-3` (chamado + sequência do envio). |

**Tempo limite da chamada:** pelo menos 30 segundos.

**Variáveis:** os exemplos abaixo usam as variáveis do modelo padrão. Se o modelo de vocês tiver outras
(ex.: `sistema`, `acao`), nós enviamos o JSON exato do modelo, gerado na tela do IA Talk: os nomes em
`variaveis` precisam ser iguais aos do modelo.

**Corpo — envio para uma pessoa:**

```json
{
  "desc_lote": "SE-36901-3",
  "mensagens": [
    {
      "id_mensagem": "SE-36901-3",
      "modelo": "msg_se_chamado",
      "destino": { "tipo": "telefone", "numero": "+5565999990000" },
      "variaveis": {
        "chamado": "36901",
        "cliente": "Empresa Exemplo",
        "usuario": "Maria Silva",
        "descricao": "Erro ao acessar o sistema",
        "retorno": "Acesso restabelecido."
      }
    }
  ]
}
```

**Corpo — envio para o grupo do cliente:** igual, trocando o `destino`:

```json
"destino": { "tipo": "grupo", "codigo": "suporte_cliente_alfa" }
```

**Mensagem que chega no WhatsApp:**

```
*Chamado:* 36901
*Cliente:* Empresa Exemplo
*Usuário:* Maria Silva
*Descrição:* Erro ao acessar o sistema
*Retorno:* Acesso restabelecido.
```

### Campos

| Campo | Obrigatório | Regra |
|---|---|---|
| `mensagens` | Sim | De 1 a 50 mensagens por chamada. |
| `modelo` | Sim | Sempre `msg_se_chamado`. |
| `destino.numero` | Para pessoa | Padrão internacional do WhatsApp: **55 + DDD + número** (`+5565999990000`). Espaços, `+`, parênteses e traços são ignorados; com ou sem o 9 é o mesmo número. **Sem o 55 é recusado.** |
| `destino.codigo` | Para grupo | Código do grupo informado por nós. |
| `variaveis.chamado`, `cliente`, `usuario`, `descricao` | Sim | Texto, até 1024 caracteres cada. Vazio recusa a mensagem. |
| `variaveis.retorno` | Não | Vazio ou ausente: a linha "Retorno" não aparece. |
| `id_mensagem` | Não | Seu identificador da mensagem (até 128 caracteres). Volta na resposta. |
| `desc_lote` | Não | Seu identificador da chamada (até 128 caracteres). Serve para consultar depois. |

Pode usar o **mesmo valor** em `Idempotency-Key`, `desc_lote` e `id_mensagem`. Não envie campos além destes: campo desconhecido recusa a chamada (HTTP 400).

---

## 3. Respostas

| HTTP | Significado | O que fazer |
|---|---|---|
| **202** | Aceito e na fila de envio. Ainda não é a confirmação de entrega. | Gravar `lote_id` no chamado, se quiser consultar depois. |
| **400** | Corpo inválido (campo errado, telefone sem 55, variável faltando). | Corrigir; não repetir igual. |
| **401** | Token inválido ou revogado. | Falar conosco. |
| **403** | Sem permissão (modelo inativo, grupo não liberado). | Falar conosco; não repetir. |
| **409** | Mesma `Idempotency-Key` com corpo diferente. | Gerar chave nova para o envio novo. |
| **422** | Todas as mensagens recusadas; o motivo vem em cada item. | Ver `erro.repetir`. |
| **429 / 5xx** | Passageiro (fila cheia, serviço indisponível). | Repetir depois com **a mesma chave e o mesmo corpo**. |

Todo erro traz o campo `repetir`: `corrigir`, `tentar_depois` ou `nao_repetir`.

**A resposta tem sempre a mesma estrutura**, com sucesso ou com erro: `ok`, `lote_id`, `desc_lote`, `criado_em`, `resumo`, `itens`, `aviso` e `erro`. Basta olhar `ok`:
`true` = aceito (guarde o `lote_id`); `false` = nada foi enviado (registre `erro.mensagem` e a `mensagem` de cada item; siga `erro.repetir`).
Em erro do pedido inteiro (token, JSON, chave, limite), `itens` vem vazio e o motivo fica em `erro`.

Exemplo de 202:

```json
{
  "ok": true,
  "lote_id": "lt_…",
  "desc_lote": "SE-36901-3",
  "criado_em": "2026-12-04T12:40:47.512Z",
  "resumo": { "itens": 1, "aceitos": 1, "recusados": 0 },
  "itens": [
    { "indice": 0, "id_mensagem": "SE-36901-3", "situacao": "aceito", "item_id": "lti_…",
      "mensagem": "Aceito para envio: 1 envio na fila.",
      "envios": [{ "id": "msg_…", "parte": 1, "tipo": "texto", "estado": "aceita" }] }
  ],
  "aviso": "Aceito para envio. Isto não confirma a entrega: acompanhe em GET /v1/lotes/{lote_id}.",
  "erro": null
}
```

Exemplo de 422 (mesma estrutura):

```json
{
  "ok": false,
  "lote_id": null,
  "desc_lote": "SE-36901-3",
  "criado_em": null,
  "resumo": { "itens": 1, "aceitos": 0, "recusados": 1 },
  "itens": [
    { "indice": 0, "id_mensagem": "SE-36901-3", "situacao": "recusado", "mensagem": "Recusado: Confira os campos destacados.",
      "erro": { "codigo": "requisicao_invalida", "mensagem": "Confira os campos destacados.", "campos": { "variaveis.cliente": "Obrigatória." }, "repetir": "corrigir" } }
  ],
  "aviso": "Nenhuma mensagem foi aceita neste pedido: nada foi enviado.",
  "erro": { "codigo": "requisicao_invalida", "mensagem": "Confira os campos destacados.", "campos": { "variaveis.cliente": "Obrigatória." }, "repetir": "corrigir" }
}
```

Com **uma mensagem por envio**, o motivo vem direto em `erro`: leia sempre `erro.codigo`, `erro.mensagem` e `erro.campos`.

**Repetir é seguro:** se a chamada der timeout, repita com a mesma `Idempotency-Key` e o mesmo corpo (vale por 24 h). O IA Talk devolve a resposta original e **não** manda a mensagem de novo.

---

## 4. Consulta (opcional)

- `GET https://<dominio-informado>/app/ia-talk/api/v1/lotes/<lote_id>` — situação de cada mensagem (`enviado`, `falhou`, `em_andamento`…).
- `GET https://<dominio-informado>/app/ia-talk/api/v1/lotes?desc_lote=SE-36901-3` — para achar o lote quando a resposta do POST se perdeu.

Mesmo cabeçalho `Authorization`. Não é preciso consultar para o envio acontecer.

---

## 5. Primeiro teste

1. Enviar para **um telefone** da equipe (não para cliente), com o exemplo da seção 2.
2. Conferir o **202** e a mensagem no WhatsApp.
3. Só depois testar o grupo e ligar no workflow.
