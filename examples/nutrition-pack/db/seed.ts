/**
 * [Epic 003 · Seed] Insere no Postgres os alimentos (valor nutricional), alérgenos e receitas de `seed-data.ts`
 * (`pnpm db:seed`). Rode `pnpm db:migrate` antes: as tabelas precisam existir.
 *
 * Idempotente (regra 10): rodar N vezes dá o mesmo estado. Alimentos e receitas são atualizados por chave/id; os
 * ingredientes de cada receita são substituídos por inteiro. Tudo numa transação: ou entra tudo, ou nada.
 * Com `--taco` (`pnpm db:seed -- --taco`), depois do sintético, adiciona os alimentos da TACO (`seedTaco`).
 * Com `--recipes` (`pnpm db:seed -- --taco --recipes`), grava as receitas do JSONL de `PACK_RECIPES_FILE` (`seedRecipes`).
 * Não imprime a connection string (CR-04).
 */
import { count, inArray, sql } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import {
  loadNutritionTableFromDataset,
  resolveDatasetDir,
  TACO_FOOD_COLUMNS,
} from '../load-dataset';
import { PACK_RECIPES_FILE_ENV, readRecipeLines } from '../recipes-file';
import { createDb, type Db } from './client';
import { allergens, foodAllergens, foods, recipeIngredients, recipes } from './schema';
import { SEED_ALLERGENS, SEED_FOODS, SEED_RECIPES } from './seed-data';

export interface SeedSummary {
  allergens: number;
  foods: number;
  recipes: number;
  recipeIngredients: number;
}

/** Grava os dados sintéticos. Devolve quantas linhas existem em cada tabela depois da carga. */
export async function seedSynthetic(db: Db): Promise<SeedSummary> {
  const foodKeys = new Set(SEED_FOODS.map((f) => f.key));
  for (const recipe of SEED_RECIPES) {
    for (const { food } of recipe.ingredients) {
      if (!foodKeys.has(food)) {
        throw new Error(
          `Receita "${recipe.id}" usa o alimento "${food}", que não existe em SEED_FOODS.`,
        );
      }
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .insert(allergens)
      .values(SEED_ALLERGENS.map((code) => ({ code })))
      .onConflictDoNothing();

    await tx
      .insert(foods)
      .values(
        SEED_FOODS.map((f) => ({
          key: f.key,
          name: f.name,
          kcalPer100g: f.kcalPer100g,
          source: 'synthetic',
        })),
      )
      .onConflictDoUpdate({
        target: foods.key,
        set: {
          name: sql`excluded.name`,
          kcalPer100g: sql`excluded.kcal_per_100g`,
          source: sql`excluded.source`,
        },
      });

    await tx
      .insert(foodAllergens)
      .values(
        SEED_FOODS.flatMap((f) =>
          (f.allergens ?? []).map((allergenCode) => ({ foodKey: f.key, allergenCode })),
        ),
      )
      .onConflictDoNothing();

    await tx
      .insert(recipes)
      .values(
        SEED_RECIPES.map((r) => ({
          id: r.id,
          title: r.title,
          instructions: r.instructions,
          servings: r.servings,
        })),
      )
      .onConflictDoUpdate({
        target: recipes.id,
        set: {
          title: sql`excluded.title`,
          instructions: sql`excluded.instructions`,
          servings: sql`excluded.servings`,
          updatedAt: sql`now()`,
        },
      });

    // Ingredientes: apaga e regrava os das receitas do seed (assim, se você mudar uma receita, nada sobra).
    await tx.delete(recipeIngredients).where(
      inArray(
        recipeIngredients.recipeId,
        SEED_RECIPES.map((r) => r.id),
      ),
    );
    await tx.insert(recipeIngredients).values(
      SEED_RECIPES.flatMap((r) =>
        r.ingredients.map((ing, index) => ({
          recipeId: r.id,
          position: index + 1,
          foodKey: ing.food,
          grams: ing.grams,
        })),
      ),
    );
  });

  const total = async (
    table: typeof allergens | typeof foods | typeof recipes | typeof recipeIngredients,
  ) => (await db.select({ n: count() }).from(table))[0]?.n ?? 0;

  return {
    allergens: await total(allergens),
    foods: await total(foods),
    recipes: await total(recipes),
    recipeIngredients: await total(recipeIngredients),
  };
}

export interface TacoSummary {
  /** Linhas lidas do CSV. */
  rowsRead: number;
  /** Descartadas por energia inutilizável (`NA`, vazia, `*`). */
  skipped: number;
  /** Alimentos novos gravados (chave que ainda não existia). */
  inserted: number;
  /** Alimentos da TACO cuja chave já existia e foi mantida (a sintética prevalece). */
  kept: number;
}

/**
 * Adiciona os alimentos da TACO (`source = 'taco'`) SEM alterar nenhuma chave já existente: em conflito vale a linha
 * que já está no banco (a sintética). Sem alérgenos (a TACO não os traz) e sem tocar em receitas. Idempotente.
 * Exige `PACK_DATA_DIR`; o dataset é dado de terceiros e só é lido localmente (CR-04, `docs/DATA_SOURCES.md`).
 */
export async function seedTaco(
  db: Db,
  env: Record<string, string | undefined>,
): Promise<TacoSummary> {
  const dir = resolveDatasetDir(env);
  if (!dir) throw new Error('--taco exige PACK_DATA_DIR apontando para a pasta da TACO.');
  const taco = await loadNutritionTableFromDataset(dir, TACO_FOOD_COLUMNS, { maxItems: Infinity });

  const rows = Object.entries(taco.items).map(([key, fact]) => ({
    key,
    name: key, // o loader entrega só a chave normalizada; o nome original não é guardado
    kcalPer100g: fact.kcalPer100g,
    source: 'taco',
  }));
  const inserted =
    rows.length === 0
      ? []
      : await db.insert(foods).values(rows).onConflictDoNothing().returning({ key: foods.key });

  return {
    rowsRead: taco.rowsRead,
    skipped: taco.skipped,
    inserted: inserted.length,
    kept: rows.length - inserted.length,
  };
}

export interface RecipesSummary {
  /** Receitas gravadas (inseridas ou atualizadas) a partir do arquivo. */
  written: number;
  /** Ingredientes gravados dessas receitas. */
  ingredients: number;
}

/**
 * Grava no banco as receitas do JSONL (`pnpm recipes:generate`), em `recipes` e `recipe_ingredients`, para o banco ser a
 * fonte única (`PACK_SOURCE=db` sem precisar do arquivo). Cada ingrediente precisa trazer `key` e existir em `foods`
 * (rode `--taco` antes); senão falha ANTES de gravar, citando só a receita e a chave. Idempotente: atualiza por id e
 * regrava os ingredientes das receitas do arquivo. Em lotes, numa transação. Depois, rode `pnpm db:reindex`.
 */
export async function seedRecipes(db: Db, path: string): Promise<RecipesSummary> {
  const lines = await readRecipeLines(path);
  if (lines.length === 0) return { written: 0, ingredients: 0 };

  const known = new Set((await db.select({ key: foods.key }).from(foods)).map((f) => f.key));
  for (const recipe of lines) {
    for (const { key } of recipe.ingredients) {
      if (!key) {
        throw new Error(
          `Receita "${recipe.id}": ingrediente sem "key"; gere o arquivo de novo com pnpm recipes:generate.`,
        );
      }
      if (!known.has(key)) {
        throw new Error(
          `Receita "${recipe.id}" usa o alimento "${key}", que não existe em foods (rode o seed com --taco antes).`,
        );
      }
    }
  }

  const ingredientRows = lines.flatMap((r) =>
    r.ingredients.map((ing, index) => ({
      recipeId: r.id,
      position: index + 1,
      foodKey: ing.key ?? '',
      grams: ing.grams,
    })),
  );
  const batch = <T>(rows: T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(rows.length / size) }, (_, i) =>
      rows.slice(i * size, (i + 1) * size),
    );

  await db.transaction(async (tx) => {
    for (const part of batch(lines, 100)) {
      await tx
        .insert(recipes)
        .values(
          part.map((r) => ({
            id: r.id,
            title: r.title,
            instructions: r.steps.join(' '),
            servings: r.servings,
          })),
        )
        .onConflictDoUpdate({
          target: recipes.id,
          set: {
            title: sql`excluded.title`,
            instructions: sql`excluded.instructions`,
            servings: sql`excluded.servings`,
            updatedAt: sql`now()`,
          },
        });
    }
    for (const part of batch(
      lines.map((r) => r.id),
      500,
    )) {
      await tx.delete(recipeIngredients).where(inArray(recipeIngredients.recipeId, part));
    }
    for (const part of batch(ingredientRows, 500)) {
      await tx.insert(recipeIngredients).values(part);
    }
  });

  return { written: lines.length, ingredients: ingredientRows.length };
}

async function main(argv: readonly string[]): Promise<void> {
  const { db, close } = createDb(process.env);
  try {
    const summary = await seedSynthetic(db);
    console.log(
      `Seed concluído — alérgenos: ${summary.allergens}, alimentos: ${summary.foods}, receitas: ${summary.recipes}, ingredientes: ${summary.recipeIngredients}.`,
    );
    if (argv.includes('--taco')) {
      const taco = await seedTaco(db, process.env);
      console.log(
        `TACO — linhas lidas: ${taco.rowsRead}, descartadas: ${taco.skipped}, novos alimentos: ${taco.inserted}, já existentes (mantidos): ${taco.kept}.`,
      );
    }
    if (argv.includes('--recipes')) {
      const path = process.env[PACK_RECIPES_FILE_ENV]?.trim();
      if (!path)
        throw new Error(`--recipes exige ${PACK_RECIPES_FILE_ENV} apontando para o JSONL.`);
      const result = await seedRecipes(db, path);
      console.log(
        `Receitas do arquivo — gravadas: ${result.written}, ingredientes: ${result.ingredients}. Rode pnpm db:reindex.`,
      );
    }
  } finally {
    await close();
  }
}

// Só executa quando chamado como script (`pnpm db:seed`); importar `seedSynthetic` em outro arquivo não dispara a carga.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const code = (cause as { code?: string } | null)?.code;
    const detail =
      cause instanceof Error ? cause.message || code || cause.name : 'erro desconhecido';
    console.error(`Falha no seed: ${detail}`);
    process.exitCode = 1;
  });
}
