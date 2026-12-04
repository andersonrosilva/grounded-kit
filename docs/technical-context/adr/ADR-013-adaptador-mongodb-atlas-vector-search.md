# ADR-013: Adaptador `VectorStore` para MongoDB Atlas Vector Search, sem dependência do driver

**Status:** Aceita · **Data:** 2026-12-03 · **Relacionados:** ADR-001, ADR-004, ADR-008, ADR-010 (emenda pgvector), ADR-011

## Contexto
O kit é reutilizável por outros projetos, e nem todos usam Postgres. A porta `VectorStore` (`upsert`/`query`/`info`) já é
agnóstica de banco; faltava uma segunda implementação de banco real para provar isso e oferecer a opção.

## Decisão
- Novo subpath `ai-kit/retrieval/mongodb` (`src/retrieval/mongodb/index.ts`) com `createMongoVectorStore`, que implementa
  `VectorStore` sobre **MongoDB Atlas Vector Search** (`$vectorSearch`).
- **O driver `mongodb` não é dependência do kit**, nem de desenvolvimento. O adaptador recebe um `db` estrutural
  (`MongoDbLike`, compatível com o `Db` do driver oficial >= 6.6), no mesmo padrão do `PgClientLike`. Por isso não há
  dependência nova a justificar e o core continua sem importar driver nenhum (CR-01).
- Duas coleções: itens (`{ _id, vector, payload }`) e metadados (`{ _id: 'index', embeddingsId, dimensions }`).
  `ensureSchema()` registra o modelo, falha pedindo reindexação se modelo ou dimensão divergirem (regra 17) e cria o
  índice vetorial (cosseno) se ele não existir.
- Falhas do driver viram mensagem genérica; a connection string nunca aparece em erro nem no tracer (regra 18).
- Nomes de coleção e índice são validados; valores de itens vão sempre como dados do documento, nunca montados em filtro.

## Consequências
- (+) Segunda implementação real da porta; outro projeto escolhe Postgres ou Mongo sem tocar o core.
- (+) Suíte padrão continua sem banco e sem rede: testes unitários com `db` falso.
- (−) `$vectorSearch` exige Atlas (ou Atlas local); um `mongod` comum não serve.
- (−) O índice vetorial do Atlas é criado de forma assíncrona: a primeira consulta após `ensureSchema()` pode voltar vazia.
- (−) `score` é o `vectorSearchScore` (0–1), não o cosseno cru. A ordem é equivalente; o valor não é comparável com os
  outros adaptadores. Nada no kit usa o valor absoluto hoje.
- (−) **Não verificado contra Atlas real nem contra o driver real:** a compatibilidade estrutural de `MongoDbLike` com `Db`
  e o comportamento do índice foram escritos a partir da documentação. Falta uma integração opt-in (ex.: `MONGODB_URL`)
  rodando o contrato `tests/contract/vector-store.contract.ts`, que exigiria o driver como dependência de desenvolvimento
  (outro ADR).

## Alternativas consideradas
- Importar o driver `mongodb` no adaptador: acopla o kit a uma versão e exige dependência (peer opcional) + ADR.
- Converter o score para cosseno cru: a fórmula exata não foi confirmada na documentação; preferiu-se não inventar.
- Camada de dados do pack (fonte da verdade) também em Mongo: fora de escopo; é outra costura (`loadPackDataFromDb`).
