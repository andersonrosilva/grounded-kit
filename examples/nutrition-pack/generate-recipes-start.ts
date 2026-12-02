/**
 * [Base de receitas · CLI] `pnpm recipes:generate [-- --count 300 --seed 42]`: gera o JSONL de receitas sintéticas.
 * Precisa de `PACK_DATA_DIR` (a TACO, para as calorias). Saída: `RECIPES_OUT` ou `data/receitas/receitas.jsonl`
 * (a pasta `data/` é local e fica fora do Git). Depois: aponte `PACK_RECIPES_FILE` para o arquivo e rode
 * `pnpm db:reindex` para indexar.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { generateRecipes } from './recipe-generator';
import { loadPackData } from './pack-source';

const flag = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(name);
  const value = at > -1 ? Number(process.argv[at + 1]) : fallback;
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

async function main(): Promise<void> {
  const out = process.env['RECIPES_OUT']?.trim() || 'data/receitas/receitas.jsonl';
  // Tabela da fonte `file` + TACO, sem ler o arquivo de receitas (que este comando está gerando) nem o banco.
  const { table } = await loadPackData({
    ...process.env,
    PACK_SOURCE: 'file',
    PACK_RECIPES_FILE: '',
  });
  const recipes = generateRecipes(table, { count: flag('--count', 300), seed: flag('--seed', 42) });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${recipes.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  console.log(`${recipes.length} receitas gravadas em ${out}`);
}

main().catch((error: unknown) => {
  console.error(
    `Falha ao gerar receitas: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
  );
  process.exitCode = 1;
});
