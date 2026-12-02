/**
 * [Cota do Gemini] Embeda em lotes pequenos, com pausa entre eles e nova tentativa em HTTP 429 (cota excedida).
 * Por quê: o plano gratuito limita os embeddings por minuto (~100 textos); um lote de 100 já devolve 429, e indexar
 * centenas de receitas de uma vez falha. Só decora o port `Embeddings`: o resultado é o mesmo, só mais devagar.
 */
import type { Embeddings } from '../../src/retrieval';

export interface ThrottleOptions {
  /** Textos por chamada (padrão 25). */
  batchSize?: number;
  /** Pausa entre lotes, em ms (padrão 15000). */
  pauseMs?: number;
  /** Espera antes de repetir após um 429, em ms, multiplicada pela tentativa (padrão 30000). */
  retryMs?: number;
  /** Repetições por lote após um 429 (padrão 3). */
  retries?: number;
  onProgress?: (done: number, total: number) => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isQuota = (error: unknown) => error instanceof Error && error.message.includes('429');

export function throttleEmbeddings(inner: Embeddings, options: ThrottleOptions = {}): Embeddings {
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const pauseMs = options.pauseMs ?? 15000;
  const retryMs = options.retryMs ?? 30000;
  const retries = options.retries ?? 3;

  return {
    id: inner.id,
    dimensions: inner.dimensions,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize);
        for (let attempt = 0; ; attempt++) {
          try {
            vectors.push(...(await inner.embed(batch)));
            break;
          } catch (error) {
            if (!isQuota(error) || attempt >= retries) throw error;
            await sleep(retryMs * (attempt + 1));
          }
        }
        options.onProgress?.(Math.min(start + batchSize, texts.length), texts.length);
        if (start + batchSize < texts.length) await sleep(pauseMs);
      }
      return vectors;
    },
  };
}
