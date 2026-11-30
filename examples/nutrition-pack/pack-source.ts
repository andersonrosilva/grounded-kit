/**
 * [Epic 003 · Fonte dos dados do pack] Escolhe de onde o pack lê receitas e tabela nutricional.
 *  - `PACK_SOURCE` ausente ou `file`: usa `data.ts` (sem banco).
 *  - `PACK_SOURCE=db`: lê do Postgres (`DATABASE_URL`) com `loadPackDataFromDb`; o índice vetorial passa a refletir o banco.
 * Usado por `run.ts` (quickstart) e `reindex.ts`. Nunca loga nem inclui a connection string em mensagens (regra 18).
 */
import type { DomainPack } from '../../src/core';
import { createDb } from './db/client';
import { loadPackDataFromDb } from './db/repository';
import { createNutritionPack, type NutritionInput, type NutritionOutput } from './pack';

export const PACK_SOURCE_ENV = 'PACK_SOURCE';

export async function loadPack(
  env: Record<string, string | undefined>,
): Promise<DomainPack<NutritionInput, NutritionOutput>> {
  const source = env[PACK_SOURCE_ENV]?.trim() || 'file';
  if (source === 'file') return createNutritionPack();
  if (source !== 'db') {
    throw new Error(`${PACK_SOURCE_ENV} inválida: use "file" ou "db".`);
  }

  const connection = createDb(env);
  try {
    return createNutritionPack(await loadPackDataFromDb(connection.db));
  } finally {
    await connection.close();
  }
}
