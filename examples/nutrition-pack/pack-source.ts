/**
 * [Epic 003 · Fonte dos dados do pack] Escolhe de onde o pack lê receitas e tabela nutricional.
 *  - `PACK_SOURCE` ausente ou `file`: usa `data.ts` (sem banco).
 *  - `PACK_SOURCE=db`: lê do Postgres (`DATABASE_URL`) com `loadPackDataFromDb`; o índice vetorial passa a refletir o banco.
 * Usado por `run.ts` (quickstart) e `reindex.ts`. Nunca loga nem inclui a connection string em mensagens (regra 18).
 */
import type { DomainPack } from '../../src/core';
import { getKnowledgeItems, getNutritionTable, type PackData } from './data';
import { createDb } from './db/client';
import { loadPackDataFromDb } from './db/repository';
import {
  loadNutritionTableFromDataset,
  resolveDatasetDir,
  TACO_FOOD_COLUMNS,
} from './load-dataset';
import { loadRecipesFromFile, PACK_RECIPES_FILE_ENV } from './recipes-file';
import {
  createNutritionPack,
  resolveCalorieTolerance,
  type NutritionInput,
  type NutritionOutput,
} from './pack';

export const PACK_SOURCE_ENV = 'PACK_SOURCE';

/**
 * Com `PACK_DATA_DIR` definida, a TACO amplia a tabela nutricional (kcal por 100 g) usada pelo validator de calorias.
 * A TACO não tem alérgenos (CR-02: política e alérgenos são do pack), então a tabela da fonte base (data.ts ou banco)
 * PREVALECE nas chaves em comum e mantém seus alérgenos. Alimento só da TACO entra com kcal e sem alérgenos.
 * Sem a variável, nada muda. Os itens de conhecimento (receitas) não mudam.
 */
async function withTacoTable(
  base: PackData,
  env: Record<string, string | undefined>,
): Promise<PackData> {
  const dir = resolveDatasetDir(env);
  if (!dir) return base;
  const taco = await loadNutritionTableFromDataset(dir, TACO_FOOD_COLUMNS, { maxItems: Infinity });
  return { items: base.items, table: { ...taco.items, ...base.table } };
}

async function loadBaseData(env: Record<string, string | undefined>): Promise<PackData> {
  const source = env[PACK_SOURCE_ENV]?.trim() || 'file';
  if (source === 'file') return { items: getKnowledgeItems(), table: getNutritionTable() };
  if (source !== 'db') {
    throw new Error(`${PACK_SOURCE_ENV} inválida: use "file" ou "db".`);
  }

  const connection = createDb(env);
  try {
    return await loadPackDataFromDb(connection.db);
  } finally {
    await connection.close();
  }
}

/** Dados já mesclados (base + TACO). Separado de `loadPack` para o playground poder mostrar o dado cru. */
export async function loadPackData(env: Record<string, string | undefined>): Promise<PackData> {
  return withRecipesFile(await withTacoTable(await loadBaseData(env), env), env);
}

/**
 * Com `PACK_RECIPES_FILE`, as receitas do arquivo (JSONL, `pnpm recipes:generate`) são ACRESCENTADAS às da fonte base.
 * São só conhecimento para o RAG: a tabela nutricional e os alérgenos não mudam. Lembre de reindexar (`pnpm db:reindex`).
 */
async function withRecipesFile(
  base: PackData,
  env: Record<string, string | undefined>,
): Promise<PackData> {
  const path = env[PACK_RECIPES_FILE_ENV]?.trim();
  if (!path) return base;
  const extra = await loadRecipesFromFile(path);
  const known = new Set(base.items.map((item) => item.id));
  return {
    items: [...base.items, ...extra.filter((item) => !known.has(item.id))],
    table: base.table,
  };
}

export async function loadPack(
  env: Record<string, string | undefined>,
): Promise<DomainPack<NutritionInput, NutritionOutput>> {
  return createNutritionPack(await loadPackData(env), {
    calorieTolerance: resolveCalorieTolerance(env),
  });
}
