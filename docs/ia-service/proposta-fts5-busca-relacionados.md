# Proposta — índice FTS5 para a busca de chamados relacionados

**Status:** proposta, não implementada. A implementação depende de autorização, porque exige migração no banco do IA Service.
**Data:** 2026-12-10 · **Origem:** queda de conexão da Jaade IA (#037219)

## Problema

`listarChamadosRelacionados` (`apps/IA Service/backend/repositories/chamado-repository.js`) precisa encontrar os chamados que contêm algum dos termos da busca (até 36). Hoje o pré-filtro roda `svc_possivel_relacionado` (uma função JavaScript) para **cada chamado e cada posicionamento** da empresa. O custo cresce de forma linear com a base:

| Base local (2026-12-10) | Valor |
|---|---|
| Chamados | 1.781 (≈ 0,8 MB de texto) |
| Posicionamentos | 9.131 (≈ 2,0 MB de texto) |
| Tempo da busca (pré-filtro de 2026-12-10) | ≈ 170 ms a 550 ms |

A produção tem bem mais chamados. Com `IA_SERVICE_BUSCA_WORKER=1` a busca já não trava o processo principal, mas continua demorando proporcionalmente à base.

## Proposta

Uma tabela FTS5 só para o **pré-filtro**: ela devolve os IDs candidatos, e a pontuação continua sendo feita pelo código atual. Assim o ranking não muda. O SQLite embutido no `better-sqlite3` (3.53.1) já vem com FTS5.

```sql
-- migração nova (número a definir)
CREATE VIRTUAL TABLE chamados_busca_fts USING fts5(
  empresa_id UNINDEXED,
  chamado_id UNINDEXED,
  texto,                                   -- problema + histórico, já normalizado
  tokenize = "unicode61 remove_diacritics 2"
);
```

- **Conteúdo de `texto`:** o mesmo que a pontuação usa hoje: título sem prefixo, assunto, breve descrição, descrição, informações adicionais, observações e assunto/descrição/resultado de todos os posicionamentos. Tudo passa por `redigirTexto`, minúsculas e remoção de acentos. Esse é o mesmo texto que `_pontuarSimilaridade` recebe, então o filtro nunca descarta um chamado que a pontuação aceitaria.
- **Consulta:** `SELECT chamado_id FROM chamados_busca_fts WHERE chamados_busca_fts MATCH ? AND empresa_id = ?`, com os termos unidos por `OR` (cada termo entre aspas, para não interpretar sintaxe FTS). Depois vem a mesma consulta em lote de hoje para chamados e posicionamentos, e a mesma pontuação.
- **Escopo PA (`cliente_pa`):** continua filtrado por `cliente_id` depois do FTS, como hoje.

## Manter o índice atualizado

- **Na gravação:** em `upsertChamado` e `upsertPosicionamento` (chamado-repository), regravar a linha do chamado no FTS (`DELETE` + `INSERT`) dentro da mesma transação.
- **Na exclusão de chamado/posicionamento:** remover ou regravar a linha.
- **Sem gatilhos SQL:** a normalização (`redigirTexto`, acentos) é feita em JavaScript e não existe em SQL.

## Carga inicial

- A migração cria a tabela vazia. Um job preenche em lotes de cerca de 500 chamados, com pausa entre os lotes, sem travar o site.
- Enquanto a carga não termina (marcador numa tabela de controle), a busca usa o pré-filtro atual. Quando termina, passa a usar o FTS. Nada quebra no meio do caminho.
- **Estimativa:** o índice FTS5 costuma ocupar de 30% a 60% do texto indexado. Na base local seriam cerca de 1–2 MB; em produção, proporcional.

## Garantia de ranking igual

- **Teste de equivalência:** para uma amostra de chamados, comparar o resultado com FTS e sem FTS (ordem, pontuação, motivos e posicionamentos), exigindo 0 diferenças.
- **Termos especiais:** o pré-filtro atual tem uma regra conservadora para textos com URL e com CPF/CNPJ (a redação altera esses trechos). No FTS a regra se mantém naturalmente, porque o texto indexado já é o texto redigido.
- **Liga/desliga:** `IA_SERVICE_BUSCA_FTS=1`, desligado por padrão. Desligado, o comportamento é o de hoje.

## Riscos

| Risco | Mitigação |
|---|---|
| Índice desatualizado (gravação fora dos dois pontos) | Auditoria: contar chamados sem linha no FTS; job de recarga sob demanda |
| Tamanho do banco | Estimado em menos de 60% do texto; medir na homologação |
| Migração em produção | Feita só pelo site (como as demais); backup do banco no `3-atualizar.ps1` antes de extrair |

## Decisão pendente

Autorizar a migração e a implementação com a chave **desligada**.
