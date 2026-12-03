// [Experimento LangChain · Parte A] Modelo de chat do LangChain como `Provider` do kit e embeddings do LangChain
// como `Embeddings` do kit. Sem rede: modelo roteirizado e `FakeEmbeddings` do próprio LangChain.
import { FakeEmbeddings } from '@langchain/core/utils/testing';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../../src/core/errors';
import { createLangChainEmbeddings } from '../src/embeddings';
import { createLangChainProvider } from '../src/provider';
import { ScriptedChatModel } from './scripted-model';

describe('createLangChainProvider', () => {
  it('devolve o texto e o uso de tokens; system e prompt viram mensagens', async () => {
    const model = new ScriptedChatModel(['{"ok":true}'], { input: 12, output: 7 });
    const provider = createLangChainProvider({ id: 'lc:teste', model, structuredOutput: false });

    const result = await provider.generate({ system: 'Seja breve.', prompt: 'Diga oi.' });

    expect(provider.id).toBe('lc:teste');
    expect(result.text).toBe('{"ok":true}');
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
    expect(model.prompts[0]).toBe('Seja breve.\n---\nDiga oi.');
  });

  it('com schema, usa a saída estruturada: texto é o JSON do objeto lido (parsed)', async () => {
    const raw = { content: 'ignorado', usage_metadata: { input_tokens: 3, output_tokens: 4 } };
    const model = {
      withStructuredOutput: () => ({ invoke: async () => ({ raw, parsed: { titulo: 'Bolo' } }) }),
    };
    const provider = createLangChainProvider({ id: 'lc:teste', model: model as never });

    const result = await provider.generate({ prompt: 'x', schema: {} as never });

    expect(result.text).toBe('{"titulo":"Bolo"}');
    expect(result.data).toEqual({ titulo: 'Bolo' });
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 4 });
  });

  it('se o parser do LangChain não leu nada (parsed nulo), repassa o texto bruto para o pipeline validar', async () => {
    const raw = { content: 'texto fora do formato', usage_metadata: undefined };
    const model = {
      withStructuredOutput: () => ({ invoke: async () => ({ raw, parsed: null }) }),
    };
    const provider = createLangChainProvider({ id: 'lc:teste', model: model as never });

    const result = await provider.generate({ prompt: 'x', schema: {} as never });

    expect(result.text).toBe('texto fora do formato');
    expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('erro do SDK vira ProviderError só com o status, sem a mensagem original nem cause (CR-04)', async () => {
    const failure = Object.assign(new Error('Bearer sk-segredo-123 inválido'), { status: 401 });
    const model = new ScriptedChatModel([failure]);
    const provider = createLangChainProvider({ id: 'lc:teste', model, structuredOutput: false });

    const error = await provider.generate({ prompt: 'x' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toBe(
      'Falha ao chamar o provider lc:teste (HTTP 401).',
    );
    expect((error as ProviderError).message).not.toContain('segredo');
    expect((error as ProviderError).cause).toBeUndefined();
  });
});

describe('createLangChainEmbeddings', () => {
  it('expõe id e dimensão e delega para embedDocuments', async () => {
    const embeddings = createLangChainEmbeddings({
      id: 'lc:fake',
      dimensions: 4,
      embeddings: new FakeEmbeddings(),
    });

    const vectors = await embeddings.embed(['a', 'b']);

    expect(embeddings.id).toBe('lc:fake');
    expect(embeddings.dimensions).toBe(4);
    expect(vectors).toHaveLength(2);
    expect(vectors[0]?.length).toBeGreaterThan(0);
  });

  it('falha do LangChain vira ProviderError sem a mensagem original', async () => {
    const broken = {
      embedDocuments: async () => {
        throw Object.assign(new Error('chave sk-segredo'), { status: 429 });
      },
      embedQuery: async () => [],
    };
    const embeddings = createLangChainEmbeddings({
      id: 'lc:fake',
      dimensions: 4,
      embeddings: broken,
    });

    const error = await embeddings.embed(['a']).catch((e: unknown) => e);

    expect((error as ProviderError).message).toBe('Falha ao chamar o provider lc:fake (HTTP 429).');
  });
});
