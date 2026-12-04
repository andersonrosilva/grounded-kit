/**
 * [Passo 3 · Adaptador MongoDB] `VectorStore` sobre MongoDB Atlas Vector Search (subpath `ai-kit/retrieval/mongodb`).
 * Cumpre: ADR-013, ADR-008, ADR-004 (o driver `mongodb` NÃO é dependência do kit). Regras: 16, 17, 18. CR-04.
 *
 * O `db` é um tipo mínimo compatível com o driver oficial (`Db` do pacote `mongodb`, versão >= 6.6): assim o adaptador
 * é testável com um banco falso e não importa o driver diretamente. A connection string vem do chamador e NUNCA é
 * logada nem enviada ao tracer (regra 18): toda falha do driver vira uma mensagem genérica.
 *
 * Requisitos do servidor: `$vectorSearch` só existe no Atlas (ou Atlas local). Um `mongod` comum não o executa.
 *
 * Modelo de dados (duas coleções, nome base configurável):
 *  - `<collection>`: um documento por item, `{ _id: id, vector: number[], payload: KnowledgeItem }`.
 *  - `<collection>_meta`: um documento `{ _id: 'index', embeddingsId, dimensions }` com o modelo que construiu o índice.
 *
 * Diferenças em relação ao pgvector:
 *  - O índice vetorial do Atlas é criado de forma ASSÍNCRONA: logo após `ensureSchema()` a primeira consulta pode voltar
 *    vazia até o índice ficar pronto (estado READY no Atlas).
 *  - `score` é o `vectorSearchScore` do Atlas, na escala 0–1 (maior = mais similar). A ORDEM é a do cosseno, mas o valor
 *    não é o cosseno cru como no memory-store/pgvector; não compare scores entre adaptadores.
 */
import type { IndexInfo, KnowledgeItem, VectorStore } from '../types';

export interface MongoCursorLike {
  toArray(): Promise<unknown[]>;
}

export interface MongoSearchIndexDescription {
  name: string;
  type: 'vectorSearch';
  definition: Record<string, unknown>;
}

export interface MongoCollectionLike {
  findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  replaceOne(
    filter: Record<string, unknown>,
    replacement: Record<string, unknown>,
    options: { upsert: boolean },
  ): Promise<unknown>;
  aggregate(pipeline: Record<string, unknown>[]): MongoCursorLike;
  listSearchIndexes(name?: string): MongoCursorLike;
  createSearchIndex(description: MongoSearchIndexDescription): Promise<unknown>;
}

export interface MongoDbLike {
  collection(name: string): MongoCollectionLike;
}

export interface MongoVectorStoreOptions extends IndexInfo {
  db: MongoDbLike;
  /** Coleção dos itens (a de metadados é `<collection>_meta`). Padrão: `knowledge_vectors`. */
  collection?: string;
  /** Nome do índice de busca vetorial no Atlas. Padrão: `knowledge_vector_index`. */
  indexName?: string;
  /** Candidatos considerados pelo `$vectorSearch`. Padrão: `max(topK * 20, 100)`, limitado a 10000 e nunca menor que `topK`. */
  numCandidates?: number;
}

export interface MongoVectorStore extends VectorStore {
  /** Registra o modelo do índice, cria a coleção e o índice vetorial do Atlas e valida compatibilidade (regra 17). */
  ensureSchema(): Promise<void>;
}

const MAX_NUM_CANDIDATES = 10_000;
const META_ID = 'index';

export function createMongoVectorStore(options: MongoVectorStoreOptions): MongoVectorStore {
  const collectionName = options.collection ?? 'knowledge_vectors';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(collectionName)) {
    throw new Error(`Nome de coleção inválido: ${collectionName}`);
  }
  const indexName = options.indexName ?? 'knowledge_vector_index';
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(indexName)) {
    throw new Error(`Nome de índice inválido: ${indexName}`);
  }
  if (!Number.isInteger(options.dimensions) || options.dimensions <= 0) {
    throw new Error(`Dimensão inválida: ${options.dimensions}`);
  }
  if (
    options.numCandidates !== undefined &&
    (!Number.isInteger(options.numCandidates) ||
      options.numCandidates <= 0 ||
      options.numCandidates > MAX_NUM_CANDIDATES)
  ) {
    throw new Error(`numCandidates inválido: ${options.numCandidates}`);
  }

  const items = options.db.collection(collectionName);
  const meta = options.db.collection(`${collectionName}_meta`);

  // Ponto único de acesso ao banco: nunca propaga a mensagem original (pode conter a connection string — regra 18).
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch {
      throw new Error('mongodb: falha ao executar operação no banco');
    }
  }

  function assertDimensions(vector: number[]): void {
    if (vector.length !== options.dimensions) {
      throw new Error(
        `Vetor de dimensão incorreta: esperado ${options.dimensions}, recebido ${vector.length}`,
      );
    }
  }

  return {
    info: { embeddingsId: options.embeddingsId, dimensions: options.dimensions },

    async ensureSchema() {
      const existing = await run(() => meta.findOne({ _id: META_ID }));

      if (existing) {
        if (existing.embeddingsId !== options.embeddingsId) {
          throw new Error(
            `Índice criado com outro modelo (${String(existing.embeddingsId)} vs ${options.embeddingsId}): reindexar`,
          );
        }
        if (Number(existing.dimensions) !== options.dimensions) {
          throw new Error(
            `Índice criado com outra dimensão (${String(existing.dimensions)} vs ${options.dimensions}): reindexar`,
          );
        }
      } else {
        await run(() =>
          meta.replaceOne(
            { _id: META_ID },
            {
              _id: META_ID,
              embeddingsId: options.embeddingsId,
              dimensions: options.dimensions,
            },
            { upsert: true },
          ),
        );
      }

      const indexes = await run(() => items.listSearchIndexes(indexName).toArray());
      if (indexes.length === 0) {
        await run(() =>
          items.createSearchIndex({
            name: indexName,
            type: 'vectorSearch',
            definition: {
              fields: [
                {
                  type: 'vector',
                  path: 'vector',
                  numDimensions: options.dimensions,
                  similarity: 'cosine',
                },
              ],
            },
          }),
        );
      }
    },

    async upsert(batch) {
      // Valida tudo antes de gravar qualquer item.
      for (const item of batch) assertDimensions(item.vector);
      for (const item of batch) {
        await run(() =>
          items.replaceOne(
            { _id: item.id },
            { _id: item.id, vector: item.vector, payload: item.payload },
            { upsert: true },
          ),
        );
      }
    },

    async query(vector, opts) {
      assertDimensions(vector);
      const topK = Math.floor(opts.topK);
      if (!(topK >= 1)) return [];

      const numCandidates = Math.max(
        topK,
        options.numCandidates ?? Math.min(Math.max(topK * 20, 100), MAX_NUM_CANDIDATES),
      );

      const rows = (await run(() =>
        items
          .aggregate([
            {
              $vectorSearch: {
                index: indexName,
                path: 'vector',
                queryVector: vector,
                numCandidates,
                limit: topK,
              },
            },
            { $project: { payload: 1, score: { $meta: 'vectorSearchScore' } } },
          ])
          .toArray(),
      )) as { _id: string; payload: KnowledgeItem; score: number }[];

      return rows.map((row) => ({
        id: String(row._id),
        payload: row.payload,
        score: Number(row.score), // maior = mais similar (escala 0–1 do Atlas)
      }));
    },
  };
}
