// [Base de receitas maior] Gerador determinístico de receitas sintéticas, leitor do arquivo JSONL e a ligação com o pack
// (`PACK_RECIPES_FILE`). Sem rede, sem banco e sem a TACO: a tabela é fabricada (um Proxy com kcal derivado da chave).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems, type NutritionFact } from '../../examples/nutrition-pack/data';
import { loadPack, loadPackData } from '../../examples/nutrition-pack/pack-source';
import { caloriesOf, generateRecipes } from '../../examples/nutrition-pack/recipe-generator';
import type { Db } from '../../examples/nutrition-pack/db/client';
import { seedRecipes } from '../../examples/nutrition-pack/db/seed';
import { loadRecipesFromFile } from '../../examples/nutrition-pack/recipes-file';

/** Tabela que "conhece" qualquer chave, com kcal estável por chave (30..329). */
const ANY_FOOD = new Proxy({} as Record<string, NutritionFact>, {
  get: (_target, key) => ({
    kcalPer100g: 30 + ([...String(key)].reduce((n, c) => n + c.charCodeAt(0), 0) % 300),
  }),
});

function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'receitas-'));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const line = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    title: `Receita ${id}`,
    servings: 1,
    ingredients: [{ name: 'tomate', grams: 100 }],
    steps: ['Corte.', 'Sirva.'],
    calories: 20,
    ...extra,
  });

describe('generateRecipes', () => {
  it('gera a quantidade pedida, com ids e títulos únicos', () => {
    const recipes = generateRecipes(ANY_FOOD, { count: 300 });
    expect(recipes).toHaveLength(300);
    expect(new Set(recipes.map((r) => r.id)).size).toBe(300);
    expect(new Set(recipes.map((r) => r.title)).size).toBe(300);
  });

  it('é determinístico: mesma semente, mesmo conjunto; semente diferente, conjunto diferente', () => {
    const a = generateRecipes(ANY_FOOD, { count: 50, seed: 7 });
    expect(generateRecipes(ANY_FOOD, { count: 50, seed: 7 })).toEqual(a);
    expect(generateRecipes(ANY_FOOD, { count: 50, seed: 8 })).not.toEqual(a);
  });

  it('as calorias são a soma gramas × kcal/100 g pela tabela (a conta do validator)', () => {
    for (const recipe of generateRecipes(ANY_FOOD, { count: 60 })) {
      expect(recipe.calories).toBe(caloriesOf(recipe.ingredients, ANY_FOOD));
      expect(recipe.calories).toBeGreaterThan(0);
    }
  });

  it('não repete o mesmo alimento na receita e usa gramas positivas', () => {
    for (const recipe of generateRecipes(ANY_FOOD, { count: 100 })) {
      const keys = recipe.ingredients.map((i) => i.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(recipe.ingredients.every((i) => i.grams > 0)).toBe(true);
      expect(recipe.steps.length).toBeGreaterThan(0);
    }
  });

  it('falha listando os alimentos que faltam na tabela (ex.: sem a TACO)', () => {
    expect(() => generateRecipes({}, { count: 5 })).toThrow(/fora da tabela nutricional/);
  });
});

describe('loadRecipesFromFile', () => {
  it('lê o JSONL e monta o texto no formato das receitas de data.ts', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      writeFileSync(path, `${line('a')}\n\n${line('b', { servings: 2 })}\n`);
      const items = await loadRecipesFromFile(path);
      expect(items.map((i) => i.id)).toEqual(['a', 'b']);
      expect(items[0]?.text).toBe(
        'Receita a (1 porção). Ingredientes: tomate 100 g. Preparo: Corte. Sirva. Calorias: 20 kcal.',
      );
      expect(items[1]?.text).toContain('(2 porções)');
      expect(items[0]?.metadata).toMatchObject({ title: 'Receita a', calories: 20 });
    });
  });

  it('linha inválida falha com o número da linha, sem expor o conteúdo', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      writeFileSync(path, `${line('a')}\nisto nao e json segredo-123\n`);
      const error = await loadRecipesFromFile(path).catch((e: Error) => e);
      expect((error as Error).message).toBe('Receitas: linha 2 não é JSON válido.');
    });
  });

  it('formato fora do esperado e id duplicado falham citando a linha', async () => {
    await withTempDir(async (dir) => {
      const bad = join(dir, 'bad.jsonl');
      writeFileSync(bad, `${line('a', { ingredients: [] })}\n`);
      await expect(loadRecipesFromFile(bad)).rejects.toThrow('linha 1 fora do formato');

      const dup = join(dir, 'dup.jsonl');
      writeFileSync(dup, `${line('a')}\n${line('a')}\n`);
      await expect(loadRecipesFromFile(dup)).rejects.toThrow('id duplicado na linha 2');
    });
  });
});

describe('PACK_RECIPES_FILE no pack', () => {
  it('acrescenta as receitas do arquivo às da base e não repete ids', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      const baseId = getKnowledgeItems()[0]?.id ?? '';
      writeFileSync(path, `${line('nova-1')}\n${line(baseId)}\n`);
      const data = await loadPackData({ PACK_RECIPES_FILE: path });
      const ids = data.items.map((i) => i.id);
      expect(ids).toHaveLength(getKnowledgeItems().length + 1);
      expect(ids).toContain('nova-1');
      expect(new Set(ids).size).toBe(ids.length);
      const pack = await loadPack({ PACK_RECIPES_FILE: path });
      expect(pack.knowledge?.items).toHaveLength(ids.length);
    });
  });

  it('sem a variável, nada muda', async () => {
    const data = await loadPackData({});
    expect(data.items).toEqual(getKnowledgeItems());
  });

  it('arquivo inexistente falha sem inventar receitas', async () => {
    await expect(loadPack({ PACK_RECIPES_FILE: './nao-existe.jsonl' })).rejects.toThrow();
  });
});

describe('seedRecipes (validação antes de gravar)', () => {
  // Só o SELECT de `foods` é usado antes da validação; qualquer gravação aqui quebraria o teste.
  const dbWith = (keys: string[]) =>
    ({ select: () => ({ from: async () => keys.map((key) => ({ key })) }) }) as unknown as Db;
  const withKey = (id: string, key?: string) =>
    line(id, { ingredients: [{ name: 'tomate', ...(key ? { key } : {}), grams: 100 }] });

  it('alimento que não existe em foods falha citando receita e chave, sem gravar', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      writeFileSync(path, [withKey('a', 'tomate'), withKey('b', 'inexistente')].join('\n'));
      await expect(seedRecipes(dbWith(['tomate']), path)).rejects.toThrow(
        'Receita "b" usa o alimento "inexistente"',
      );
    });
  });

  it('ingrediente sem key (arquivo antigo) pede para gerar de novo', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      writeFileSync(path, withKey('a'));
      await expect(seedRecipes(dbWith(['tomate']), path)).rejects.toThrow('sem "key"');
    });
  });

  it('arquivo vazio não grava nada', async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, 'r.jsonl');
      writeFileSync(path, '');
      expect(await seedRecipes(dbWith([]), path)).toEqual({ written: 0, ingredients: 0 });
    });
  });
});
