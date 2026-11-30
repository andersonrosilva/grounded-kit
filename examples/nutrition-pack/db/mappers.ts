/**
 * [Epic 003 · Mapeadores] Funções PURAS que transformam linhas do banco em `PackData` (itens de conhecimento + tabela
 * nutricional). Sem Drizzle e sem rede: testáveis só com dados. O SELECT fica em `repository.ts`.
 *
 * Regras (epic-003): calorias são DERIVADAS (soma gramas × kcal/100 g, `Math.round` em JS, não `round` do Postgres, que
 * arredondaria 334,5 para 334) e o texto da receita segue o mesmo formato de `data.ts`, para os dois caminhos
 * (arquivo e banco) darem itens equivalentes.
 */
import type { KnowledgeItem } from '../../../src/retrieval';
import type { NutritionFact, PackData } from '../data';

export interface FoodRow {
  key: string;
  name: string;
  kcalPer100g: number;
}

export interface FoodAllergenRow {
  foodKey: string;
  allergenCode: string;
}

export interface RecipeRow {
  id: string;
  title: string;
  instructions: string;
  servings: number;
}

export interface IngredientRow {
  recipeId: string;
  position: number;
  foodKey: string;
  grams: number;
}

/** Tabela alimento -> fatos. Só inclui `allergens` quando há algum (ordenados, para o resultado ser determinístico). */
export function buildNutritionTable(
  foods: readonly FoodRow[],
  links: readonly FoodAllergenRow[],
): Record<string, NutritionFact> {
  const table: Record<string, NutritionFact> = {};
  for (const food of foods) {
    const allergens = links
      .filter((link) => link.foodKey === food.key)
      .map((link) => link.allergenCode)
      .sort();
    table[food.key] = {
      kcalPer100g: food.kcalPer100g,
      ...(allergens.length > 0 ? { allergens } : {}),
    };
  }
  return table;
}

/** Ingredientes da receita em ordem de uso (`position`). */
const inOrder = (ingredients: readonly IngredientRow[], recipeId: string): IngredientRow[] =>
  ingredients.filter((row) => row.recipeId === recipeId).sort((a, b) => a.position - b.position);

function factOf(table: Readonly<Record<string, NutritionFact>>, foodKey: string): NutritionFact {
  const fact = table[foodKey];
  if (!fact) throw new Error(`Alimento "${foodKey}" não existe na tabela nutricional`);
  return fact;
}

/** Soma gramas × kcal/100 g dos ingredientes, arredondada. Alimento fora da tabela é erro (a FK deveria impedir). */
export function calculateCalories(
  ingredients: readonly Pick<IngredientRow, 'foodKey' | 'grams'>[],
  table: Readonly<Record<string, NutritionFact>>,
): number {
  let total = 0;
  for (const { foodKey, grams } of ingredients) {
    total += (grams * factOf(table, foodKey).kcalPer100g) / 100;
  }
  return Math.round(total);
}

/**
 * Receita -> item de conhecimento. O texto é embedado E mostrado ao modelo como exemplo, no formato de `data.ts`:
 * "Título (N porção). Ingredientes: nome 150 g; ... Preparo: ... Calorias: X kcal."
 */
export function recipeToKnowledgeItem(
  recipe: RecipeRow,
  ingredients: readonly IngredientRow[],
  foods: readonly FoodRow[],
  table: Readonly<Record<string, NutritionFact>>,
): KnowledgeItem {
  const rows = inOrder(ingredients, recipe.id);
  const names = new Map(foods.map((food) => [food.key, food.name.toLowerCase()]));
  const calories = calculateCalories(rows, table);
  const portions = recipe.servings === 1 ? 'porção' : 'porções';
  const list = rows
    .map((row) => `${names.get(row.foodKey) ?? row.foodKey} ${row.grams} g`)
    .join('; ');

  return {
    id: recipe.id,
    text:
      `${recipe.title} (${recipe.servings} ${portions}). Ingredientes: ${list}. ` +
      `Preparo: ${recipe.instructions} Calorias: ${calories} kcal.`,
    metadata: { title: recipe.title, calories },
  };
}

/** Monta os dados do pack a partir das linhas lidas. Receitas ordenadas por `id`, para resultado determinístico. */
export function buildPackData(rows: {
  foods: readonly FoodRow[];
  foodAllergens: readonly FoodAllergenRow[];
  recipes: readonly RecipeRow[];
  ingredients: readonly IngredientRow[];
}): PackData {
  const table = buildNutritionTable(rows.foods, rows.foodAllergens);
  const items = [...rows.recipes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((recipe) => recipeToKnowledgeItem(recipe, rows.ingredients, rows.foods, table));
  return { items, table };
}
