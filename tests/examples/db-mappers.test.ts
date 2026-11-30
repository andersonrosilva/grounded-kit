// [Epic 003 · Mapeadores e consistência] Testes sem banco: os mapeadores puros, e a prova de que o seed estruturado
// (`seed-data.ts`) produz itens EQUIVALENTES aos de `data.ts` (mesmos ids, textos, calorias e tabela).
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems, getNutritionTable } from '../../examples/nutrition-pack/data';
import {
  buildNutritionTable,
  buildPackData,
  calculateCalories,
  recipeToKnowledgeItem,
  type FoodRow,
  type IngredientRow,
  type RecipeRow,
} from '../../examples/nutrition-pack/db/mappers';
import { SEED_FOODS, SEED_RECIPES } from '../../examples/nutrition-pack/db/seed-data';

/** Linhas como o banco as devolveria, derivadas do seed estruturado. */
function seedRows() {
  const foods: FoodRow[] = SEED_FOODS.map(({ key, name, kcalPer100g }) => ({
    key,
    name,
    kcalPer100g,
  }));
  const foodAllergens = SEED_FOODS.flatMap((food) =>
    (food.allergens ?? []).map((allergenCode) => ({ foodKey: food.key, allergenCode })),
  );
  const recipes: RecipeRow[] = SEED_RECIPES.map(({ id, title, instructions, servings }) => ({
    id,
    title,
    instructions,
    servings,
  }));
  const ingredients: IngredientRow[] = SEED_RECIPES.flatMap((recipe) =>
    recipe.ingredients.map((item, position) => ({
      recipeId: recipe.id,
      position,
      foodKey: item.food,
      grams: item.grams,
    })),
  );
  return { foods, foodAllergens, recipes, ingredients };
}

describe('seed estruturado x data.ts', () => {
  const data = buildPackData(seedRows());
  const byId = <T extends { id: string }>(items: T[]) =>
    [...items].sort((a, b) => a.id.localeCompare(b.id));

  it('tem os mesmos ids de receita', () => {
    expect(data.items.map((item) => item.id)).toEqual(
      byId(getKnowledgeItems()).map((item) => item.id),
    );
  });

  it('gera o mesmo título, as mesmas calorias e os mesmos ingredientes de cada receita', () => {
    // O trecho do preparo pode diferir só na caixa da 1ª letra (o seed guarda frases; data.ts, texto corrido).
    const ingredientsOf = (text: string) => text.split('Ingredientes: ')[1]?.split('. Preparo:')[0];
    const expected = byId(getKnowledgeItems());

    expect(data.items).toHaveLength(expected.length);
    data.items.forEach((item, index) => {
      expect(item.metadata).toEqual(expected[index]?.metadata);
      expect(ingredientsOf(item.text)).toBe(ingredientsOf(expected[index]?.text ?? ''));
      expect(item.text.startsWith(String(item.metadata?.title))).toBe(true);
    });
  });

  it('gera a mesma tabela nutricional (kcal e alérgenos)', () => {
    expect(data.table).toEqual(getNutritionTable());
  });
});

describe('buildNutritionTable', () => {
  const foods: FoodRow[] = [
    { key: 'ovo de galinha', name: 'Ovo de galinha', kcalPer100g: 145 },
    { key: 'tomate', name: 'Tomate', kcalPer100g: 20 },
  ];

  it('só inclui alérgenos quando há algum, em ordem alfabética', () => {
    const table = buildNutritionTable(foods, [
      { foodKey: 'ovo de galinha', allergenCode: 'ovo' },
      { foodKey: 'ovo de galinha', allergenCode: 'leite' },
    ]);

    expect(table['ovo de galinha']).toEqual({ kcalPer100g: 145, allergens: ['leite', 'ovo'] });
    expect(table['tomate']).toEqual({ kcalPer100g: 20 });
    expect(table['tomate']).not.toHaveProperty('allergens');
  });
});

describe('calculateCalories', () => {
  const table = { a: { kcalPer100g: 130 }, b: { kcalPer100g: 880 }, c: { kcalPer100g: 100 } };

  it('soma gramas x kcal/100 g e arredonda com Math.round (334,5 vira 335)', () => {
    const rows = [
      { foodKey: 'a', grams: 150 },
      { foodKey: 'b', grams: 5 },
    ];
    // 150 x 1,3 = 195; 5 x 8,8 = 44 -> 239
    expect(calculateCalories(rows, table)).toBe(239);
    expect(calculateCalories([{ foodKey: 'c', grams: 334.5 }], table)).toBe(335);
  });

  it('alimento fora da tabela é erro, citando só a chave', () => {
    expect(() => calculateCalories([{ foodKey: 'fantasma', grams: 10 }], table)).toThrow(
      /fantasma/,
    );
  });
});

describe('recipeToKnowledgeItem', () => {
  const foods: FoodRow[] = [{ key: 'tomate', name: 'Tomate', kcalPer100g: 20 }];
  const table = { tomate: { kcalPer100g: 20 } };

  it('ordena os ingredientes por posição e usa "porções" no plural', () => {
    const recipe: RecipeRow = { id: 'r1', title: 'Molho', instructions: 'Cozinhe.', servings: 2 };
    const item = recipeToKnowledgeItem(
      recipe,
      [
        { recipeId: 'r1', position: 1, foodKey: 'tomate', grams: 50 },
        { recipeId: 'r1', position: 0, foodKey: 'tomate', grams: 100 },
        { recipeId: 'outra', position: 0, foodKey: 'tomate', grams: 999 },
      ],
      foods,
      table,
    );

    expect(item.text).toBe(
      'Molho (2 porções). Ingredientes: tomate 100 g; tomate 50 g. Preparo: Cozinhe. Calorias: 30 kcal.',
    );
    expect(item.metadata).toEqual({ title: 'Molho', calories: 30 });
  });
});

describe('buildPackData', () => {
  it('sem receitas devolve itens vazios, mas mantém a tabela', () => {
    const data = buildPackData({
      foods: [{ key: 'tomate', name: 'Tomate', kcalPer100g: 20 }],
      foodAllergens: [],
      recipes: [],
      ingredients: [],
    });
    expect(data.items).toEqual([]);
    expect(data.table).toEqual({ tomate: { kcalPer100g: 20 } });
  });
});
