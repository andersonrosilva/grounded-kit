/**
 * [Passo 6 · Pack de exemplo — Receitas/Nutrição] Consumidor da API pública; o core NUNCA importa este arquivo (CR-01).
 * Aqui mora a POLÍTICA do domínio (CR-02): restrições alimentares. Meta: ≈ 100 linhas no total (critério de aceite 7).
 * AVISO: material didático, não é aconselhamento nutricional.
 *
 * Treino:
 *  - `createNutritionOutputSchema`: schema Zod do `NutritionOutput` (título, ingredientes com gramas, calorias, passos).
 *  - `createNutritionPack`: chame `definePack` com:
 *      prompts   — system com o papel + `user(input, examples)` pedindo o JSON;
 *      knowledge — `items` vindos de `./data` e `toQuery` (ex.: o pedido do usuário);
 *      validators — calorias declaradas ≈ soma pela tabela nutricional sintética (tolerância à sua escolha);
 *      guardrails — `pre`: pedido contém alérgeno declarado? bloqueia; `post`: receita contém alérgeno? bloqueia.
 */
import type { ZodType } from 'zod';
import { z } from 'zod';
import { definePack, type DomainPack, type Guardrail, type Validator } from '../../src/core';
import { getKnowledgeItems, getNutritionTable, type PackData } from './data';

export interface NutritionInput {
  request: string;
  /** Alérgenos que o usuário declarou evitar. */
  allergens: readonly string[];
}

export interface NutritionOutput {
  title: string;
  ingredients: { name: string; grams: number }[];
  calories: number;
  steps: string[];
}

export function createNutritionOutputSchema(): ZodType<NutritionOutput> {
  return z.object({
    title: z.string().nonempty(),
    ingredients: z.array(z.object({ name: z.string(), grams: z.number().gt(0) })).min(1),
    calories: z.number().gte(0),
    steps: z.array(z.string()).min(1),
  });
}

/** Minúsculas, sem acento e sem espaços nas pontas: a mesma regra das chaves da tabela e dos alérgenos. */
const normalize = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Alérgenos declarados já normalizados; item em branco ficaria "" e casaria com qualquer texto, então sai. */
const declaredAllergens = (input: NutritionInput): string[] =>
  input.allergens.map(normalize).filter((allergen) => allergen.length > 0);

/** O alérgeno aparece como palavra inteira (com plural simples): "ovo" casa com "ovos", mas não com "ovomaltine". */
const mentions = (text: string, allergen: string): boolean => {
  const escaped = allergen.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}s?($|[^a-z0-9])`).test(text);
};

/** Tolerância padrão: calorias declaradas a até 10% da soma `gramas x kcal/100 g` pela tabela. */
export const DEFAULT_CALORIE_TOLERANCE = 0.1;
export const CALORIE_TOLERANCE_ENV = 'CALORIE_TOLERANCE';

/**
 * Lê a tolerância da variável `CALORIE_TOLERANCE` (fração: 0.1 = 10%). Ausente/vazia = padrão.
 * Valor que não seja número entre 0 e 1 falha cedo, citando só o nome da variável.
 */
export function resolveCalorieTolerance(env: Record<string, string | undefined>): number {
  const raw = env[CALORIE_TOLERANCE_ENV]?.trim();
  if (!raw) return DEFAULT_CALORIE_TOLERANCE;
  const value = Number(raw.replace(',', '.'));
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(
      `${CALORIE_TOLERANCE_ENV} inválida: use uma fração entre 0 e 1 (ex.: 0.1 = 10%).`,
    );
  }
  return value;
}

type NutritionTable = PackData['table'];

/** Palavras que identificam um alimento: sem acento, sem plural simples, só com 4+ letras (descarta "com", "de"). */
const words = (text: string): Set<string> =>
  new Set(
    normalize(text)
      .split(/[^a-z0-9]+/)
      .map((word) => word.replace(/s$/, ''))
      .filter((word) => word.length >= 4),
  );

/**
 * Nomes da tabela mais parecidos com `text` (mais palavras em comum; empate: nome mais curto). O modelo só acerta a
 * chave exata se souber quais existem; a lista vai no prompt (pedido) e na mensagem de erro (ingrediente rejeitado).
 */
const suggestFoods = (table: NutritionTable, text: string, limit: number): string[] => {
  const wanted = words(text);
  return Object.keys(table)
    .map((key) => ({ key, score: [...words(key)].filter((word) => wanted.has(word)).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.key.length - b.key.length || a.key.localeCompare(b.key))
    .slice(0, limit)
    .map(({ key }) => key);
};

const createCaloriesValidator = (
  table: NutritionTable,
  tolerance: number,
): Validator<NutritionOutput> => ({
  id: 'calories-match-table',
  validate(output) {
    let expected = 0;
    for (const { name, grams } of output.ingredients) {
      const fact = table[normalize(name)];
      if (!fact) {
        const options = suggestFoods(table, name, 5);
        const hint =
          options.length > 0 ? `. Use exatamente um destes nomes: ${options.join('; ')}` : '';
        return {
          ok: false,
          error: `Ingrediente "${name}" fora da tabela: não dá para conferir as calorias${hint}`,
        };
      }
      expected += (grams * fact.kcalPer100g) / 100;
    }
    if (Math.abs(output.calories - expected) > expected * tolerance) {
      return {
        ok: false,
        error: `Calorias declaradas (${output.calories}) divergem da soma pela tabela (${Math.round(expected)}) além de ${Math.round(tolerance * 100)}%`,
      };
    }
    return { ok: true };
  },
});

const preAllergenGuardrail: Guardrail<NutritionInput, NutritionOutput> = {
  id: 'pre-allergen-check',
  stage: 'pre',
  async check({ input }) {
    const request = normalize(input.request);
    const found = declaredAllergens(input).filter((allergen) => mentions(request, allergen));
    if (found.length > 0) {
      return {
        action: 'block',
        reason: `O pedido menciona alérgenos declarados: ${found.join(', ')}`,
      };
    }
    return { action: 'allow' };
  },
};

const createPostAllergenGuardrail = (
  table: NutritionTable,
): Guardrail<NutritionInput, NutritionOutput> => ({
  id: 'post-allergen-check',
  stage: 'post',
  async check({ input, output }) {
    const found = new Set<string>();
    for (const { name } of output?.ingredients ?? []) {
      const key = normalize(name);
      // O alérgeno vem da tabela; o nome do ingrediente também conta (ex.: "pasta de amendoim").
      const known = table[key]?.allergens ?? [];
      for (const allergen of declaredAllergens(input)) {
        if (known.includes(allergen) || mentions(key, allergen)) found.add(allergen);
      }
    }
    if (found.size > 0) {
      return {
        action: 'block',
        reason: `A receita contém alérgenos declarados: ${[...found].join(', ')}`,
      };
    }
    return { action: 'allow' };
  },
});

/**
 * Cria o pack. Sem argumento, usa os dados de `data.ts` (fixture dos testes, sem banco); com `data`, usa os itens e a
 * tabela recebidos (ex.: lidos do Postgres por `loadPackDataFromDb`). A política (guardrails e validator) é a mesma.
 * `options.calorieTolerance` (fração, padrão 0.1) ajusta o validator de calorias; vem de `CALORIE_TOLERANCE`.
 */
export function createNutritionPack(
  data: PackData = { items: getKnowledgeItems(), table: getNutritionTable() },
  options: { calorieTolerance?: number } = {},
): DomainPack<NutritionInput, NutritionOutput> {
  return definePack<NutritionInput, NutritionOutput>({
    id: 'nutrition-pack',
    version: '1.0.0',
    prompts: {
      system: 'Você é um assistente de nutrição que fornece receitas detalhadas em JSON.',
      user(input) {
        const options = suggestFoods(data.table, input.request, 15);
        const names =
          options.length > 0
            ? `
Use nomes de ingredientes exatamente como na tabela nutricional. Alguns nomes válidos para este pedido: ${options.join('; ')}.`
            : '';
        return `Por favor, forneça uma receita detalhada para o pedido: "${input.request}". Evite os seguintes alérgenos: ${input.allergens.join(', ')}. A saída deve ser no formato JSON conforme o schema definido.
         e ter as características: título, lista de ingredientes com gramas, calorias totais e passos de preparo.${names}`;
      },
    },
    outputSchema: createNutritionOutputSchema(),
    knowledge: {
      items: data.items,
      toQuery: (input) => input.request,
    },
    validators: [
      createCaloriesValidator(data.table, options.calorieTolerance ?? DEFAULT_CALORIE_TOLERANCE),
    ],
    guardrails: [preAllergenGuardrail, createPostAllergenGuardrail(data.table)],
  });
}
