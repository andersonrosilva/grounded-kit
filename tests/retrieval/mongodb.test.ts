// [Passo 3 · MongoDB, unitário] Testes de `src/retrieval/mongodb` com um `db` falso — roda na suíte padrão, sem banco.
// Cumpre: ADR-013; regras 16, 17, 18.
//
// Decisões documentadas aqui:
//  - Coleção padrão: `knowledge_vectors`; metadados em `<coleção>_meta`; índice padrão `knowledge_vector_index`.
//  - Nome de coleção válido: letra ou `_` seguida de letras, dígitos e `_`; inválido faz `createMongoVectorStore` LANÇAR.
//  - O documento de metadados é `{ _id: 'index', embeddingsId, dimensions }`.
//  - O `query` usa `$vectorSearch` e devolve linhas `{ _id, payload, score }` já ordenadas; `score` é repassado como veio.
//  - Vetor de dimensão errada é rejeitado ANTES de falar com o banco.
import { describe, expect, it, vi } from 'vitest';
import {
  createMongoVectorStore,
  type MongoCollectionLike,
  type MongoDbLike,
  type MongoSearchIndexDescription,
} from '../../src/retrieval/mongodb';
import type { KnowledgeItem, VectorItem } from '../../src/retrieval/types';

const INFO = { embeddingsId: 'modelo-teste', dimensions: 3 };

type Doc = Record<string, unknown>;

interface FakeBehavior {
  meta?: Doc | null;
  searchIndexes?: unknown[];
  aggregateRows?: unknown[];
  failWith?: Error;
}

function makeDb(behavior: FakeBehavior = {}) {
  const calls = {
    collections: [] as string[],
    findOne: [] as { collection: string; filter: Doc }[],
    replaceOne: [] as { collection: string; filter: Doc; doc: Doc; upsert: boolean }[],
    aggregate: [] as Doc[][],
    listSearchIndexes: [] as (string | undefined)[],
    createSearchIndex: [] as MongoSearchIndexDescription[],
  };
  const guard = () => {
    if (behavior.failWith) throw behavior.failWith;
  };

  function collectionOf(name: string): MongoCollectionLike {
    calls.collections.push(name);
    return {
      findOne: vi.fn(async (filter: Doc) => {
        guard();
        calls.findOne.push({ collection: name, filter });
        return behavior.meta ?? null;
      }),
      replaceOne: vi.fn(async (filter: Doc, doc: Doc, options: { upsert: boolean }) => {
        guard();
        calls.replaceOne.push({ collection: name, filter, doc, upsert: options.upsert });
        return {};
      }),
      aggregate: vi.fn((pipeline: Doc[]) => {
        calls.aggregate.push(pipeline);
        return {
          toArray: async () => {
            guard();
            return behavior.aggregateRows ?? [];
          },
        };
      }),
      listSearchIndexes: vi.fn((indexName?: string) => {
        calls.listSearchIndexes.push(indexName);
        return {
          toArray: async () => {
            guard();
            return behavior.searchIndexes ?? [];
          },
        };
      }),
      createSearchIndex: vi.fn(async (description: MongoSearchIndexDescription) => {
        guard();
        calls.createSearchIndex.push(description);
        return description.name;
      }),
    };
  }

  const db: MongoDbLike = { collection: vi.fn(collectionOf) };
  const touchedDatabase = () =>
    calls.findOne.length +
    calls.replaceOne.length +
    calls.aggregate.length +
    calls.listSearchIndexes.length +
    calls.createSearchIndex.length;
  return { db, calls, touchedDatabase };
}

const itemOf = (id: string, vector: number[], extra: Partial<KnowledgeItem> = {}): VectorItem => ({
  id,
  vector,
  payload: { id, text: `texto de ${id}`, ...extra },
});

describe('createMongoVectorStore (db falso)', () => {
  it('expõe info com embeddingsId e dimensions informados', () => {
    const { db } = makeDb();
    expect(createMongoVectorStore({ ...INFO, db }).info).toEqual(INFO);
  });

  it('ensureSchema registra o modelo e cria o índice vetorial com a dimensão e o cosseno', async () => {
    const { db, calls } = makeDb();

    await createMongoVectorStore({ ...INFO, db }).ensureSchema();

    const registered = calls.replaceOne.find(
      (call) => call.collection === 'knowledge_vectors_meta',
    );
    expect(registered?.doc).toEqual({
      _id: 'index',
      embeddingsId: 'modelo-teste',
      dimensions: 3,
    });
    expect(registered?.upsert).toBe(true);

    expect(calls.createSearchIndex).toHaveLength(1);
    const [index] = calls.createSearchIndex;
    expect(index?.name).toBe('knowledge_vector_index');
    expect(index?.type).toBe('vectorSearch');
    expect(index?.definition).toEqual({
      fields: [{ type: 'vector', path: 'vector', numDimensions: 3, similarity: 'cosine' }],
    });
  });

  it('usa os nomes padrão e respeita coleção e índice informados', async () => {
    const padrao = makeDb();
    await createMongoVectorStore({ ...INFO, db: padrao.db }).ensureSchema();
    expect(padrao.calls.collections).toEqual(['knowledge_vectors', 'knowledge_vectors_meta']);

    const custom = makeDb();
    await createMongoVectorStore({
      ...INFO,
      db: custom.db,
      collection: 'minha_colecao',
      indexName: 'meu-indice',
    }).ensureSchema();
    expect(custom.calls.collections).toEqual(['minha_colecao', 'minha_colecao_meta']);
    expect(custom.calls.listSearchIndexes).toEqual(['meu-indice']);
    expect(custom.calls.createSearchIndex[0]?.name).toBe('meu-indice');
  });

  it('ensureSchema não recria o índice vetorial que já existe', async () => {
    const { db, calls } = makeDb({ searchIndexes: [{ name: 'knowledge_vector_index' }] });
    await createMongoVectorStore({ ...INFO, db }).ensureSchema();
    expect(calls.createSearchIndex).toEqual([]);
  });

  it('ensureSchema passa quando o índice existente usa o mesmo modelo e dimensão', async () => {
    const { db, calls } = makeDb({
      meta: { _id: 'index', embeddingsId: 'modelo-teste', dimensions: 3 },
    });
    await expect(createMongoVectorStore({ ...INFO, db }).ensureSchema()).resolves.toBeUndefined();
    // Metadados já existentes não são sobrescritos.
    expect(calls.replaceOne).toEqual([]);
  });

  it('ensureSchema falha com erro explícito se o índice existente usa outro modelo (regra 17)', async () => {
    const { db, calls } = makeDb({
      meta: { _id: 'index', embeddingsId: 'outro-modelo', dimensions: 3 },
    });
    await expect(createMongoVectorStore({ ...INFO, db }).ensureSchema()).rejects.toThrow(
      /reindex/i,
    );
    expect(calls.createSearchIndex).toEqual([]);
  });

  it('ensureSchema falha com erro explícito se o índice existente usa outra dimensão (regra 17)', async () => {
    const { db } = makeDb({
      meta: { _id: 'index', embeddingsId: 'modelo-teste', dimensions: 768 },
    });
    await expect(createMongoVectorStore({ ...INFO, db }).ensureSchema()).rejects.toThrow(
      /reindex/i,
    );
  });

  it('upsert grava por _id com upsert=true, sem montar filtro a partir de texto', async () => {
    const { db, calls } = makeDb();
    const store = createMongoVectorStore({ ...INFO, db });
    const hostile = itemOf('x"}, {"$where": "1', [0.1, 0.2, 0.3], {
      text: 'texto com $ e "aspas"',
    });

    await store.upsert([hostile]);

    expect(calls.replaceOne).toHaveLength(1);
    const [call] = calls.replaceOne;
    expect(call?.collection).toBe('knowledge_vectors');
    expect(call?.upsert).toBe(true);
    expect(call?.filter).toEqual({ _id: hostile.id });
    expect(call?.doc).toEqual({
      _id: hostile.id,
      vector: hostile.vector,
      payload: hostile.payload,
    });
  });

  it('upsert de lista vazia não fala com o banco', async () => {
    const { db, touchedDatabase } = makeDb();
    await createMongoVectorStore({ ...INFO, db }).upsert([]);
    expect(touchedDatabase()).toBe(0);
  });

  it('upsert rejeita vetor de dimensão errada antes de gravar qualquer item', async () => {
    const { db, touchedDatabase } = makeDb();
    await expect(
      createMongoVectorStore({ ...INFO, db }).upsert([
        itemOf('ok', [1, 0, 0]),
        itemOf('a', [1, 0]),
      ]),
    ).rejects.toThrow();
    expect(touchedDatabase()).toBe(0);
  });

  it('query monta o $vectorSearch e converte as linhas preservando a ordem e o score do Atlas', async () => {
    const { db, calls } = makeDb({
      aggregateRows: [
        { _id: 'a', payload: { id: 'a', text: 'A' }, score: 0.95 },
        { _id: 'b', payload: { id: 'b', text: 'B' }, score: 0.7 },
      ],
    });

    const hits = await createMongoVectorStore({ ...INFO, db }).query([1, 0, 0], { topK: 3 });

    expect(hits.map((hit) => hit.id)).toEqual(['a', 'b']);
    expect(hits[0]?.score).toBeCloseTo(0.95, 10);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
    expect(hits[0]?.payload).toEqual({ id: 'a', text: 'A' });

    const [pipeline] = calls.aggregate;
    expect(pipeline?.[0]).toEqual({
      $vectorSearch: {
        index: 'knowledge_vector_index',
        path: 'vector',
        queryVector: [1, 0, 0],
        numCandidates: 100,
        limit: 3,
      },
    });
    expect(pipeline?.[1]).toEqual({
      $project: { payload: 1, score: { $meta: 'vectorSearchScore' } },
    });
  });

  it('query mantém limit <= numCandidates e respeita o numCandidates configurado', async () => {
    const grande = makeDb();
    await createMongoVectorStore({ ...INFO, db: grande.db }).query([1, 0, 0], { topK: 50 });
    const stage = grande.calls.aggregate[0]?.[0]?.$vectorSearch as Record<string, number>;
    expect(stage.limit).toBe(50);
    expect(stage.numCandidates).toBe(1000);

    const baixo = makeDb();
    await createMongoVectorStore({ ...INFO, db: baixo.db, numCandidates: 5 }).query([1, 0, 0], {
      topK: 20,
    });
    const clamped = baixo.calls.aggregate[0]?.[0]?.$vectorSearch as Record<string, number>;
    expect(clamped.numCandidates).toBeGreaterThanOrEqual(clamped.limit!);
  });

  it('query sem linhas devolve lista vazia', async () => {
    const { db } = makeDb({ aggregateRows: [] });
    expect(await createMongoVectorStore({ ...INFO, db }).query([1, 0, 0], { topK: 3 })).toEqual([]);
  });

  it('query com topK menor que 1 devolve vazio sem falar com o banco', async () => {
    const { db, touchedDatabase } = makeDb();
    const store = createMongoVectorStore({ ...INFO, db });
    expect(await store.query([1, 0, 0], { topK: 0 })).toEqual([]);
    expect(touchedDatabase()).toBe(0);
  });

  it('query rejeita vetor de dimensão errada antes de falar com o banco', async () => {
    const { db, touchedDatabase } = makeDb();
    await expect(
      createMongoVectorStore({ ...INFO, db }).query([1, 0], { topK: 3 }),
    ).rejects.toThrow();
    expect(touchedDatabase()).toBe(0);
  });

  it('rejeita nomes inseguros de coleção, índice e numCandidates inválido', () => {
    const { db } = makeDb();
    for (const collection of ['a.b', 'a b', '1colecao', '', '$cmd', 'system.x', 'a-b']) {
      expect(
        () => createMongoVectorStore({ ...INFO, db, collection }),
        `coleção ${JSON.stringify(collection)}`,
      ).toThrow();
    }
    for (const indexName of ['a b', '1indice', '', 'a.b', '$x']) {
      expect(
        () => createMongoVectorStore({ ...INFO, db, indexName }),
        `índice ${JSON.stringify(indexName)}`,
      ).toThrow();
    }
    for (const numCandidates of [0, -1, 1.5, 10_001]) {
      expect(() => createMongoVectorStore({ ...INFO, db, numCandidates })).toThrow();
    }
    for (const collection of ['knowledge_vectors', '_privada', 'Itens2']) {
      expect(() => createMongoVectorStore({ ...INFO, db, collection })).not.toThrow();
    }
    expect(() => createMongoVectorStore({ ...INFO, db, indexName: 'meu-indice_2' })).not.toThrow();
  });

  it('rejeita dimensão inválida na criação', () => {
    const { db } = makeDb();
    for (const dimensions of [0, -3, 1.5, Number.NaN]) {
      expect(() => createMongoVectorStore({ embeddingsId: 'm', dimensions, db })).toThrow();
    }
  });

  it('nunca inclui a connection string em erros (regra 18)', async () => {
    const leaky = new Error(
      'connect failed: mongodb+srv://usuario:SENHA-SECRETA@cluster0.example.net',
    );
    const { db } = makeDb({ failWith: leaky });
    const store = createMongoVectorStore({ ...INFO, db });

    const failures = await Promise.all([
      store.ensureSchema().catch((e: unknown) => e),
      store.upsert([itemOf('a', [1, 0, 0])]).catch((e: unknown) => e),
      store.query([1, 0, 0], { topK: 1 }).catch((e: unknown) => e),
    ]);

    for (const failure of failures) {
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).not.toContain('SENHA-SECRETA');
    }
  });
});
