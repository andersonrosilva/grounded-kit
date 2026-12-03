/**
 * [Experimento LangChain · Parte B] O MESMO fluxo do `createPipeline` do kit (pre, retrieve, gerar, validar com nova
 * tentativa, post) recriado com Runnables do LangChain (LCEL), usando o MESMO pack: guardrails, validators, schema,
 * prompts e conhecimento vêm dele. Só a ORQUESTRAÇÃO muda; a política continua no pack (ADR-002).
 *
 * O que o LCEL dá: composição com `RunnableSequence`, o modelo como Runnable, callbacks/tracing do LangChain.
 * O que NÃO dá: o laço "validar e tentar de novo com o erro no prompt" não é uma sequência linear. `withRetry` só repete
 * EXCEÇÕES com a mesma entrada; aqui a entrada da próxima tentativa muda (feedback dos validators). Por isso o laço é
 * um `for` dentro de um passo da sequência, igual ao do pipeline à mão. Esse é o achado principal do experimento.
 *
 * Reaproveita os helpers puros do kit (`buildPrompt`, `parseStructuredOutput`, `runValidators`, `runGuardrails`,
 * `retrieveExamples`) para a comparação ser justa: a diferença medida é a do framework, não de lógica reescrita.
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { HumanMessage, SystemMessage, type AIMessage } from '@langchain/core/messages';
import { RunnableLambda, RunnableSequence } from '@langchain/core/runnables';
import type { DomainPack } from '../../../src/core/pack';
import { buildPrompt } from '../../../src/core/prompt';
import type { RunResult, Usage } from '../../../src/core/types';
import {
  formatSchemaErrors,
  parseStructuredOutput,
  runGuardrails,
  runValidators,
} from '../../../src/quality';
import { retrieveExamples } from '../../../src/retrieval';
import type { Embeddings, KnowledgeItem, VectorStore } from '../../../src/retrieval/types';
import { contentText, toProviderError, usageOf } from './shared';

export interface LcelPipelineDeps {
  /** Ex.: `ChatOpenRouter`. */
  model: BaseChatModel;
  /** Usado só em mensagens de erro (`ProviderError`). */
  modelId: string;
  /** Sem `embeddings` + `store`, o retrieve é pulado (regra 10). */
  embeddings?: Embeddings;
  store?: VectorStore;
  maxAttempts?: number;
  topK?: number;
  /** Padrão true: saída estruturada nativa quando o modelo suporta. */
  structuredOutput?: boolean;
}

export interface LcelPipeline {
  run<TIn, TOut>(pack: DomainPack<TIn, TOut>, input: TIn): Promise<RunResult<TOut>>;
}

/** Estado que viaja pela sequência. Com `result` preenchido já há veredito: os passos seguintes só repassam. */
interface State<TIn, TOut> {
  input: TIn;
  examples: KnowledgeItem[];
  candidate?: { data: TOut; usage: Usage; attempt: number };
  result?: RunResult<TOut>;
}

interface AttemptArgs<TIn> {
  input: TIn;
  examples: KnowledgeItem[];
  previousErrors: string[];
}

export function createLcelPipeline(deps: LcelPipelineDeps): LcelPipeline {
  const maxAttempts = deps.maxAttempts ?? 3;

  return {
    async run<TIn, TOut>(pack: DomainPack<TIn, TOut>, input: TIn): Promise<RunResult<TOut>> {
      type S = State<TIn, TOut>;

      // 1. PRE: política do pack. `block` encerra sem chamar o modelo (regra 7).
      const pre = RunnableLambda.from(async (state: S): Promise<S> => {
        const verdict = await runGuardrails(pack.guardrails, 'pre', { input: state.input });
        if (verdict.action !== 'block') return state;
        return {
          ...state,
          result: { status: 'blocked', reason: verdict.reason, guardrailId: verdict.guardrailId },
        };
      });

      // 2. RETRIEVE: pelos ports do kit (embeddings + store). Sem eles, exemplos vazios (regra 10).
      const retrieve = RunnableLambda.from(async (state: S): Promise<S> => {
        if (state.result || !pack.knowledge || !deps.embeddings || !deps.store) return state;
        const examples = await retrieveExamples(pack, state.input, {
          embeddings: deps.embeddings,
          store: deps.store,
          topK: deps.topK ?? 3,
        });
        return { ...state, examples };
      });

      // 3. GERAR (uma tentativa) = prompt -> modelo -> texto. É a parte genuinamente LCEL do fluxo.
      const structured =
        deps.structuredOutput !== false
          ? deps.model.withStructuredOutput(pack.outputSchema as never, { includeRaw: true })
          : undefined;

      const toMessages = RunnableLambda.from(async (args: AttemptArgs<TIn>) => {
        const { system, prompt } = buildPrompt({
          pack,
          input: args.input,
          examples: args.examples,
          previousErrors: args.previousErrors,
        });
        return [...(system ? [new SystemMessage(system)] : []), new HumanMessage(prompt)];
      });

      const toText = RunnableLambda.from(
        async (out: unknown): Promise<{ text: string; usage: Usage }> => {
          if (structured) {
            const { raw, parsed } = out as { raw: AIMessage; parsed: unknown };
            return {
              text: parsed != null ? JSON.stringify(parsed) : contentText(raw),
              usage: usageOf(raw),
            };
          }
          const message = out as AIMessage;
          return { text: contentText(message), usage: usageOf(message) };
        },
      );

      const attemptChain = RunnableSequence.from([toMessages, structured ?? deps.model, toText]);

      // Laço de validação com feedback: NÃO é linear, então fica dentro de um passo (ver o cabeçalho).
      const generate = RunnableLambda.from(async (state: S): Promise<S> => {
        if (state.result) return state;
        let previousErrors: string[] = [];
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          let generated: { text: string; usage: Usage };
          try {
            generated = (await attemptChain.invoke({
              input: state.input,
              examples: state.examples,
              previousErrors,
            })) as { text: string; usage: Usage };
          } catch (error) {
            // Erro de infraestrutura não consome tentativa (regra 11): sobe como ProviderError.
            throw toProviderError(error, deps.modelId);
          }
          const parsed = parseStructuredOutput(generated.text, pack.outputSchema);
          if (!parsed.ok) {
            previousErrors = parsed.errors;
            continue;
          }
          const errors = runValidators(parsed.data, pack.validators ?? []);
          if (errors.length > 0) {
            previousErrors = errors;
            continue;
          }
          return { ...state, candidate: { data: parsed.data, usage: generated.usage, attempt } };
        }
        return {
          ...state,
          result: { status: 'invalid', errors: previousErrors, attempts: maxAttempts },
        };
      });

      // 4. POST: guardrails de saída. `modify` revalida (regra 8).
      const post = RunnableLambda.from(async (state: S): Promise<RunResult<TOut>> => {
        if (state.result) return state.result;
        const candidate = state.candidate;
        if (!candidate) {
          return { status: 'invalid', errors: ['sem saída candidata'], attempts: maxAttempts };
        }
        const verdict = await runGuardrails(pack.guardrails, 'post', {
          input: state.input,
          output: candidate.data,
        });
        if (verdict.action === 'block') {
          return { status: 'blocked', reason: verdict.reason, guardrailId: verdict.guardrailId };
        }
        if (verdict.action === 'modify') {
          const revalidated = pack.outputSchema.safeParse(verdict.output);
          if (!revalidated.success) {
            return {
              status: 'invalid',
              errors: formatSchemaErrors(revalidated.error),
              attempts: candidate.attempt,
            };
          }
          const errors = runValidators(revalidated.data, pack.validators ?? []);
          if (errors.length > 0) return { status: 'invalid', errors, attempts: candidate.attempt };
          return { status: 'ok', data: revalidated.data, usage: candidate.usage };
        }
        return { status: 'ok', data: candidate.data, usage: candidate.usage };
      });

      const chain = RunnableSequence.from([pre, retrieve, generate, post]);
      return (await chain.invoke({ input, examples: [] })) as RunResult<TOut>;
    },
  };
}
