/**
 * [Playground · API do kit REAL] Roda o pack de nutrição de verdade (Gemini + Postgres/pgvector) e devolve, junto do
 * resultado, a lista de EVENTOS com o dado cru que entrou e saiu de cada etapa. Só observa: o pipeline, o pack e os
 * adaptadores são os de `src/` e `examples/nutrition-pack/`; aqui eles são apenas embrulhados (decorators) para registrar.
 *
 * Os três momentos, um endpoint cada:
 *   POST /api/pack   1 · montar o pack (fonte file|db, TACO opcional)   -> SRC, PACK
 *   POST /api/index  2 · indexar (receitas -> embeddings -> pgvector)   -> EMB, VEC
 *   POST /api/query  3 · consultar (PRE -> RETRIEVE -> GEN -> VAL -> POST)
 *
 * Segurança (CR-04): serve só em 127.0.0.1; nunca devolve chave nem connection string; erros saem só com a MENSAGEM.
 * Rodar: `pnpm playground` (carrega `.env` e o `tsx`).
 */
import type { Guardrail, Provider, Tracer, Validator } from '../../src/core';
import { createPipeline, type DomainPack } from '../../src/core';
import { indexKnowledge, type Embeddings, type VectorStore } from '../../src/retrieval';
import { buildDeps, readConfig, type RunDeps } from '../nutrition-pack/run';
import {
  type NutritionInput,
  type NutritionOutput,
  createNutritionPack,
  resolveCalorieTolerance,
} from '../nutrition-pack/pack';
import { throttleEmbeddings } from '../nutrition-pack/throttled-embeddings';
import { loadPackData } from '../nutrition-pack/pack-source';
import type { PackData } from '../nutrition-pack/data';

type Env = Record<string, string | undefined>;

/** Etapas do diagrama dos 3 momentos. */
export type Stage =
  'SRC' | 'PACK' | 'EMB' | 'VEC' | 'PRE' | 'RET' | 'GEN' | 'VAL' | 'POST' | 'PIPE';

export interface TraceEvent {
  /** ms desde o início da requisição. */
  t: number;
  stage: Stage;
  /** `in` = dado que ENTROU na etapa; `out` = dado que SAIU; `info` = só um registro. */
  dir: 'in' | 'out' | 'info';
  title: string;
  /** Dado cru (texto cortado em 4000 car., listas em 50 itens). */
  data: unknown;
}

const CAP = 4000;

/** Limita o tamanho do dado cru para a resposta não explodir (e avisa o que foi cortado). */
function raw(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > CAP ? `${value.slice(0, CAP)}… [+${value.length - CAP} car.]` : value;
  }
  if (depth > 6) return '[profundo demais]';
  if (Array.isArray(value)) {
    const head = value.slice(0, 50).map((v) => raw(v, depth + 1));
    return value.length > 50 ? [...head, `… [+${value.length - 50} itens]`] : head;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, raw(v, depth + 1)]));
  }
  return value;
}

class Recorder {
  readonly events: TraceEvent[] = [];
  private readonly start = Date.now();
  add(stage: Stage, dir: TraceEvent['dir'], title: string, data: unknown): void {
    this.events.push({ t: Date.now() - this.start, stage, dir, title, data: raw(data) });
  }
}

const preview = (vector: number[]) => ({
  dimensions: vector.length,
  first8: vector.slice(0, 8).map((n) => Number(n.toFixed(5))),
});

// ---------------------------------------------------------------- decorators (só observam)
function traceProvider(inner: Provider, rec: Recorder): Provider {
  let call = 0;
  return {
    id: inner.id,
    async generate(req) {
      call += 1;
      const n = call;
      rec.add('GEN', 'in', `provider.generate #${n} (${inner.id})`, {
        system: req.system ?? null,
        prompt: req.prompt,
      });
      try {
        const out = await inner.generate(req);
        rec.add('GEN', 'out', `provider.generate #${n} respondeu`, {
          text: out.text,
          usage: out.usage,
        });
        return out;
      } catch (error) {
        rec.add('GEN', 'out', `provider.generate #${n} falhou`, { error: messageOf(error) });
        throw error;
      }
    },
  };
}

function traceEmbeddings(inner: Embeddings, rec: Recorder): Embeddings {
  return {
    id: inner.id,
    dimensions: inner.dimensions,
    async embed(texts) {
      rec.add('EMB', 'in', `embeddings.embed (${inner.id}): ${texts.length} texto(s)`, { texts });
      const vectors = await inner.embed(texts);
      rec.add('EMB', 'out', `embeddings.embed devolveu ${vectors.length} vetor(es)`, {
        vectors: vectors.slice(0, 5).map(preview),
      });
      return vectors;
    },
  };
}

function traceStore(inner: VectorStore, rec: Recorder): VectorStore {
  return {
    info: inner.info,
    async upsert(items) {
      rec.add('VEC', 'in', `store.upsert: ${items.length} item(ns) gravados`, {
        items: items.map((item) => ({
          id: item.id,
          vector: preview(item.vector),
          payload: item.payload,
        })),
      });
      await inner.upsert(items);
    },
    async query(vector, opts) {
      rec.add('VEC', 'in', `store.query: vizinhos mais próximos (topK ${opts.topK}, cosseno)`, {
        vector: preview(vector),
        topK: opts.topK,
      });
      const hits = await inner.query(vector, opts);
      rec.add('VEC', 'out', `store.query devolveu ${hits.length} item(ns)`, {
        hits: hits.map((h) => ({
          id: h.id,
          score: Number(h.score.toFixed(4)),
          payload: h.payload,
        })),
      });
      return hits;
    },
  };
}

const STAGE_OF_EVENT: Record<string, Stage> = {
  'guardrail.pre': 'PRE',
  'retrieve.done': 'RET',
  'generate.attempt': 'GEN',
  'validate.failed': 'VAL',
  'guardrail.post': 'POST',
};

function traceTracer(rec: Recorder): Tracer {
  return {
    event(name, data) {
      // `retrieve.done` é a SAÍDA do RETRIEVE (a lista de exemplos); os demais são só registros.
      rec.add(
        STAGE_OF_EVENT[name] ?? 'PIPE',
        name === 'retrieve.done' ? 'out' : 'info',
        `tracer: ${name}`,
        data,
      );
    },
  };
}

function tracePack(
  pack: DomainPack<NutritionInput, NutritionOutput>,
  rec: Recorder,
): DomainPack<NutritionInput, NutritionOutput> {
  const guardrails = pack.guardrails?.map((g): Guardrail<NutritionInput, NutritionOutput> => ({
    id: g.id,
    stage: g.stage,
    async check(ctx) {
      const verdict = await g.check(ctx);
      const stage: Stage = g.stage === 'pre' ? 'PRE' : 'POST';
      rec.add(stage, 'in', `guardrail "${g.id}" recebeu`, ctx);
      rec.add(stage, 'out', `guardrail "${g.id}" decidiu: ${verdict.action}`, verdict);
      return verdict;
    },
  }));
  const validators = pack.validators?.map((v): Validator<NutritionOutput> => ({
    id: v.id,
    validate(output) {
      const result = v.validate(output);
      rec.add('VAL', 'in', `validator "${v.id}" recebeu`, output);
      rec.add('VAL', 'out', `validator "${v.id}": ${result.ok ? 'ok' : 'reprovou'}`, result);
      return result;
    },
  }));
  return {
    ...pack,
    ...(guardrails ? { guardrails } : {}),
    ...(validators ? { validators } : {}),
  };
}

// ---------------------------------------------------------------- estado do servidor (um pack e um pool)
let mounted: { pack: DomainPack<NutritionInput, NutritionOutput>; data: PackData } | undefined;
let deps: RunDeps | undefined;

function getDeps(env: Env): RunDeps {
  deps ??= buildDeps(readConfig(env));
  return deps;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'erro desconhecido';

/** Nomes de variáveis ausentes, nunca valores. */
export function status(env: Env) {
  const has = (name: string) => Boolean(env[name]?.trim());
  return {
    gemini: has('GEMINI_API_KEY') && has('GEMINI_MODEL') && has('GEMINI_EMBED_MODEL'),
    database: has('PGVECTOR_URL') || has('DATABASE_URL'),
    packSource: env['PACK_SOURCE']?.trim() || 'file',
    taco: has('PACK_DATA_DIR'),
    geminiModel: env['GEMINI_MODEL']?.trim() ?? null,
    embedModel: env['GEMINI_EMBED_MODEL']?.trim() ?? null,
    mounted: Boolean(mounted),
  };
}

async function mount(env: Env, rec: Recorder, source?: 'file' | 'db') {
  const effective: Env = { ...env, ...(source ? { PACK_SOURCE: source } : {}) };
  const data = await loadPackData(effective);
  const pack = createNutritionPack(data, { calorieTolerance: resolveCalorieTolerance(effective) });
  mounted = { pack, data };
  const names = Object.keys(data.table);
  const withAllergens = names.filter((n) => (data.table[n]?.allergens?.length ?? 0) > 0);
  rec.add(
    'SRC',
    'out',
    `fonte "${effective['PACK_SOURCE']?.trim() || 'file'}": receitas e tabela nutricional`,
    {
      recipes: data.items.length,
      foods: names.length,
      foodsWithAllergens: withAllergens.length,
      tacoMerged: Boolean(effective['PACK_DATA_DIR']?.trim()),
      firstRecipes: data.items.slice(0, 3),
      firstFoods: Object.fromEntries(names.slice(0, 8).map((n) => [n, data.table[n]])),
    },
  );
  rec.add('PACK', 'out', `createNutritionPack: pack "${pack.id}" v${pack.version} pronto`, {
    guardrails: pack.guardrails?.map((g) => `${g.id} (${g.stage})`) ?? [],
    validators: pack.validators?.map((v) => v.id) ?? [],
    knowledgeItems: pack.knowledge?.items.length ?? 0,
  });
  return mounted;
}

export async function runPack(env: Env, body: { source?: 'file' | 'db' }) {
  const rec = new Recorder();
  await mount(env, rec, body.source);
  return { events: rec.events };
}

export async function runIndex(env: Env) {
  const rec = new Recorder();
  const d = getDeps(env);
  const { pack } = mounted ?? (await mount(env, rec));
  rec.add(
    'VEC',
    'info',
    'store.ensureSchema: cria a tabela/índice se faltar; falha se o modelo/dimensão mudou',
    {
      embeddingsId: d.embeddings.id,
      dimensions: d.embeddings.dimensions,
    },
  );
  await d.store.ensureSchema();
  const out = await indexKnowledge(pack, {
    embeddings: traceEmbeddings(throttleEmbeddings(d.embeddings), rec),
    store: traceStore(d.store, rec),
  });
  return { events: rec.events, indexed: out.indexed };
}

export async function runQuery(
  env: Env,
  body: { request?: string; allergens?: string[]; rag?: boolean },
) {
  const rec = new Recorder();
  const d = getDeps(env);
  const { pack } = mounted ?? (await mount(env, rec));
  const input: NutritionInput = {
    request: String(body.request ?? '').trim(),
    allergens: Array.isArray(body.allergens) ? body.allergens.map(String) : [],
  };
  if (!input.request) throw new Error('Informe um pedido.');
  rec.add('PIPE', 'in', 'pipeline.run(pack, input)', input);
  // `rag: false` tira embeddings e store: o pipeline pula o RETRIEVE e o prompt vai sem exemplos (regra 10).
  const rag = body.rag !== false;
  const pipeline = createPipeline({
    provider: traceProvider(d.provider, rec),
    ...(rag
      ? { embeddings: traceEmbeddings(d.embeddings, rec), store: traceStore(d.store, rec) }
      : {}),
    tracer: traceTracer(rec),
  });
  const result = await pipeline.run(tracePack(pack, rec), input);
  rec.add('PIPE', 'out', `resultado: ${result.status}`, result);
  return { events: rec.events, result };
}

export async function closeDeps(): Promise<void> {
  await deps?.close();
  deps = undefined;
}
