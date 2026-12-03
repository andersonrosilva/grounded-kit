/**
 * [Experimento LangChain · Parte A] Um modelo de chat do LangChain (ex.: `ChatOpenRouter`) como `Provider` do kit.
 * O pipeline à mão roda sem saber que por baixo há LangChain: é o port `Provider` (ADR-008) fazendo o trabalho.
 *
 * Com `schema`, usa `withStructuredOutput(schema, { includeRaw: true })`. Se o modelo devolver algo que o parser do
 * LangChain não consegue ler (`parsed` nulo), o texto bruto segue para o pipeline, que faz o parse e a nova tentativa
 * (CR-03). Sem `structuredOutput` (modelos sem suporte, ou fakes de teste), só `invoke`.
 * `temperature` e `signal` de `GenerateRequest`: o `signal` é repassado; a temperatura é configurada no modelo.
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { HumanMessage, SystemMessage, type AIMessage } from '@langchain/core/messages';
import type { GenerateRequest, GenerateResult, Provider } from '../../../src/core/types';
import { contentText, toProviderError, usageOf } from './shared';

export interface LangChainProviderOptions {
  /** Ex.: `langchain:openrouter:openai/gpt-4o-mini`. */
  id: string;
  model: BaseChatModel;
  /** Padrão true: usa saída estruturada nativa quando há schema. */
  structuredOutput?: boolean;
}

export function createLangChainProvider(options: LangChainProviderOptions): Provider {
  const { id, model, structuredOutput = true } = options;

  return {
    id,
    async generate(req: GenerateRequest): Promise<GenerateResult> {
      const messages = [
        ...(req.system ? [new SystemMessage(req.system)] : []),
        new HumanMessage(req.prompt),
      ];
      const config = req.signal ? { signal: req.signal } : undefined;
      try {
        if (req.schema && structuredOutput) {
          const structured = model.withStructuredOutput(req.schema as never, { includeRaw: true });
          const out = (await structured.invoke(messages, config)) as {
            raw: AIMessage;
            parsed: unknown;
          };
          const text = out.parsed != null ? JSON.stringify(out.parsed) : contentText(out.raw);
          return { text, data: out.parsed ?? undefined, usage: usageOf(out.raw) };
        }
        const message = (await model.invoke(messages, config)) as AIMessage;
        return { text: contentText(message), usage: usageOf(message) };
      } catch (error) {
        throw toProviderError(error, id);
      }
    },
  };
}
