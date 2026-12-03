// [Epic 003 · Integração opt-in] Só roda com DATABASE_URL (Postgres no ar e `pnpm db:migrate && pnpm db:seed` feitos).
// É SOMENTE LEITURA (SELECT): não grava nem apaga nada, por isso dispensa schema temporário.
// Sem a variável, a suíte é pulada e `pnpm test` continua sem rede e sem banco (regra 3 do epic).
import { afterAll, describe, expect, it } from 'vitest';
import { getKnowledgeItems, getNutritionTable } from '../../examples/nutrition-pack/data';
import { createDb, type DbConnection } from '../../examples/nutrition-pack/db/client';
import { loadPackDataFromDb } from '../../examples/nutrition-pack/db/repository';

describe.skipIf(!process.env.DATABASE_URL)('loadPackDataFromDb (Postgres real, só leitura)', () => {
  const connection: DbConnection | undefined = process.env.DATABASE_URL
    ? createDb(process.env)
    : undefined;

  afterAll(async () => {
    await connection?.close();
  });

  it('devolve itens e tabela equivalentes aos de data.ts (com o seed sintético; receitas extras do arquivo são ignoradas)', async () => {
    if (!connection) throw new Error('sem conexão');

    const all = await loadPackDataFromDb(connection.db);
    // O banco pode ter mais receitas (`pnpm db:seed -- --recipes`): compara só as de data.ts.
    const baseIds = new Set(getKnowledgeItems().map((item) => item.id));
    const data = { ...all, items: all.items.filter((item) => baseIds.has(item.id)) };

    const expected = [...getKnowledgeItems()].sort((a, b) => a.id.localeCompare(b.id));
    const ingredientsOf = (text: string) => text.split('Ingredientes: ')[1]?.split('. Preparo:')[0];

    expect(data.items.map((item) => item.id)).toEqual(expected.map((item) => item.id));
    data.items.forEach((item, index) => {
      expect(item.metadata).toEqual(expected[index]?.metadata);
      expect(ingredientsOf(item.text)).toBe(ingredientsOf(expected[index]?.text ?? ''));
    });
    for (const [key, fact] of Object.entries(getNutritionTable())) {
      expect(data.table[key]).toEqual(fact);
    }
  });
});
