// [Experimento LangChain · Parte B] Pipeline em LCEL com o MESMO pack de nutrição. Sem rede: modelo roteirizado.
// O teste de equivalência roda o mesmo roteiro no pipeline à mão (kit) e no LCEL e exige o mesmo veredito.
import { describe, expect, it } from 'vitest';
import { createPipeline } from '../../../src/core';
import { ProviderError } from '../../../src/core/errors';
import { createNutritionPack } from '../../../examples/nutrition-pack/pack';
import { createFakeProvider } from '../../../tests/fakes/fake-provider';
import { createLcelPipeline } from '../src/lcel-pipeline';
import { ScriptedChatModel } from './scripted-model';

// arroz branco cozido 150 g x 130 + feijão carioca cozido 100 g x 80 = 275 kcal.
const VALID = {
  title: 'Arroz com feijão',
  ingredients: [
    { name: 'arroz branco cozido', grams: 150 },
    { name: 'feijao carioca cozido', grams: 100 },
  ],
  calories: 275,
  steps: ['Cozinhe o arroz.', 'Aqueça o feijão e sirva.'],
};
const WRONG_CALORIES = { ...VALID, calories: 500 };
const input = (request: string, allergens: string[] = []) => ({ request, allergens });
const json = (value: unknown) => JSON.stringify(value);

const lcel = (model: ScriptedChatModel, extra: { maxAttempts?: number } = {}) =>
  createLcelPipeline({ model, modelId: 'lc:teste', structuredOutput: false, ...extra });

describe('createLcelPipeline (mesmo pack do kit)', () => {
  it('receita válida na primeira tentativa devolve ok com o uso de tokens', async () => {
    const model = new ScriptedChatModel([json(VALID)], { input: 20, output: 9 });

    const result = await lcel(model).run(createNutritionPack(), input('quero arroz com feijão'));

    expect(result).toEqual({
      status: 'ok',
      data: VALID,
      usage: { inputTokens: 20, outputTokens: 9 },
    });
    expect(model.calls).toBe(1);
  });

  it('validator reprova, a nova tentativa leva o erro no prompt e depois passa', async () => {
    const model = new ScriptedChatModel([json(WRONG_CALORIES), json(VALID)]);

    const result = await lcel(model).run(createNutritionPack(), input('arroz com feijão'));

    expect(result.status).toBe('ok');
    expect(model.calls).toBe(2);
    expect(model.prompts[0]).not.toContain('Erros da tentativa anterior');
    expect(model.prompts[1]).toContain('Erros da tentativa anterior');
    expect(model.prompts[1]).toContain('Calorias declaradas (500)');
  });

  it('esgotadas as tentativas devolve invalid com os erros da última volta', async () => {
    const model = new ScriptedChatModel([json(WRONG_CALORIES)]);

    const result = await lcel(model, { maxAttempts: 2 }).run(
      createNutritionPack(),
      input('arroz com feijão'),
    );

    expect(model.calls).toBe(2);
    expect(result).toMatchObject({ status: 'invalid', attempts: 2 });
    if (result.status === 'invalid') expect(result.errors.join(' ')).toContain('Calorias');
  });

  it('texto que não é JSON também consome tentativa (parse do kit, nunca por regex)', async () => {
    const model = new ScriptedChatModel(['isto não é JSON', json(VALID)]);

    const result = await lcel(model).run(createNutritionPack(), input('arroz com feijão'));

    expect(result.status).toBe('ok');
    expect(model.calls).toBe(2);
  });

  it('guardrail pre bloqueia sem chamar o modelo', async () => {
    const model = new ScriptedChatModel([json(VALID)]);

    const result = await lcel(model).run(
      createNutritionPack(),
      input('receita com pasta de amendoim', ['amendoim']),
    );

    expect(result.status).toBe('blocked');
    expect(model.calls).toBe(0);
  });

  it('guardrail post bloqueia receita com alérgeno que o modelo introduziu', async () => {
    const withAmendoim = {
      ...VALID,
      ingredients: [{ name: 'pasta de amendoim', grams: 20 }],
      calories: 118,
    };
    const model = new ScriptedChatModel([json(withAmendoim)]);

    const result = await lcel(model).run(createNutritionPack(), input('lanche', ['amendoim']));

    expect(result.status).toBe('blocked');
  });

  it('erro do modelo sobe como ProviderError e não consome tentativa (regra 11)', async () => {
    const model = new ScriptedChatModel([Object.assign(new Error('chave sk-x'), { status: 503 })]);

    const error = await lcel(model)
      .run(createNutritionPack(), input('arroz'))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toBe(
      'Falha ao chamar o provider lc:teste (HTTP 503).',
    );
    expect(model.calls).toBe(1);
  });
});

describe('equivalência: pipeline à mão × LCEL, mesmo roteiro, mesmo pack', () => {
  const scripts: Array<{ name: string; request: string; script: string[] }> = [
    { name: 'ok direto', request: 'arroz com feijão', script: [json(VALID)] },
    {
      name: 'ok na 2ª tentativa',
      request: 'arroz com feijão',
      script: [json(WRONG_CALORIES), json(VALID)],
    },
    {
      name: 'invalid após 3',
      request: 'arroz com feijão',
      script: [json(WRONG_CALORIES), json(WRONG_CALORIES), json(WRONG_CALORIES)],
    },
  ];

  for (const { name, request, script } of scripts) {
    it(name, async () => {
      const byHand = await createPipeline({ provider: createFakeProvider(script) }).run(
        createNutritionPack(),
        input(request),
      );
      const viaLcel = await lcel(new ScriptedChatModel(script)).run(
        createNutritionPack(),
        input(request),
      );

      expect(viaLcel.status).toBe(byHand.status);
      if (byHand.status === 'invalid' && viaLcel.status === 'invalid') {
        expect(viaLcel.attempts).toBe(byHand.attempts);
        expect(viaLcel.errors).toEqual(byHand.errors);
      }
      if (byHand.status === 'ok' && viaLcel.status === 'ok') {
        expect(viaLcel.data).toEqual(byHand.data);
      }
    });
  }
});
