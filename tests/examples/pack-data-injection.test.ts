// [Epic 003 · Injeção de dados] `createNutritionPack(data?)`: sem argumento mantém o comportamento de `data.ts`; com
// argumento usa os itens e a tabela recebidos, nos guardrails e no validator também. E `loadPack` (PACK_SOURCE).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems } from '../../examples/nutrition-pack/data';
import { TACO_FOOD_COLUMNS } from '../../examples/nutrition-pack/load-dataset';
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

  it('ingrediente fora da tabela: o erro sugere nomes válidos e o prompt os lista', async () => {
    const table = {
      'peito de frango grelhado': { kcalPer100g: 160 },
      'frango asa com pele crua': { kcalPer100g: 200 },
      tomate: { kcalPer100g: 20 },
    };
    const pack = createNutritionPack({ items: CUSTOM_ITEMS, table });

    const result = await pack.validators?.[0]?.validate({
      title: 't',
      ingredients: [{ name: 'Peito de frango', grams: 100 }],
      calories: 160,
      steps: ['s'],
    });
    expect(result).toMatchObject({ ok: false });
    const error = result && !result.ok ? result.error : '';
    expect(error).toContain('peito de frango grelhado');
    expect(error).not.toContain('tomate');

    const prompt = pack.prompts.user({ request: 'prato com frango', allergens: [] }, []);
    expect(prompt).toContain('peito de frango grelhado');
    expect(prompt).not.toContain('tomate');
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

  it('com PACK_DATA_DIR, a TACO amplia as calorias e os alérgenos da base prevalecem', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pack-taco-'));
    try {
      writeFileSync(
        join(dir, TACO_FOOD_COLUMNS.file),
        'Nome, Energia (kcal),\nMamão papaia cru, 40,\nLeite integral, 999,\nAbacate cru, NA,\n',
        'utf8',
      );
      const pack = await loadPack({ PACK_DATA_DIR: dir });
      const validator = pack.validators?.[0];
      const output = (name: string, grams: number, calories: number) => ({
        title: 't',
        ingredients: [{ name, grams }],
        calories,
        steps: ['s'],
      });

      // Alimento só da TACO passa (200 g x 40 kcal/100 g = 80).
      expect(await validator?.validate(output('Mamão papaia cru', 200, 80))).toEqual({ ok: true });
      // Chave em comum: a base (60 kcal) prevalece sobre a TACO (999) e mantém o alérgeno.
      expect(await validator?.validate(output('leite integral', 100, 60))).toEqual({ ok: true });
      const post = pack.guardrails?.find((guardrail) => guardrail.stage === 'post');
      const verdict = await post?.check({
        input: { request: 'x', allergens: ['leite'] },
        output: output('leite integral', 100, 60),
      });
      expect(verdict).toMatchObject({ action: 'block' });
      // Linha descartada (NA) continua fora da tabela.
      expect(await validator?.validate(output('abacate cru', 100, 100))).toMatchObject({
        ok: false,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('PACK_DATA_DIR inexistente falha citando o caminho resolvido', async () => {
    await expect(loadPack({ PACK_DATA_DIR: './pasta-inexistente-xyz' })).rejects.toThrow(
      /pasta-inexistente-xyz/,
    );
  });

  it('"db" sem DATABASE_URL falha pedindo a variável, sem abrir conexão', async () => {
    await expect(loadPack({ PACK_SOURCE: 'db' })).rejects.toThrow(/DATABASE_URL/);
  });
});
