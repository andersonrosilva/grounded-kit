// [Passo 7 · Reindexação] Testes de `rebuildIndex` com cliente de banco falso e embeddings falsos (sem rede, sem Postgres).
// O que se verifica: a sequência de comandos (drop -> schema -> gravação), a contagem, o nome da tabela validado antes
// de qualquer comando, e que falhas não vazam a connection string (regra 18).
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems } from '../../examples/nutrition-pack/data';
import { createNutritionPack } from '../../examples/nutrition-pack/pack';
import { rebuildIndex } from '../../examples/nutrition-pack/reindex';
import type { PgClientLike } from '../../src/retrieval/pgvector';
import { createFakeEmbeddings } from '../fakes/fake-embeddings';

const SECRET_URL = 'postgres://usuario:SENHA-SECRETA@localhost:5432/banco';

/** Cliente falso: guarda cada comando SQL e, opcionalmente, falha nos que contêm um trecho. */
function fakeClient(failOn?: string) {
  const queries: string[] = [];
  const client: PgClientLike = {
    async query(text) {
      queries.push(text.replace(/\s+/g, ' ').trim());
      if (failOn && text.includes(failOn)) throw new Error(`falha em ${SECRET_URL}`);
      return { rows: [] };
    },
  };
  return { client, queries };
}

const index = (queries: string[], start: string) => queries.findIndex((q) => q.startsWith(start));

describe('rebuildIndex', () => {
  it('descarta o índice antes de recriar e só depois grava os itens', async () => {
    const { client, queries } = fakeClient();

    await rebuildIndex(createNutritionPack(), { embeddings: createFakeEmbeddings(8), client });

    const dropTable = index(queries, 'DROP TABLE IF EXISTS knowledge_vectors');
    const dropMeta = index(queries, 'DROP TABLE IF EXISTS knowledge_vectors_meta');
    const createTable = index(queries, 'CREATE TABLE IF NOT EXISTS knowledge_vectors (');
    const firstInsert = index(queries, 'INSERT INTO knowledge_vectors (');
    expect(dropTable).toBe(0);
    expect(dropMeta).toBe(1);
    expect(createTable).toBeGreaterThan(dropMeta);
    expect(firstInsert).toBeGreaterThan(createTable);
  });

  it('indexa todas as receitas do pack e devolve a contagem', async () => {
    const { client, queries } = fakeClient();

    const result = await rebuildIndex(createNutritionPack(), {
      embeddings: createFakeEmbeddings(8),
      client,
    });

    expect(result).toEqual({ indexed: getKnowledgeItems().length });
    expect(queries.filter((q) => q.startsWith('INSERT INTO knowledge_vectors ('))).toHaveLength(
      getKnowledgeItems().length,
    );
  });

  it('registra o modelo e a dimensão atuais nos metadados do índice', async () => {
    const embeddings = createFakeEmbeddings(8);
    const calls: { text: string; params?: unknown[] }[] = [];
    const client: PgClientLike = {
      async query(text, params) {
        calls.push({ text, ...(params ? { params } : {}) });
        return { rows: [] };
      },
    };

    await rebuildIndex(createNutritionPack(), { embeddings, client });

    const meta = calls.find((c) => c.text.includes('INSERT INTO knowledge_vectors_meta'));
    expect(meta?.params).toEqual([embeddings.id, 8]);
  });

  it('rodar duas vezes repete o mesmo ciclo (descarta de novo) e não acumula itens', async () => {
    const { client, queries } = fakeClient();
    const options = { embeddings: createFakeEmbeddings(8), client };

    await rebuildIndex(createNutritionPack(), options);
    await rebuildIndex(createNutritionPack(), options);

    expect(queries.filter((q) => q === 'DROP TABLE IF EXISTS knowledge_vectors')).toHaveLength(2);
    expect(queries.filter((q) => q === 'DROP TABLE IF EXISTS knowledge_vectors_meta')).toHaveLength(
      2,
    );
  });

  it('usa a tabela informada (e a de metadados derivada dela)', async () => {
    const { client, queries } = fakeClient();

    await rebuildIndex(createNutritionPack(), {
      embeddings: createFakeEmbeddings(8),
      client,
      table: 'receitas_vetores',
    });

    expect(queries[0]).toBe('DROP TABLE IF EXISTS receitas_vetores');
    expect(queries[1]).toBe('DROP TABLE IF EXISTS receitas_vetores_meta');
  });

  it('nome de tabela inválido falha antes de qualquer comando no banco', async () => {
    const { client, queries } = fakeClient();

    await expect(
      rebuildIndex(createNutritionPack(), {
        embeddings: createFakeEmbeddings(8),
        client,
        table: 'x; DROP TABLE recipes',
      }),
    ).rejects.toThrow('Nome de tabela inválido');
    expect(queries).toEqual([]);
  });

  it('se o DROP falha, nada é indexado e o erro não vaza a connection string', async () => {
    const { client, queries } = fakeClient('DROP TABLE');

    const error = (await rebuildIndex(createNutritionPack(), {
      embeddings: createFakeEmbeddings(8),
      client,
    }).catch((e: unknown) => e)) as Error;

    expect(error.message).toContain('falha ao descartar');
    expect(error.message).not.toContain('SENHA-SECRETA');
    expect(queries.some((q) => q.startsWith('INSERT INTO knowledge_vectors ('))).toBe(false);
  });

  it('se os embeddings falham depois do DROP, o erro sobe e nada é gravado', async () => {
    const { client, queries } = fakeClient();
    const embeddings = {
      ...createFakeEmbeddings(8),
      async embed(): Promise<number[][]> {
        throw new Error('embeddings fora do ar');
      },
    };

    await expect(rebuildIndex(createNutritionPack(), { embeddings, client })).rejects.toThrow(
      'embeddings fora do ar',
    );
    expect(queries.some((q) => q.startsWith('INSERT INTO knowledge_vectors ('))).toBe(false);
  });
});
