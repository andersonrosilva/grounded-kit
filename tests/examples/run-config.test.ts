// [Passo 6 · Quickstart · etapa 1] Testes de `readConfig` (CR-04, regra 18).
// Decisões documentadas aqui:
//  - Variável ausente ou só com espaços conta como ausente; o erro lista TODAS as que faltam, só pelo nome.
//  - A connection string é `PGVECTOR_URL`, com `DATABASE_URL` como alternativa.
//  - `GEMINI_EMBED_DIMENSIONS` deve ser um inteiro positivo.
import { describe, expect, it } from 'vitest';
import { getKnowledgeItems } from '../../examples/nutrition-pack/data';
import { createNutritionPack } from '../../examples/nutrition-pack/pack';
import { EXAMPLE_INPUTS, buildDeps, consult, formatResult, ingest, main, readConfig } from '../../examples/nutrition-pack/run';
import { createFakeEmbeddings } from '../fakes/fake-embeddings';
import { createFakeProvider } from '../fakes/fake-provider';

const SECRET_KEY = 'CHAVE-SECRETA-123';
const SECRET_URL = 'postgres://usuario:SENHA-SECRETA@localhost:5432/banco';

const FULL_ENV = {
  GEMINI_API_KEY: SECRET_KEY,
  GEMINI_MODEL: 'modelo-geracao',
  GEMINI_EMBED_MODEL: 'modelo-embed',
  GEMINI_EMBED_DIMENSIONS: '768',
  PGVECTOR_URL: SECRET_URL,
};

describe('readConfig', () => {
  it('devolve a configuração quando todas as variáveis existem', () => {
    expect(readConfig(FULL_ENV)).toEqual({
      geminiApiKey: SECRET_KEY,
      geminiModel: 'modelo-geracao',
      embedModel: 'modelo-embed',
      embedDimensions: 768,
      databaseUrl: SECRET_URL,
    });
  });

  it('usa DATABASE_URL quando PGVECTOR_URL não existe', () => {
    const env = { ...FULL_ENV, PGVECTOR_URL: undefined, DATABASE_URL: SECRET_URL };
    expect(readConfig(env).databaseUrl).toBe(SECRET_URL);
  });

  it('lista todas as variáveis ausentes, só pelo nome', () => {
    const error = (() => {
      try {
        readConfig({ GEMINI_MODEL: 'x' });
      } catch (e) {
        return e as Error;
      }
      return undefined;
    })();

    expect(error).toBeInstanceOf(Error);
    for (const name of ['GEMINI_API_KEY', 'GEMINI_EMBED_MODEL', 'GEMINI_EMBED_DIMENSIONS', 'PGVECTOR_URL']) {
      expect(error?.message).toContain(name);
    }
    expect(error?.message).not.toContain('GEMINI_MODEL,');
  });

  it('variável só com espaços conta como ausente', () => {
    expect(() => readConfig({ ...FULL_ENV, GEMINI_API_KEY: '   ' })).toThrow(/GEMINI_API_KEY/);
  });

  it('dimensão que não é inteiro positivo falha', () => {
    for (const bad of ['0', '-3', '7.5', 'abc']) {
      expect(() => readConfig({ ...FULL_ENV, GEMINI_EMBED_DIMENSIONS: bad })).toThrow(/GEMINI_EMBED_DIMENSIONS/);
    }
  });

  it('o erro nunca contém valores (chave nem connection string)', () => {
    const attempts = [
      { GEMINI_API_KEY: SECRET_KEY },
      { ...FULL_ENV, GEMINI_EMBED_DIMENSIONS: 'abc' },
      { PGVECTOR_URL: SECRET_URL },
    ];
    for (const env of attempts) {
      const message = (() => {
        try {
          readConfig(env);
        } catch (e) {
          return (e as Error).message;
        }
        return '';
      })();
      expect(message).not.toContain(SECRET_KEY);
      expect(message).not.toContain('SENHA-SECRETA');
    }
  });
});

describe('buildDeps', () => {
  const config = readConfig(FULL_ENV);

  it('provider e embeddings usam os modelos configurados', () => {
    const deps = buildDeps(config);
    expect(deps.provider.id).toContain('modelo-geracao');
    expect(deps.embeddings.id).toContain('modelo-embed');
    expect(deps.embeddings.dimensions).toBe(768);
    void deps.close();
  });

  it('o índice do store carrega o id e a dimensão dos embeddings (regras 16 e 17)', () => {
    const deps = buildDeps(config);
    expect(deps.store.info).toEqual({
      embeddingsId: deps.embeddings.id,
      dimensions: deps.embeddings.dimensions,
    });
    void deps.close();
  });

  it('não abre conexão ao montar e close() encerra o pool sem erro', async () => {
    const deps = buildDeps(config);
    await expect(deps.close()).resolves.toBeUndefined();
  });
});

describe('ingest', () => {
  const info = { embeddingsId: 'fake-embeddings', dimensions: 8 };

  function fakeStore(options: { ensureError?: Error } = {}) {
    const calls: string[] = [];
    const upserted: { id: string }[] = [];
    const store = {
      info,
      async ensureSchema() {
        calls.push('ensureSchema');
        if (options.ensureError) throw options.ensureError;
      },
      async upsert(items: { id: string }[]) {
        calls.push('upsert');
        upserted.push(...items);
      },
      async query() {
        return [];
      },
    };
    return { store, calls, upserted };
  }

  it('garante o schema antes de gravar e indexa todas as receitas do pack', async () => {
    const pack = createNutritionPack();
    const { store, calls, upserted } = fakeStore();
    const embeddings = { ...createFakeEmbeddings(8), id: info.embeddingsId };

    const result = await ingest(pack, { embeddings, store });

    expect(calls).toEqual(['ensureSchema', 'upsert']);
    expect(result).toEqual({ indexed: getKnowledgeItems().length });
    expect(upserted.map((item) => item.id)).toEqual(getKnowledgeItems().map((item) => item.id));
  });

  it('se o schema falha (ex.: reindexação necessária), nada é gravado e o erro sobe', async () => {
    const pack = createNutritionPack();
    const failure = new Error('índice incompatível (reindexar)');
    const { store, calls } = fakeStore({ ensureError: failure });
    const embeddings = { ...createFakeEmbeddings(8), id: info.embeddingsId };

    await expect(ingest(pack, { embeddings, store })).rejects.toBe(failure);
    expect(calls).toEqual(['ensureSchema']);
  });
});

describe('consult', () => {
  const info = { embeddingsId: 'fake-embeddings', dimensions: 8 };
  const store = {
    info,
    async ensureSchema() {},
    async upsert() {},
    async query() {
      return [];
    },
  };
  const embeddings = { ...createFakeEmbeddings(8), id: info.embeddingsId };

  // peito de frango 150 g x 160 + brócolis 100 g x 35 = 240 + 35 = 275 kcal.
  const VALID_RECIPE = JSON.stringify({
    title: 'Frango com brócolis',
    ingredients: [
      { name: 'peito de frango grelhado', grams: 150 },
      { name: 'brocolis cozido', grams: 100 },
    ],
    calories: 275,
    steps: ['Grelhe o frango.', 'Cozinhe o brócolis e sirva.'],
  });

  it('o input de exemplo "ok" passa por todo o fluxo e devolve ok', async () => {
    const provider = createFakeProvider([VALID_RECIPE]);

    const result = await consult(createNutritionPack(), { provider, embeddings, store }, EXAMPLE_INPUTS.ok);

    expect(result).toMatchObject({ status: 'ok', data: { title: 'Frango com brócolis', calories: 275 } });
  });

  it('o input de exemplo "blocked" é bloqueado sem chamar o modelo', async () => {
    const provider = createFakeProvider([VALID_RECIPE]);

    const result = await consult(createNutritionPack(), { provider, embeddings, store }, EXAMPLE_INPUTS.blocked);

    expect(result.status).toBe('blocked');
    expect(provider.calls).toHaveLength(0);
  });

  it('repassa o tracer ao pipeline', async () => {
    const provider = createFakeProvider([VALID_RECIPE]);
    const names: string[] = [];
    const tracer = { event: (name: string) => void names.push(name) };

    await consult(createNutritionPack(), { provider, embeddings, store }, EXAMPLE_INPUTS.ok, tracer);

    expect(names[0]).toBe('pipeline.start');
    expect(names.at(-1)).toBe('pipeline.end');
  });
});

describe('formatResult', () => {
  it('ok: mostra título, calorias, ingredientes, passos e tokens', () => {
    const text = formatResult({
      status: 'ok',
      data: {
        title: 'Arroz com feijão',
        ingredients: [{ name: 'arroz branco cozido', grams: 150 }],
        calories: 275,
        steps: ['Cozinhe o arroz.'],
      },
      usage: { inputTokens: 12, outputTokens: 34 },
    });

    expect(text).toContain('Arroz com feijão');
    expect(text).toContain('275 kcal');
    expect(text).toContain('arroz branco cozido: 150 g');
    expect(text).toContain('1. Cozinhe o arroz.');
    expect(text).toContain('12 entrada, 34 saída');
  });

  it('blocked: mostra o guardrail e o motivo, e nenhum dado parcial', () => {
    const text = formatResult({ status: 'blocked', reason: 'tem amendoim', guardrailId: 'pre-allergen-check' });
    expect(text).toContain('pre-allergen-check');
    expect(text).toContain('tem amendoim');
  });

  it('invalid: mostra as tentativas e cada erro', () => {
    const text = formatResult({ status: 'invalid', errors: ['calorias: divergem', 'title: vazio'], attempts: 3 });
    expect(text).toContain('3 tentativa');
    expect(text).toContain('calorias: divergem');
    expect(text).toContain('title: vazio');
  });
});

describe('main', () => {
  it('sem as variáveis de ambiente falha listando os nomes, antes de abrir qualquer conexão', async () => {
    const lines: string[] = [];
    await expect(main({}, (line) => void lines.push(line))).rejects.toThrow(/GEMINI_API_KEY/);
    expect(lines).toEqual([]);
  });
});
