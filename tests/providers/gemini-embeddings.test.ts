// [Passo 5 · Gemini embeddings] Testes de `createGeminiEmbeddings` com `fetch` falso (ADR-008, ADR-010; regras 11, 16; CR-04).
// Formato conferido na documentação do Gemini: POST .../v1beta/models/{modelo}:batchEmbedContents, chave no header
// `x-goog-api-key`, corpo `{ requests: [{ model: "models/{modelo}", content: { parts: [{ text }] }, outputDimensionality }] }`,
// resposta `{ embeddings: [{ values: number[] }] }` na mesma ordem dos textos.
//
// Decisões documentadas aqui:
//  - O `id` do Embeddings inclui o modelo (regra 16); `dimensions` vem da configuração e vai em `outputDimensionality`.
//  - O port tem um `embed` só (sem distinguir documento de consulta), então não se envia `taskType`.
//  - Mais de 100 textos são divididos em lotes de 100 por chamada (limite do endpoint em lote), mantendo a ordem.
//  - Lista vazia devolve lista vazia sem chamar a rede.
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/core/errors';
import { createGeminiEmbeddings } from '../../src/providers/gemini';
import { createFakeFetch, jsonResponse, type FakeFetchHandler } from '../fakes/fake-fetch';

const API_KEY = 'CHAVE-SECRETA-123';
const MODEL = 'modelo-embed';

type EmbedBody = {
  requests?: {
    model?: string;
    content?: { parts?: { text?: string }[] };
    outputDimensionality?: number;
  }[];
};

/** Responde com um vetor de `dimensions` posições por requisição; o 1º valor é o número do texto (para checar a ordem). */
const embedOk =
  (dimensions: number): FakeFetchHandler =>
  (call) => {
    const requests = (call.body as EmbedBody).requests ?? [];
    return jsonResponse({
      embeddings: requests.map((request) => {
        const marker = Number(request.content?.parts?.[0]?.text?.replace(/\D/g, '') || 0);
        return { values: [marker, ...new Array<number>(dimensions - 1).fill(0.5)] };
      }),
    });
  };

function make(handler: FakeFetchHandler, dimensions = 8) {
  const fake = createFakeFetch(handler);
  const embeddings = createGeminiEmbeddings({
    apiKey: API_KEY,
    model: MODEL,
    dimensions,
    fetch: fake.fetch,
  });
  return { embeddings, calls: fake.calls };
}

describe('createGeminiEmbeddings', () => {
  it('o id inclui o modelo (regra 16) e expõe as dimensões configuradas', () => {
    const { embeddings } = make(embedOk(8));
    expect(embeddings.id).toMatch(/gemini/i);
    expect(embeddings.id).toContain(MODEL);
    expect(embeddings.dimensions).toBe(8);
  });

  it('envia um item por texto para :batchEmbedContents e devolve um vetor por texto, na ordem', async () => {
    const { embeddings, calls } = make(embedOk(8));

    const vectors = await embeddings.embed(['texto 1', 'texto 2']);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`,
    );
    expect(calls[0]?.init.method).toBe('POST');
    const requests = (calls[0]?.body as EmbedBody).requests ?? [];
    expect(requests).toHaveLength(2);
    expect(requests[0]?.model).toBe(`models/${MODEL}`);
    expect(requests[0]?.content?.parts?.[0]?.text).toBe('texto 1');
    expect(requests[1]?.content?.parts?.[0]?.text).toBe('texto 2');
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(8);
    expect(vectors[0]?.[0]).toBe(1);
    expect(vectors[1]?.[0]).toBe(2);
  });

  it('pede a dimensão configurada em outputDimensionality, sem taskType', async () => {
    const { embeddings, calls } = make(embedOk(8));
    await embeddings.embed(['a']);
    const request = (calls[0]?.body as EmbedBody).requests?.[0] as Record<string, unknown>;
    expect(request.outputDimensionality).toBe(8);
    expect(request).not.toHaveProperty('taskType');
  });

  it('envia a chave no header x-goog-api-key e nunca na URL', async () => {
    const { embeddings, calls } = make(embedOk(8));
    await embeddings.embed(['a']);
    expect(new Headers(calls[0]?.init.headers).get('x-goog-api-key')).toBe(API_KEY);
    expect(calls[0]?.url).not.toContain(API_KEY);
  });

  it('lista vazia devolve lista vazia sem chamar o servidor', async () => {
    const { embeddings, calls } = make(embedOk(8));
    expect(await embeddings.embed([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('divide mais de 100 textos em lotes de 100, mantendo a ordem', async () => {
    const { embeddings, calls } = make(embedOk(8));
    const texts = Array.from({ length: 150 }, (_, index) => `t${index + 1}`);

    const vectors = await embeddings.embed(texts);

    expect(calls).toHaveLength(2);
    expect((calls[0]?.body as EmbedBody).requests).toHaveLength(100);
    expect((calls[1]?.body as EmbedBody).requests).toHaveLength(50);
    expect(vectors).toHaveLength(150);
    expect(vectors.map((vector) => vector[0])).toEqual(texts.map((_, index) => index + 1));
  });

  it('confere a dimensão devolvida com a dimensão configurada', async () => {
    const { embeddings } = make(embedOk(3), 8);
    const error = await embeddings.embed(['a']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toMatch(/dimens/i);
  });

  it('quantidade de vetores diferente da de textos vira ProviderError', async () => {
    const { embeddings } = make(() =>
      jsonResponse({ embeddings: [{ values: new Array<number>(8).fill(0) }] }),
    );
    await expect(embeddings.embed(['a', 'b'])).rejects.toBeInstanceOf(ProviderError);
  });

  it('resposta sem embeddings, ou com formato inesperado, vira ProviderError', async () => {
    const semEmbeddings = make(() => jsonResponse({ outro: 1 }));
    await expect(semEmbeddings.embeddings.embed(['a'])).rejects.toBeInstanceOf(ProviderError);

    const semValues = make(() => jsonResponse({ embeddings: [{}] }));
    await expect(semValues.embeddings.embed(['a'])).rejects.toBeInstanceOf(ProviderError);

    const naoJson = make(() => new Response('<html>erro</html>', { status: 200 }));
    await expect(naoJson.embeddings.embed(['a'])).rejects.toBeInstanceOf(ProviderError);
  });

  it('HTTP não-2xx vira ProviderError com o status, sem chave nem corpo da resposta', async () => {
    const { embeddings } = make(() =>
      jsonResponse({ error: { message: `chave ${API_KEY} inválida` } }, 403),
    );

    const error = await embeddings.embed(['a']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toContain('403');
    expect((error as ProviderError).message).not.toContain(API_KEY);
  });

  it('a chave nunca aparece em erros de falha de rede (CR-04), nem na causa', async () => {
    const { embeddings } = make(() => {
      throw new TypeError(`fetch failed: https://exemplo?key=${API_KEY}`);
    });

    const error = await embeddings.embed(['a']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).not.toContain(API_KEY);
    expect(JSON.stringify((error as ProviderError).cause ?? '')).not.toContain(API_KEY);
  });
});
