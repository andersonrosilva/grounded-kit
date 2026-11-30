/**
 * [Passo 5 · Adaptador Ollama] `Provider` (geração) e `Embeddings` sobre o servidor Ollama local, via `fetch`.
 * Cumpre: ADR-008 (padrão local, custo zero), ADR-003, ADR-009. Regras da session: 11, 16. CR-04.
 *
 * O NOME DO MODELO É CONFIGURAÇÃO OBRIGATÓRIA (sem padrão embutido). `host` vem do chamador (de `OLLAMA_HOST`).
 * `fetch` é injetável para os testes usarem um falso (sem rede — ADR-010).
 *
 * Treino — confirme endpoints e formatos na documentação oficial do Ollama antes de escrever:
 *  - `generate`: POST de geração; se o servidor suportar saída estruturada por schema, converta `req.schema`; senão
 *    ignore-o (o pipeline valida por Zod de qualquer forma). Mapeie contagem de tokens para `Usage`.
 *  - falha de rede/HTTP => lance `ProviderError` (regra 11), nunca devolva texto vazio como se fosse sucesso.
 *  - `createOllamaEmbeddings`: `dimensions` é informado pelo chamador e deve ser conferido na primeira resposta.
 */
import { z } from 'zod';
import { ProviderError } from '../../core/errors';
import type { Provider } from '../../core/types';
import type { Embeddings } from '../../retrieval/types';

export interface OllamaProviderOptions {
  host: string;
  model: string;
  fetch?: typeof fetch;
}

export interface OllamaEmbeddingsOptions {
  host: string;
  model: string;
  /** Dimensão do vetor do modelo escolhido; o índice depende dela (regra 16). */
  dimensions: number;
  fetch?: typeof fetch;
}

/**
 * POST JSON no Ollama e devolve o corpo já convertido. Toda falha de infraestrutura vira `ProviderError` (regra 11).
 * A mensagem leva só o status HTTP: o corpo da resposta nunca entra nela (pode conter dado sensível).
 */
async function postJson(
  providerId: string,
  fetchFn: typeof fetch,
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };

  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    // Cancelamento pedido pelo chamador não é falha do provider: segue como veio.
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ProviderError('Falha de rede ao chamar o Ollama', providerId, error);
  }

  if (!response.ok) {
    throw new ProviderError(`Ollama respondeu com HTTP ${response.status}`, providerId);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    throw new ProviderError('Resposta do Ollama não é JSON válido', providerId, error);
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new ProviderError('Resposta do Ollama com formato inesperado', providerId);
  }
  return data as Record<string, unknown>;
}

function endpoint(host: string, path: string): string {
  return `${host.replace(/\/+$/, '')}${path}`;
}

/** Converte o schema Zod em JSON Schema; se não for representável, devolve undefined (o pipeline valida de qualquer jeito). */
function toFormat(schema: z.ZodType | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  try {
    return z.toJSONSchema(schema) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const tokenCount = (value: unknown): number => (typeof value === 'number' ? value : 0);

export function createOllamaProvider(options: OllamaProviderOptions): Provider {
  const id = `ollama:${options.model}`;
  const fetchFn = options.fetch ?? fetch;

  return {
    id,
    async generate(req) {
      const format = toFormat(req.schema);
      const body: Record<string, unknown> = {
        model: options.model,
        prompt: req.prompt,
        stream: false,
        ...(req.system !== undefined ? { system: req.system } : {}),
        ...(req.temperature !== undefined ? { options: { temperature: req.temperature } } : {}),
        ...(format ? { format } : {}),
      };

      const data = await postJson(id, fetchFn, endpoint(options.host, '/api/generate'), body, req.signal);

      if (typeof data.response !== 'string') {
        throw new ProviderError('Resposta do Ollama sem o campo "response"', id);
      }

      return {
        text: data.response,
        usage: {
          inputTokens: tokenCount(data.prompt_eval_count),
          outputTokens: tokenCount(data.eval_count),
        },
      };
    },
  };
}

export function createOllamaEmbeddings(options: OllamaEmbeddingsOptions): Embeddings {
  const id = `ollama:${options.model}`;
  const fetchFn = options.fetch ?? fetch;

  return {
    id,
    dimensions: options.dimensions,
    async embed(texts) {
      if (texts.length === 0) return [];

      const data = await postJson(id, fetchFn, endpoint(options.host, '/api/embed'), {
        model: options.model,
        input: texts,
      });

      const vectors = data.embeddings;
      if (!Array.isArray(vectors) || vectors.length !== texts.length) {
        throw new ProviderError(
          `Ollama devolveu quantidade de vetores diferente da de textos (${texts.length})`,
          id,
        );
      }

      for (const vector of vectors) {
        if (!Array.isArray(vector) || vector.length !== options.dimensions) {
          throw new ProviderError(
            `Dimensão do vetor diferente da configurada (esperado ${options.dimensions})`,
            id,
          );
        }
      }

      return vectors as number[][];
    },
  };
}
