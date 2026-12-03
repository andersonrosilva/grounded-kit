/**
 * [Experimento LangChain · comparação real, opt-in] `pnpm compare [-- "pedido" ...]` (a partir de experiments/langchain).
 * Roda os mesmos pedidos pelos DOIS caminhos, com o MESMO pack, o mesmo modelo do OpenRouter e a mesma recuperação
 * (embeddings do Gemini + índice pgvector que já existem):
 *   A. pipeline à mão do kit + `createLangChainProvider` (LangChain como Provider);
 *   B. pipeline em LCEL (`createLcelPipeline`).
 * Precisa de OPENROUTER_API_KEY e OPENROUTER_MODEL, além do ambiente do quickstart (Gemini + Postgres no ar).
 * Mostra só status, tentativas, tokens e tempo: nunca a chave nem o conteúdo do prompt (CR-04).
 */
import { fileURLToPath } from 'node:url';
import { ChatOpenRouter } from '@langchain/openrouter';
import { createPipeline } from '../../../src/core';
import type { RunResult } from '../../../src/core/types';
import { loadPack } from '../../../examples/nutrition-pack/pack-source';
import type { NutritionOutput } from '../../../examples/nutrition-pack/pack';
import { buildDeps, readConfig } from '../../../examples/nutrition-pack/run';
import { createLcelPipeline } from './lcel-pipeline';
import { createLangChainProvider } from './provider';

const DEFAULT_REQUESTS = [
  'frango e legumes',
  'sobremesa sem açúcar com frutas',
  'arroz com feijão para o almoço',
];

function summarize(result: RunResult<NutritionOutput>): string {
  switch (result.status) {
    case 'ok':
      return `ok · ${result.data.calories} kcal · tokens ${result.usage.inputTokens}/${result.usage.outputTokens}`;
    case 'blocked':
      return `blocked · ${result.guardrailId}`;
    case 'invalid':
      return `invalid · ${result.attempts} tentativa(s) · ${result.errors[0] ?? ''}`;
  }
}

async function timed(run: () => Promise<RunResult<NutritionOutput>>): Promise<string> {
  const startedAt = Date.now();
  try {
    return `${summarize(await run())} · ${Date.now() - startedAt} ms`;
  } catch (error) {
    // Só a mensagem (já sem segredo, via ProviderError): nunca o objeto, que poderia carregar cabeçalhos.
    return `erro · ${error instanceof Error ? error.message : 'desconhecido'}`;
  }
}

async function main(): Promise<void> {
  // Os caminhos do `.env` (PACK_DATA_DIR, PACK_RECIPES_FILE) são relativos à RAIZ do repositório; com
  // `pnpm --dir experiments/langchain` o diretório atual seria o do experimento. Por isso trabalhamos a partir da raiz.
  process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
  const env = process.env;
  const apiKey = env['OPENROUTER_API_KEY']?.trim();
  const modelName = env['OPENROUTER_MODEL']?.trim();
  if (!apiKey || !modelName) {
    throw new Error(
      'Variáveis ausentes: OPENROUTER_API_KEY, OPENROUTER_MODEL (veja README do experimento).',
    );
  }
  const structuredOutput = env['OPENROUTER_STRUCTURED']?.trim().toLowerCase() !== 'false';
  const requests = process.argv.slice(2).filter((arg) => arg !== '--');
  const inputs = (requests.length > 0 ? requests : DEFAULT_REQUESTS).map((request) => ({
    request,
    allergens: [] as string[],
  }));

  const pack = await loadPack(env);
  const deps = buildDeps(readConfig(env));
  const model = new ChatOpenRouter({ model: modelName, apiKey });
  const modelId = `langchain:openrouter:${modelName}`;

  const byHand = createPipeline({
    provider: createLangChainProvider({ id: modelId, model, structuredOutput }),
    embeddings: deps.embeddings,
    store: deps.store,
  });
  const lcel = createLcelPipeline({
    model,
    modelId,
    embeddings: deps.embeddings,
    store: deps.store,
    structuredOutput,
  });

  try {
    await deps.store.ensureSchema();
    for (const input of inputs) {
      console.log(`\npedido: "${input.request}"`);
      console.log(`  A · kit + LangChain provider : ${await timed(() => byHand.run(pack, input))}`);
      console.log(`  B · pipeline LCEL            : ${await timed(() => lcel.run(pack, input))}`);
    }
  } finally {
    await deps.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    `Falha na comparação: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
  );
  process.exitCode = 1;
});
