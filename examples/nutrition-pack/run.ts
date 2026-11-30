/**
 * [Passo 6 · Quickstart] Roda o pack de exemplo ponta a ponta: indexar -> consultar -> gerar -> validar -> moderar.
 * Tudo no Gemini (geração e embeddings) e o índice no Postgres/pgvector. Nada de chave no código (CR-04).
 *
 * Etapas (construídas uma a uma):
 *  1. `readConfig`: lê e valida as variáveis de ambiente.            <- feita
 *  2. `buildDeps`: monta provider, embeddings e store (pgvector).      <- feita
 *  3. `ingest`: fase de ingestão (`ensureSchema` + `indexKnowledge`).    <- feita
 *  4. `consult`: fase de consulta (`createPipeline(...).run(pack, input)`) + inputs de exemplo.   <- feita
 *  5. `formatResult` + `main`: trata os três resultados (ok | blocked | invalid) e encerra o pool.   <- feita
 *
 * Não há chamada a `main()` no módulo: execute-o por um script (ex.: com `tsx`).
 */
import { Pool } from 'pg';
import {
  createPipeline,
  type DomainPack,
  type Provider,
  type RunResult,
  type Tracer,
} from '../../src/core';
import { createGeminiEmbeddings, createGeminiProvider } from '../../src/providers/gemini';
import { indexKnowledge, type Embeddings } from '../../src/retrieval';
import { createConsoleTracer } from '../../src/ops';
import { type NutritionInput, type NutritionOutput } from './pack';
import { loadPack } from './pack-source';
import { createPgVectorStore, type PgVectorStore } from '../../src/retrieval/pgvector';

export interface RunConfig {
  geminiApiKey: string;
  geminiModel: string;
  embedModel: string;
  embedDimensions: number;
  /** Connection string do Postgres. NUNCA logar nem incluir em mensagens de erro (regra 18). */
  databaseUrl: string;
}

/**
 * Lê a configuração do `env` recebido (e não de `process.env`, para ser testável).
 * Faltando algo, lança um erro que lista só os NOMES das variáveis, nunca os valores (CR-04).
 * A connection string é `PGVECTOR_URL`; se ela não existir, usa `DATABASE_URL`.
 */
export function readConfig(env: Record<string, string | undefined>): RunConfig {
  const value = (name: string): string | undefined => env[name]?.trim() || undefined;

  const geminiApiKey = value('GEMINI_API_KEY');
  const geminiModel = value('GEMINI_MODEL');
  const embedModel = value('GEMINI_EMBED_MODEL');
  const dimensions = value('GEMINI_EMBED_DIMENSIONS');
  const databaseUrl = value('PGVECTOR_URL') ?? value('DATABASE_URL');

  if (!geminiApiKey || !geminiModel || !embedModel || !dimensions || !databaseUrl) {
    const missing = [
      ...(geminiApiKey ? [] : ['GEMINI_API_KEY']),
      ...(geminiModel ? [] : ['GEMINI_MODEL']),
      ...(embedModel ? [] : ['GEMINI_EMBED_MODEL']),
      ...(dimensions ? [] : ['GEMINI_EMBED_DIMENSIONS']),
      ...(databaseUrl ? [] : ['PGVECTOR_URL (ou DATABASE_URL)']),
    ];
    throw new Error(`Variáveis de ambiente ausentes: ${missing.join(', ')}. Veja .env.example.`);
  }

  const embedDimensions = Number(dimensions);
  if (!Number.isInteger(embedDimensions) || embedDimensions <= 0) {
    throw new Error('GEMINI_EMBED_DIMENSIONS deve ser um inteiro positivo.');
  }

  return { geminiApiKey, geminiModel, embedModel, embedDimensions, databaseUrl };
}

export interface RunDeps {
  provider: Provider;
  embeddings: Embeddings;
  store: PgVectorStore;
  /** Encerra o pool do Postgres. Chame ao fim, ou o processo não termina. */
  close(): Promise<void>;
}

/**
 * Monta as dependências a partir da configuração. Não abre conexão: o `Pool` do `pg` é preguiçoso, e o primeiro
 * acesso ao banco é o `store.ensureSchema()` (etapa 3).
 * O `embeddingsId` do índice é o `id` do `Embeddings` (modelo incluído), então trocar de modelo ou de dimensão faz
 * o `ensureSchema` pedir reindexação (regras 16 e 17).
 */
export function buildDeps(config: RunConfig): RunDeps {
  const provider = createGeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel });
  const embeddings = createGeminiEmbeddings({
    apiKey: config.geminiApiKey,
    model: config.embedModel,
    dimensions: config.embedDimensions,
  });

  const pool = new Pool({ connectionString: config.databaseUrl });
  const store = createPgVectorStore({
    client: pool,
    embeddingsId: embeddings.id,
    dimensions: embeddings.dimensions,
  });

  return { provider, embeddings, store, close: () => pool.end() };
}

/**
 * Fase de INGESTÃO: prepara o índice e grava a base de conhecimento do pack no pgvector.
 * `ensureSchema` vem primeiro: ele cria o que falta e falha pedindo reindexação se o índice existente foi criado
 * com outro modelo ou dimensão (regra 17); nesse caso nada é embedado nem gravado.
 * Indexa a cada execução: o `upsert` é por `id`, então repetir é seguro (só gasta chamadas de embedding).
 */
export async function ingest<TIn, TOut>(
  pack: DomainPack<TIn, TOut>,
  deps: Pick<RunDeps, 'embeddings' | 'store'>,
): Promise<{ indexed: number }> {
  await deps.store.ensureSchema();
  return indexKnowledge(pack, { embeddings: deps.embeddings, store: deps.store });
}

/**
 * Inputs de exemplo (valores fixos). O pedido é texto livre; os alérgenos são restrição, verificada pelos guardrails
 * do pack e não deixada ao modelo. O segundo menciona um alérgeno declarado: deve ser BLOQUEADO antes de chamar o
 * modelo, para mostrar o resultado `blocked`.
 */
export const EXAMPLE_INPUTS: Record<'ok' | 'blocked', NutritionInput> = {
  ok: { request: 'quero um prato leve com frango e legumes', allergens: ['amendoim'] },
  blocked: { request: 'receita doce com pasta de amendoim', allergens: ['amendoim'] },
};

/**
 * Fase de CONSULTA: monta o pipeline com as dependências e roda o pack para um input.
 * Devolve sempre um dos três resultados (ok | blocked | invalid); falha de infraestrutura sobe como `ProviderError`.
 * O `tracer` é opcional (padrão: nenhum); ele nunca recebe conteúdo de prompt nem de resposta (regra 12).
 */
export function consult(
  pack: DomainPack<NutritionInput, NutritionOutput>,
  deps: Pick<RunDeps, 'provider' | 'embeddings' | 'store'>,
  input: NutritionInput,
  tracer?: Tracer,
): Promise<RunResult<NutritionOutput>> {
  const pipeline = createPipeline({
    provider: deps.provider,
    embeddings: deps.embeddings,
    store: deps.store,
    ...(tracer ? { tracer } : {}),
  });
  return pipeline.run(pack, input);
}

/** Texto legível para cada um dos três resultados do pipeline. Nunca inclui chave nem connection string. */
export function formatResult(result: RunResult<NutritionOutput>): string {
  switch (result.status) {
    case 'ok': {
      const { title, calories, ingredients, steps } = result.data;
      return [
        `OK: ${title} (${calories} kcal)`,
        ...ingredients.map((item) => `  - ${item.name}: ${item.grams} g`),
        ...steps.map((step, index) => `  ${index + 1}. ${step}`),
        `  tokens: ${result.usage.inputTokens} entrada, ${result.usage.outputTokens} saída`,
      ].join('\n');
    }
    case 'blocked':
      return `BLOQUEADO por "${result.guardrailId}": ${result.reason}`;
    case 'invalid':
      return [
        `INVÁLIDO após ${result.attempts} tentativa(s):`,
        ...result.errors.map((error) => `  - ${error}`),
      ].join('\n');
  }
}

/**
 * Quickstart ponta a ponta: lê o ambiente, indexa a base e consulta o pipeline para os inputs de exemplo.
 * Recebe `env` e `log` por parâmetro (padrão: `process.env` e `console.log`). O pool do Postgres é sempre
 * encerrado, mesmo se algo falhar. Falhas de infraestrutura (`ProviderError`) sobem como exceção.
 */
export async function main(
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = console.log,
): Promise<void> {
  const config = readConfig(env);
  const deps = buildDeps(config);
  const pack = await loadPack(env);

  try {
    const { indexed } = await ingest(pack, deps);
    log(`Base indexada: ${indexed} receita(s).`);

    for (const [name, input] of Object.entries(EXAMPLE_INPUTS)) {
      log(
        `\n== ${name}: "${input.request}" (alérgenos: ${input.allergens.join(', ') || 'nenhum'})`,
      );
      const result = await consult(pack, deps, input, createConsoleTracer({ log }));
      log(formatResult(result));
    }
  } finally {
    await deps.close();
  }
}
