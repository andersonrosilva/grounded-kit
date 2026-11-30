/**
 * [Passo 5 · Adaptador Gemini] `Provider` (geração) e `Embeddings` sobre a API do Gemini, via `fetch`.
 * Cumpre: ADR-008, ADR-003, ADR-009. Regras da session: 5, 11, 13. CR-03, CR-04.
 *
 * A chave (`apiKey`) vem do chamador (de `GEMINI_API_KEY`); o adaptador nunca a loga nem a inclui em mensagens de erro.
 * `fetch` é injetável para os testes (ADR-010).
 *
 * Treino — confirme endpoint, formato de requisição e suporte a schema nativo na documentação oficial:
 *  - converta `req.schema` (Zod) para o formato nativo de saída estruturada quando possível; se a conversão não
 *    for suportada para um schema, envie sem schema e deixe o pipeline validar (fallback — CR-03);
 *  - mapeie o uso de tokens para `Usage`;
 *  - falha de rede/HTTP/autenticação => `ProviderError` (regra 11), sem expor a chave.
 */
import { z } from 'zod';
import { ProviderError } from '../../core/errors';
import type { Provider } from '../../core/types';
import type { Embeddings } from '../../retrieval/types';

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
}

export interface GeminiEmbeddingsOptions {
  apiKey: string;
  model: string;
  /** Dimensão do vetor (enviada em `outputDimensionality`); o índice depende dela (regras 16 e 17). */
  dimensions: number;
  fetch?: typeof fetch;
}

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/** Limite de itens por chamada do endpoint em lote. */
const EMBED_BATCH_SIZE = 100;

/** Converte o schema Zod em JSON Schema; se não for representável, devolve undefined (o pipeline valida de qualquer jeito). */
function toJsonSchema(schema: z.ZodType | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  try {
    return z.toJSONSchema(schema) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const tokenCount = (value: unknown): number => (typeof value === 'number' ? value : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Código de erro da API (`error.status`, ex.: `NOT_FOUND`, `PERMISSION_DENIED`), para diagnóstico.
 * Só entra na mensagem se tiver o formato de um código (maiúsculas e `_`): o texto livre do erro fica de fora,
 * porque pode citar a chave (CR-04).
 */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    const status = isRecord(body) && isRecord(body.error) ? body.error.status : undefined;
    return typeof status === 'string' && /^[A-Z][A-Z_]{1,40}$/.test(status) ? status : undefined;
  } catch {
    return undefined;
  }
}

/**
 * POST JSON no Gemini e devolve o corpo já convertido. Toda falha de infraestrutura vira `ProviderError` (regra 11).
 * A chave vai só no header e nunca aparece em mensagem de erro: sem `cause`, sem a mensagem original do `fetch`
 * (pode conter a URL/chave) e sem o corpo da resposta (CR-04).
 */
async function postGemini(
  providerId: string,
  fetchFn: typeof fetch,
  apiKey: string,
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };

  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    // Cancelamento pedido pelo chamador não é falha do provider: segue como veio.
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ProviderError('Falha de rede ao chamar o Gemini', providerId);
  }

  if (!response.ok) {
    const code = await errorCode(response);
    throw new ProviderError(
      `Gemini respondeu com HTTP ${response.status}${code ? ` (${code})` : ''}`,
      providerId,
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderError('Resposta do Gemini não é JSON válido', providerId);
  }

  if (!isRecord(data)) {
    throw new ProviderError('Resposta do Gemini com formato inesperado', providerId);
  }
  return data;
}

export function createGeminiProvider(options: GeminiProviderOptions): Provider {
  const id = `gemini:${options.model}`;
  const fetchFn = options.fetch ?? fetch;

  return {
    id,
    async generate(req) {
      const jsonSchema = toJsonSchema(req.schema);
      const generationConfig: Record<string, unknown> = {
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(jsonSchema
          ? { responseMimeType: 'application/json', responseJsonSchema: jsonSchema }
          : {}),
      };
      const body: Record<string, unknown> = {
        contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        ...(req.system !== undefined ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
        ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
      };

      const data = await postGemini(
        id,
        fetchFn,
        options.apiKey,
        `${BASE_URL}/${options.model}:generateContent`,
        body,
        req.signal,
      );

      if (!Array.isArray(data.candidates) || data.candidates.length === 0) {
        throw new ProviderError('Resposta do Gemini sem candidatos (possível bloqueio do provedor)', id);
      }

      const candidate: unknown = data.candidates[0];
      const parts = isRecord(candidate) && isRecord(candidate.content) ? candidate.content.parts : undefined;
      const first: unknown = Array.isArray(parts) ? parts[0] : undefined;
      if (!isRecord(first) || typeof first.text !== 'string') {
        throw new ProviderError('Resposta do Gemini sem texto no primeiro candidato', id);
      }

      const usage = isRecord(data.usageMetadata) ? data.usageMetadata : {};
      return {
        text: first.text,
        usage: {
          inputTokens: tokenCount(usage.promptTokenCount),
          outputTokens: tokenCount(usage.candidatesTokenCount),
        },
      };
    },
  };
}

export function createGeminiEmbeddings(options: GeminiEmbeddingsOptions): Embeddings {
  const id = `gemini:${options.model}`;
  const fetchFn = options.fetch ?? fetch;
  const url = `${BASE_URL}/${options.model}:batchEmbedContents`;

  /** Um lote (até EMBED_BATCH_SIZE textos): devolve um vetor por texto, na ordem, já conferidos. */
  async function embedBatch(texts: string[]): Promise<number[][]> {
    const data = await postGemini(id, fetchFn, options.apiKey, url, {
      requests: texts.map((text) => ({
        model: `models/${options.model}`,
        content: { parts: [{ text }] },
        outputDimensionality: options.dimensions,
      })),
    });

    const embeddings = data.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
      throw new ProviderError(
        `Gemini devolveu quantidade de vetores diferente da de textos (${texts.length})`,
        id,
      );
    }

    return embeddings.map((item: unknown) => {
      const values = isRecord(item) ? item.values : undefined;
      if (!Array.isArray(values)) {
        throw new ProviderError('Resposta do Gemini sem o campo "values" em um vetor', id);
      }
      if (values.length !== options.dimensions) {
        throw new ProviderError(
          `Dimensão do vetor diferente da configurada (esperado ${options.dimensions})`,
          id,
        );
      }
      return values as number[];
    });
  }

  return {
    id,
    dimensions: options.dimensions,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
        vectors.push(...(await embedBatch(texts.slice(start, start + EMBED_BATCH_SIZE))));
      }
      return vectors;
    },
  };
}
