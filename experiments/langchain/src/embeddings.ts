/**
 * [Experimento LangChain · Parte A] Embeddings do LangChain como `Embeddings` do kit.
 * `createOpenRouterEmbeddings` usa o endpoint `/embeddings` do OpenRouter (compatível com a API da OpenAI) por meio do
 * `OpenAIEmbeddings`. Atenção (regras 16 e 17): o índice existente é do Gemini (768); outro modelo exige outro índice.
 */
import type { EmbeddingsInterface } from '@langchain/core/embeddings';
import { OpenAIEmbeddings } from '@langchain/openai';
import type { Embeddings } from '../../../src/retrieval/types';
import { toProviderError } from './shared';

export interface LangChainEmbeddingsOptions {
  /** Identifica modelo + versão; vai junto do índice (regra 16). */
  id: string;
  dimensions: number;
  embeddings: EmbeddingsInterface;
}

export function createLangChainEmbeddings(options: LangChainEmbeddingsOptions): Embeddings {
  const { id, dimensions, embeddings } = options;
  return {
    id,
    dimensions,
    async embed(texts: string[]): Promise<number[][]> {
      try {
        return await embeddings.embedDocuments(texts);
      } catch (error) {
        throw toProviderError(error, id);
      }
    },
  };
}

export interface OpenRouterEmbeddingsOptions {
  apiKey: string;
  /** Ex.: `openai/text-embedding-3-small`. */
  model: string;
  dimensions: number;
}

export function createOpenRouterEmbeddings(options: OpenRouterEmbeddingsOptions): Embeddings {
  const embeddings = new OpenAIEmbeddings({
    apiKey: options.apiKey,
    model: options.model,
    dimensions: options.dimensions,
    configuration: { baseURL: 'https://openrouter.ai/api/v1' },
  });
  return createLangChainEmbeddings({
    id: `langchain:openrouter:${options.model}`,
    dimensions: options.dimensions,
    embeddings,
  });
}
