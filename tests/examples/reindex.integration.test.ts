// [Passo 7 · Reindexação, integração opt-in] `rebuildIndex` contra um Postgres com pgvector de verdade.
// Só roda com `PGVECTOR_URL`; sem ela a suíte é pulada e `pnpm test` segue sem rede e sem banco.
// Cada teste usa uma tabela própria (nome aleatório) e o `afterAll` apaga as duas (índice e `_meta`); a tabela real
// `knowledge_vectors` nunca é tocada. Embeddings falsos (sem Gemini); a connection string nunca é impressa (regra 18).
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getKnowledgeItems } from '../../examples/nutrition-pack/data';
import { createNutritionPack } from '../../examples/nutrition-pack/pack';
import { rebuildIndex } from '../../examples/nutrition-pack/reindex';
import { createPgVectorStore } from '../../src/retrieval/pgvector';
import { createFakeEmbeddings } from '../fakes/fake-embeddings';

describe.skipIf(!process.env.PGVECTOR_URL)('rebuildIndex · integração (opt-in)', () => {
  let pool: Pool;
  const tables: string[] = [];

  const newTable = () => {
    const table = `reindex_${randomBytes(6).toString('hex')}`;
    tables.push(table);
    return table;
  };
  const rowCount = async (table: string) =>
    Number((await pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.PGVECTOR_URL });
  });

  afterAll(async () => {
    for (const table of tables) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(`DROP TABLE IF EXISTS ${table}_meta`);
    }
    await pool.end();
  });

  it('indexa todas as receitas e a consulta devolve a receita certa', async () => {
    const table = newTable();
    const embeddings = createFakeEmbeddings(64);
    const items = getKnowledgeItems();

    const result = await rebuildIndex(createNutritionPack(), { embeddings, client: pool, table });

    expect(result.indexed).toBe(items.length);
    expect(await rowCount(table)).toBe(items.length);

    const store = createPgVectorStore({
      client: pool,
      embeddingsId: embeddings.id,
      dimensions: embeddings.dimensions,
      table,
    });
    const target = items[1];
    const [vector] = await embeddings.embed([target?.text ?? '']);
    const hits = await store.query(vector ?? [], { topK: 1 });
    expect(hits[0]?.id).toBe(target?.id);
  });

  it('remove do índice o que não está mais na base (o upsert nunca remove)', async () => {
    const table = newTable();
    const embeddings = createFakeEmbeddings(64);
    const old = createPgVectorStore({
      client: pool,
      embeddingsId: embeddings.id,
      dimensions: embeddings.dimensions,
      table,
    });
    await old.ensureSchema();
    const [vector] = await embeddings.embed(['receita antiga que saiu da base']);
    await old.upsert([
      { id: 'receita-antiga', vector: vector ?? [], payload: { id: 'receita-antiga', text: 'x' } },
    ]);
    expect(await rowCount(table)).toBe(1);

    await rebuildIndex(createNutritionPack(), { embeddings, client: pool, table });

    const ids = (await pool.query(`SELECT id FROM ${table}`)).rows.map((row) => row.id);
    expect(ids).not.toContain('receita-antiga');
    expect(ids).toHaveLength(getKnowledgeItems().length);
  });

  it('trocar a dimensão: o índice antigo é recusado, e o reindex o reconstrói', async () => {
    const table = newTable();
    const small = createFakeEmbeddings(32);
    const large = createFakeEmbeddings(64);
    await rebuildIndex(createNutritionPack(), { embeddings: small, client: pool, table });

    const stale = createPgVectorStore({
      client: pool,
      embeddingsId: large.id,
      dimensions: large.dimensions,
      table,
    });
    await expect(stale.ensureSchema()).rejects.toThrow();

    await rebuildIndex(createNutritionPack(), { embeddings: large, client: pool, table });
    await expect(stale.ensureSchema()).resolves.toBeUndefined();
    expect(await rowCount(table)).toBe(getKnowledgeItems().length);
  });

  it('rodar duas vezes dá o mesmo estado (sem duplicar)', async () => {
    const table = newTable();
    const embeddings = createFakeEmbeddings(64);

    await rebuildIndex(createNutritionPack(), { embeddings, client: pool, table });
    await rebuildIndex(createNutritionPack(), { embeddings, client: pool, table });

    expect(await rowCount(table)).toBe(getKnowledgeItems().length);
  });
});
