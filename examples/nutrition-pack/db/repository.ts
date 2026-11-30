/**
 * [Epic 003 · Repositório] Lê do Postgres (fonte da verdade) tudo o que o pack precisa e devolve `PackData`.
 * Só SELECT: não altera nada no banco. A montagem é feita pelos mapeadores puros (`mappers.ts`).
 */
import type { PackData } from '../data';
import type { Db } from './client';
import { buildPackData } from './mappers';
import { foodAllergens, foods, recipeIngredients, recipes } from './schema';

/**
 * Carrega alimentos, vínculos de alérgenos, receitas e ingredientes e monta os itens de conhecimento e a tabela.
 * Banco sem receitas devolve `items: []` (o pipeline roda sem exemplos, regra 10); o chamador decide se isso é um erro.
 */
export async function loadPackDataFromDb(db: Db): Promise<PackData> {
  const [foodRows, allergenRows, recipeRows, ingredientRows] = await Promise.all([
    db.select({ key: foods.key, name: foods.name, kcalPer100g: foods.kcalPer100g }).from(foods),
    db.select().from(foodAllergens),
    db.select().from(recipes),
    db.select().from(recipeIngredients),
  ]);

  return buildPackData({
    foods: foodRows,
    foodAllergens: allergenRows,
    recipes: recipeRows,
    ingredients: ingredientRows,
  });
}
