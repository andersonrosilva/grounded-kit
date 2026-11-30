// [Epic 003 · Injeção de dados] `createNutritionPack(data?)`: sem argumento mantém o comportamento de `data.ts`; com
// argumento usa os itens e a tabela recebidos, nos guardrails e no validator também. E `loadPack` (PACK_SOURCE).
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems } from '../../examples/nutrition-pack/data';
import { createNutritionPack } from '../../examples/nutrition-pack/pack';
import { loadPack } from '../../examples/nutrition-pack/pack-source';

const CUSTOM_ITEMS = [
  { id: 'custom-1', text: 'Receita X (1 porção).', metadata: { title: 'X', calories: 1 } },
];
const CUSTOM_TABLE = {
  'queijo teste': { kcalPer100g: 100, allergens: ['leite'] },
};

describe('createNutritionPack(data?)', () => {
  it('sem argumento usa os dados de data.ts', () => {
    expect(createNutritionPack().knowledge?.items).toEqual(getKnowledgeItems());
  });

  it('com argumento usa os itens recebidos', () => {
    const pack = createNutritionPack({ items: CUSTOM_ITEMS, table: CUSTOM_TABLE });
    expect(pack.knowledge?.items).toEqual(CUSTOM_ITEMS);
  });

  it('o validator de calorias usa a tabela recebida', async () => {
    const pack = createNutritionPack({ items: CUSTOM_ITEMS, table: CUSTOM_TABLE });
    const validator = pack.validators?.[0];
    const output = (calories: number) => ({
      title: 't',
      ingredients: [{ name: 'Queijo Teste', grams: 200 }],
      calories,
      steps: ['s'],
    });

    expect(await validator?.validate(output(200))).toEqual({ ok: true });
    expect(await validator?.validate(output(500))).toMatchObject({ ok: false });
    // Ingrediente da tabela padrão, mas fora da tabela recebida, reprova.
    const outside = { ...output(200), ingredients: [{ name: 'tomate', grams: 100 }] };
    expect(await validator?.validate(outside)).toMatchObject({ ok: false });
  });

  it('o guardrail post usa os alérgenos da tabela recebida', async () => {
    const pack = createNutritionPack({ items: CUSTOM_ITEMS, table: CUSTOM_TABLE });
    const post = pack.guardrails?.find((guardrail) => guardrail.stage === 'post');
    const output = {
      title: 't',
      ingredients: [{ name: 'queijo teste', grams: 10 }],
      calories: 10,
      steps: ['s'],
    };

    const verdict = await post?.check({ input: { request: 'x', allergens: ['leite'] }, output });
    expect(verdict).toMatchObject({ action: 'block' });
  });
});

describe('loadPack (PACK_SOURCE)', () => {
  it('sem PACK_SOURCE ou com "file", usa data.ts', async () => {
    expect((await loadPack({})).knowledge?.items).toEqual(getKnowledgeItems());
    expect((await loadPack({ PACK_SOURCE: ' file ' })).knowledge?.items).toEqual(
      getKnowledgeItems(),
    );
  });

  it('valor desconhecido falha citando só o nome da variável', async () => {
    await expect(loadPack({ PACK_SOURCE: 'nuvem' })).rejects.toThrow(/PACK_SOURCE/);
  });

  it('"db" sem DATABASE_URL falha pedindo a variável, sem abrir conexão', async () => {
    await expect(loadPack({ PACK_SOURCE: 'db' })).rejects.toThrow(/DATABASE_URL/);
  });
});
