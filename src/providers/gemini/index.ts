/**
 * [Passo 5 · Adaptador Gemini] `Provider` sobre a API do Gemini, via `fetch`.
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

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
}

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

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

      const init: RequestInit = {
        method: 'POST',
        // A chave vai só no header: nunca na URL (CR-04).
        headers: { 'content-type': 'application/json', 'x-goog-api-key': options.apiKey },
        body: JSON.stringify(body),
        ...(req.signal ? { signal: req.signal } : {}),
      };

      let response: Response;
      try {
        response = await fetchFn(`${BASE_URL}/${options.model}:generateContent`, init);
      } catch (error) {
        // Cancelamento pedido pelo chamador não é falha do provider: segue como veio.
        if (error instanceof Error && error.name === 'AbortError') throw error;
        // Sem `cause` e sem a mensagem original: o erro do fetch pode conter a URL/chave (CR-04).
        throw new ProviderError('Falha de rede ao chamar o Gemini', id);
      }

      // Só o status entra na mensagem: o corpo pode citar a chave.
      if (!response.ok) {
        throw new ProviderError(`Gemini respondeu com HTTP ${response.status}`, id);
      }

      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new ProviderError('Resposta do Gemini não é JSON válido', id);
      }

      if (!isRecord(data) || !Array.isArray(data.candidates) || data.candidates.length === 0) {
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
