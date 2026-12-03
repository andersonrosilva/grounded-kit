/**
 * [Base de receitas em arquivo] Lê receitas de um arquivo JSONL (uma receita por linha) e as devolve como
 * `KnowledgeItem[]`, no MESMO formato de texto das receitas de `data.ts` (esse texto é embedado E mostrado ao modelo).
 * Gerado por `pnpm recipes:generate` (`recipe-generator.ts`); a variável `PACK_RECIPES_FILE` aponta para o arquivo.
 * Linhas em branco são ignoradas; uma linha inválida falha com o número dela (nunca com o conteúdo do arquivo).
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { KnowledgeItem } from '../../src/retrieval';

export const PACK_RECIPES_FILE_ENV = 'PACK_RECIPES_FILE';

const RecipeLine = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  servings: z.number().int().positive(),
  ingredients: z
    .array(
      z.object({
        name: z.string().min(1),
        // Chave do alimento na tabela nutricional; o gerador a grava, e o seed no banco a exige (FK em `foods`).
        key: z.string().min(1).optional(),
        grams: z.number().positive(),
      }),
    )
    .min(1),
  steps: z.array(z.string().min(1)).min(1),
  calories: z.number().nonnegative(),
});
export type RecipeLine = z.infer<typeof RecipeLine>;

/** Mesmo formato das receitas de `data.ts`: título, ingredientes com gramas, preparo e calorias. */
export function recipeToKnowledgeItem(recipe: RecipeLine): KnowledgeItem {
  const ingredients = recipe.ingredients.map((i) => `${i.name} ${i.grams} g`).join('; ');
  const unit = recipe.servings === 1 ? 'porção' : 'porções';
  return {
    id: recipe.id,
    text:
      `${recipe.title} (${recipe.servings} ${unit}). Ingredientes: ${ingredients}. ` +
      `Preparo: ${recipe.steps.join(' ')} Calorias: ${recipe.calories} kcal.`,
    metadata: { title: recipe.title, calories: recipe.calories, source: 'receitas-geradas' },
  };
}

/** Lê e valida o arquivo: linhas em branco são ignoradas; erro cita só o número da linha. */
export async function readRecipeLines(path: string): Promise<RecipeLine[]> {
  const raw = await readFile(path, 'utf8');
  const recipes: RecipeLine[] = [];
  const ids = new Set<string>();
  raw.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Receitas: linha ${index + 1} não é JSON válido.`);
    }
    const result = RecipeLine.safeParse(parsed);
    if (!result.success) {
      throw new Error(`Receitas: linha ${index + 1} fora do formato esperado.`);
    }
    if (ids.has(result.data.id)) {
      throw new Error(`Receitas: id duplicado na linha ${index + 1}.`);
    }
    ids.add(result.data.id);
    recipes.push(result.data);
  });
  return recipes;
}

export async function loadRecipesFromFile(path: string): Promise<KnowledgeItem[]> {
  return (await readRecipeLines(path)).map(recipeToKnowledgeItem);
}
