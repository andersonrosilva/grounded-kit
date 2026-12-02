// [Cota do Gemini] `throttleEmbeddings`: lotes pequenos, ordem preservada e nova tentativa só em HTTP 429.
import { describe, expect, it } from 'vitest';
import type { Embeddings } from '../../src/retrieval';
import { throttleEmbeddings } from '../../examples/nutrition-pack/throttled-embeddings';

const fast = { pauseMs: 0, retryMs: 0 };

function stub(failures: Array<Error | undefined> = []) {
  const calls: string[][] = [];
  const embeddings: Embeddings = {
    id: 'stub',
    dimensions: 1,
    async embed(texts) {
      calls.push(texts);
      const failure = failures.shift();
      if (failure) throw failure;
      return texts.map((t) => [t.length]);
    },
  };
  return { embeddings, calls };
}

describe('throttleEmbeddings', () => {
  it('divide em lotes, mantém a ordem e o id/dimensão', async () => {
    const { embeddings, calls } = stub();
    const wrapped = throttleEmbeddings(embeddings, { ...fast, batchSize: 2 });
    const out = await wrapped.embed(['a', 'bb', 'ccc', 'dddd', 'eeeee']);
    expect(calls.map((c) => c.length)).toEqual([2, 2, 1]);
    expect(out).toEqual([[1], [2], [3], [4], [5]]);
    expect([wrapped.id, wrapped.dimensions]).toEqual(['stub', 1]);
  });

  it('repete o lote após 429 e segue', async () => {
    const { embeddings, calls } = stub([
      new Error('Gemini respondeu com HTTP 429 (RESOURCE_EXHAUSTED)'),
    ]);
    const out = await throttleEmbeddings(embeddings, { ...fast, batchSize: 5 }).embed(['a', 'b']);
    expect(out).toEqual([[1], [1]]);
    expect(calls).toHaveLength(2);
  });

  it('não repete outros erros e desiste após as repetições', async () => {
    const other = stub([new Error('HTTP 500')]);
    await expect(throttleEmbeddings(other.embeddings, fast).embed(['a'])).rejects.toThrow(
      'HTTP 500',
    );
    expect(other.calls).toHaveLength(1);

    const quota = () => new Error('HTTP 429');
    const always = stub([quota(), quota(), quota(), quota()]);
    await expect(
      throttleEmbeddings(always.embeddings, { ...fast, retries: 3 }).embed(['a']),
    ).rejects.toThrow('429');
    expect(always.calls).toHaveLength(4);
  });

  it('informa o progresso', async () => {
    const seen: Array<[number, number]> = [];
    await throttleEmbeddings(stub().embeddings, {
      ...fast,
      batchSize: 2,
      onProgress: (done, total) => seen.push([done, total]),
    }).embed(['a', 'b', 'c']);
    expect(seen).toEqual([
      [2, 3],
      [3, 3],
    ]);
  });
});
