/**
 * [Base de receitas maior] Gera receitas SINTÉTICAS em português, de forma determinística (mesma semente = mesmo
 * arquivo), para o RAG ter uma base em que `topK` seja seletivo. Escritas por código a partir de modelos de prato e de
 * listas de alimentos (não vêm de dataset de terceiros; valores inventados para estudo, sem pretensão nutricional).
 *
 * Regras que mantêm a base coerente com o resto do pack:
 *  - todo ingrediente é uma CHAVE da tabela nutricional (TACO + base sintética): o validator de calorias confere pelo nome;
 *  - as calorias NÃO são digitadas: são a soma gramas × kcal/100 g pela tabela (a mesma conta do validator), então toda
 *    receita passa no próprio validator por construção;
 *  - alimentos que contêm alérgeno do vocabulário (ovo, leite, queijo, aveia, atum, amendoim) usam só as chaves da base
 *    sintética, que é onde o mapa de alérgenos existe (a TACO não tem alérgenos). Fora delas, só alimentos sem alérgeno
 *    do vocabulário (por isso sem pão, macarrão, queijos extras, iogurte, peixes ou camarão da TACO).
 */
import type { NutritionFact } from './data';

export interface GeneratedIngredient {
  /** Chave da tabela nutricional (nome normalizado). */
  key: string;
  /** Nome de exibição (com acento), usado no texto da receita. */
  name: string;
  grams: number;
}

export interface GeneratedRecipe {
  id: string;
  title: string;
  servings: number;
  ingredients: GeneratedIngredient[];
  steps: string[];
  calories: number;
}

type Food = readonly [key: string, name: string];

const AVES: Food[] = [
  ['peito de frango grelhado', 'peito de frango grelhado'],
  ['frango peito sem pele cozido', 'peito de frango cozido'],
  ['frango sobrecoxa sem pele assada', 'sobrecoxa de frango assada'],
  ['frango coxa sem pele cozida', 'coxa de frango cozida'],
  ['peru congelado assado', 'peru assado'],
];
const CARNES: Food[] = [
  ['carne bovina patinho sem gordura grelhado', 'patinho grelhado'],
  ['carne bovina maminha grelhada', 'maminha grelhada'],
  ['carne bovina coxao mole sem gordura cozido', 'coxão mole cozido'],
  ['carne bovina musculo sem gordura cozido', 'músculo cozido'],
  ['carne bovina file mingnon sem gordura grelhado', 'filé mignon grelhado'],
  ['porco lombo assado', 'lombo de porco assado'],
  ['porco pernil assado', 'pernil de porco assado'],
];
const MOIDA: Food = ['carne bovina acem moido cozido', 'carne moída cozida'];
const LEGUMINOSAS: Food[] = [
  ['feijao carioca cozido', 'feijão carioca cozido'],
  ['feijao preto cozido', 'feijão preto cozido'],
  ['lentilha cozida', 'lentilha cozida'],
  ['grao-de-bico cozido', 'grão-de-bico cozido'],
  ['feijao fradinho cozido', 'feijão-fradinho cozido'],
  ['feijao rosinha cozido', 'feijão rosinha cozido'],
];
const TOFU: Food = ['soja queijo (tofu)', 'tofu'];
const ARROZES: Food[] = [
  ['arroz branco cozido', 'arroz branco cozido'],
  ['arroz integral cozido', 'arroz integral cozido'],
];
const RAIZES: Food[] = [
  ['batata inglesa cozida', 'batata cozida'],
  ['batata doce cozida', 'batata-doce cozida'],
  ['mandioca cozida', 'mandioca cozida'],
  ['batata baroa cozida', 'batata-baroa cozida'],
  ['cara cozido', 'cará cozido'],
  ['abobora cabotian cozida', 'abóbora cabotiá cozida'],
];
const OUTROS_CARBOS: Food[] = [
  ['polenta pre-cozida', 'polenta'],
  ['cuscuz de milho cozido com sal', 'cuscuz de milho'],
  ['milho verde enlatado drenado', 'milho verde'],
];
const LEGUMES: Food[] = [
  ['brocolis cozido', 'brócolis cozido'],
  ['cenoura cozida', 'cenoura cozida'],
  ['abobrinha italiana refogada', 'abobrinha refogada'],
  ['couve manteiga refogada', 'couve refogada'],
  ['espinafre nova zelandia refogado', 'espinafre refogado'],
  ['couve-flor cozida', 'couve-flor cozida'],
  ['berinjela cozida', 'berinjela cozida'],
  ['beterraba cozida', 'beterraba cozida'],
  ['chuchu cozido', 'chuchu cozido'],
  ['vagem crua', 'vagem'],
  ['abobora moranga refogada', 'abóbora moranga refogada'],
  ['repolho roxo refogado', 'repolho roxo refogado'],
  ['almeirao refogado', 'almeirão refogado'],
];
const CRUS: Food[] = [
  ['alface crespa crua', 'alface crespa'],
  ['rucula crua', 'rúcula'],
  ['agriao cru', 'agrião'],
  ['alface roxa crua', 'alface roxa'],
  ['repolho branco cru', 'repolho branco'],
  ['pepino cru', 'pepino'],
  ['tomate', 'tomate'],
  ['pimentao vermelho cru', 'pimentão vermelho'],
  ['cenoura crua', 'cenoura crua'],
  ['beterraba crua', 'beterraba crua'],
  ['rabanete cru', 'rabanete'],
];
const FRUTAS: Food[] = [
  ['banana prata', 'banana'],
  ['maca fuji com casca crua', 'maçã'],
  ['mamao papaia cru', 'mamão'],
  ['manga palmer crua', 'manga'],
  ['morango cru', 'morango'],
  ['abacaxi cru', 'abacaxi'],
  ['laranja pera crua', 'laranja'],
  ['melancia crua', 'melancia'],
  ['abacate cru', 'abacate'],
  ['kiwi cru', 'kiwi'],
  ['uva italia crua', 'uva'],
  ['pera williams crua', 'pera'],
  ['goiaba vermelha com casca crua', 'goiaba'],
  ['melao cru', 'melão'],
];
const SEMENTES: Food[] = [
  ['linhaca semente', 'linhaça'],
  ['gergelim semente', 'gergelim'],
  ['castanha-do-brasil crua', 'castanha-do-brasil'],
  ['noz crua', 'nozes'],
];
// Chaves da base sintética: são as únicas com alérgenos mapeados.
const OVO: Food = ['ovo de galinha', 'ovo'];
const QUEIJO: Food = ['queijo minas frescal', 'queijo minas frescal'];
const LEITE: Food = ['leite integral', 'leite integral'];
const AVEIA: Food = ['aveia em flocos', 'aveia em flocos'];
const ATUM: Food = ['atum em conserva', 'atum em conserva'];
const AMENDOIM: Food = ['pasta de amendoim', 'pasta de amendoim'];
const TAPIOCA: Food = ['goma de tapioca', 'goma de tapioca'];
const AZEITE: Food = ['azeite de oliva', 'azeite de oliva'];
const ALHO: Food = ['alho', 'alho'];
const CEBOLA: Food = ['cebola', 'cebola'];
const MEL: Food = ['mel de abelha', 'mel'];

// ---------------------------------------------------------------- sorteio determinístico (mulberry32)
type Rng = () => number;
function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length)] as T;
const chance = (rng: Rng, p: number): boolean => rng() < p;
/** Gramas arredondadas de 5 em 5 entre `min` e `max`. */
const grams = (rng: Rng, min: number, max: number): number =>
  min + Math.round((rng() * (max - min)) / 5) * 5;
const distinct = <T>(rng: Rng, list: readonly T[], count: number): T[] => {
  const pool = [...list];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) {
    out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0] as T);
  }
  return out;
};
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const join = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;

interface Draft {
  title: string;
  items: Array<[Food, number]>;
  steps: string[];
}

type Template = (rng: Rng) => Draft;

const TEMPLATES: Template[] = [
  // 1. Prato de ave com base e legume
  (rng) => {
    const prot = pick(rng, AVES);
    const carb = pick(rng, [...ARROZES, ...RAIZES, ...OUTROS_CARBOS]);
    const [veg] = distinct(rng, LEGUMES, 1) as [Food];
    return {
      title: `${cap(prot[1])} com ${carb[1]} e ${veg[1]}`,
      items: [
        [prot, grams(rng, 100, 150)],
        [carb, grams(rng, 100, 180)],
        [veg, grams(rng, 60, 120)],
        [ALHO, 5],
        [AZEITE, 5],
      ],
      steps: [
        `Tempere com alho e aqueça ${prot[1]}.`,
        `Prepare ${carb[1]} até ficar macio.`,
        `Aqueça ${veg[1]} no azeite por 2 minutos.`,
        'Monte o prato e sirva.',
      ],
    };
  },
  // 2. Carne com raiz e legumes
  (rng) => {
    const meat = pick(rng, CARNES);
    const raiz = pick(rng, RAIZES);
    const veg = distinct(rng, LEGUMES, 2);
    return {
      title: `${cap(meat[1])} com ${join([raiz[1], ...veg.map((v) => v[1])])}`,
      items: [
        [meat, grams(rng, 90, 140)],
        [raiz, grams(rng, 100, 160)],
        ...veg.map((v): [Food, number] => [v, grams(rng, 50, 100)]),
        [CEBOLA, 20],
        [AZEITE, 5],
      ],
      steps: [
        `Refogue a cebola no azeite e junte ${meat[1]}.`,
        `Acrescente ${raiz[1]} e ${join(veg.map((v) => v[1]))}.`,
        'Cozinhe em fogo baixo por 10 minutos e sirva.',
      ],
    };
  },
  // 3. Salada simples, com ou sem proteína
  (rng) => {
    const base = distinct(rng, CRUS, 3);
    const protOptions: Food[] = [AVES[1] as Food, ATUM, OVO, QUEIJO, ...LEGUMINOSAS.slice(2, 4)];
    const prot = chance(rng, 0.7) ? pick(rng, protOptions) : undefined;
    const seed = chance(rng, 0.4) ? pick(rng, SEMENTES) : undefined;
    return {
      title: `Salada de ${join(base.map((b) => b[1]))}${prot ? ` com ${prot[1]}` : ''}`,
      items: [
        ...base.map((b): [Food, number] => [b, grams(rng, 40, 90)]),
        ...(prot ? [[prot, grams(rng, 50, 100)] as [Food, number]] : []),
        ...(seed ? [[seed, 10] as [Food, number]] : []),
        [AZEITE, 8],
      ],
      steps: [
        `Lave e corte ${join(base.map((b) => b[1]))}.`,
        ...(prot ? [`Junte ${prot[1]}.`] : []),
        'Tempere com azeite e sirva fria.',
      ],
    };
  },
  // 4. Refogado de legumes
  (rng) => {
    const veg = distinct(rng, LEGUMES, 3);
    const prot = chance(rng, 0.5) ? pick(rng, [TOFU, AVES[1] as Food, OVO]) : undefined;
    return {
      title: `Refogado de ${join(veg.map((v) => v[1]))}${prot ? ` com ${prot[1]}` : ''}`,
      items: [
        ...veg.map((v): [Food, number] => [v, grams(rng, 60, 110)]),
        ...(prot ? [[prot, grams(rng, 50, 100)] as [Food, number]] : []),
        [ALHO, 5],
        [CEBOLA, 20],
        [AZEITE, 8],
      ],
      steps: [
        'Aqueça o azeite e doure a cebola e o alho.',
        `Junte ${join(veg.map((v) => v[1]))} e refogue por 5 minutos.`,
        ...(prot ? [`Acrescente ${prot[1]} e aqueça.`] : []),
        'Sirva quente.',
      ],
    };
  },
  // 5. Sopa
  (rng) => {
    const veg = distinct(rng, LEGUMES, 2);
    const raiz = pick(rng, RAIZES);
    const prot = chance(rng, 0.5)
      ? pick(rng, [AVES[1] as Food, MOIDA, ...LEGUMINOSAS.slice(0, 3)])
      : undefined;
    return {
      title: `Sopa de ${join([raiz[1].replace(' cozida', '').replace(' cozido', ''), ...veg.map((v) => v[1])])}${prot ? ` com ${prot[1]}` : ''}`,
      items: [
        [raiz, grams(rng, 100, 160)],
        ...veg.map((v): [Food, number] => [v, grams(rng, 50, 90)]),
        ...(prot ? [[prot, grams(rng, 50, 90)] as [Food, number]] : []),
        [CEBOLA, 20],
        [ALHO, 5],
        [AZEITE, 5],
      ],
      steps: [
        'Refogue a cebola e o alho no azeite.',
        `Junte ${raiz[1]} e ${join(veg.map((v) => v[1]))} com 400 ml de água.`,
        ...(prot ? [`Acrescente ${prot[1]}.`] : []),
        'Cozinhe por 15 minutos, bata parte da sopa e sirva.',
      ],
    };
  },
  // 6. Bowl vegetariano
  (rng) => {
    const arroz = pick(rng, ARROZES);
    const leg = pick(rng, [...LEGUMINOSAS, TOFU]);
    const veg = distinct(rng, LEGUMES, 2);
    const seed = pick(rng, SEMENTES);
    return {
      title: `Bowl de ${arroz[1].replace(' cozido', '')}, ${leg[1].replace(' cozido', '').replace(' cozida', '')} e ${join(veg.map((v) => v[1]))}`,
      items: [
        [arroz, grams(rng, 90, 150)],
        [leg, grams(rng, 70, 120)],
        ...veg.map((v): [Food, number] => [v, grams(rng, 50, 90)]),
        [seed, 10],
        [AZEITE, 5],
      ],
      steps: [
        `Disponha ${arroz[1]} no fundo da tigela.`,
        `Acrescente ${leg[1]} e ${join(veg.map((v) => v[1]))}.`,
        `Finalize com ${seed[1]} e um fio de azeite.`,
      ],
    };
  },
  // 7. Omelete
  (rng) => {
    const veg = pick(rng, [...LEGUMES, ...CRUS.filter(([k]) => k === 'tomate')]);
    const queijo = chance(rng, 0.5);
    return {
      title: `Omelete de ${veg[1]}${queijo ? ' com queijo' : ''}`,
      items: [
        [OVO, pick(rng, [100, 150])],
        [veg, grams(rng, 40, 80)],
        ...(queijo ? [[QUEIJO, grams(rng, 25, 50)] as [Food, number]] : []),
        [AZEITE, 5],
      ],
      steps: [
        'Bata os ovos com uma pitada de sal.',
        `Aqueça o azeite, junte ${veg[1]}${queijo ? ' e o queijo em cubos' : ''} e despeje os ovos.`,
        'Dobre a omelete e deixe 2 minutos de cada lado.',
      ],
    };
  },
  // 8. Vitamina
  (rng) => {
    const fruta = pick(rng, FRUTAS);
    const aveia = chance(rng, 0.5);
    const amendoim = chance(rng, 0.3);
    return {
      title: `Vitamina de ${fruta[1]}${aveia ? ' com aveia' : ''}${amendoim ? ' e pasta de amendoim' : ''}`,
      items: [
        [LEITE, grams(rng, 150, 250)],
        [fruta, grams(rng, 80, 150)],
        ...(aveia ? [[AVEIA, 20] as [Food, number]] : []),
        ...(amendoim ? [[AMENDOIM, 15] as [Food, number]] : []),
        ...(chance(rng, 0.4) ? [[MEL, 10] as [Food, number]] : []),
      ],
      steps: [
        `Bata no liquidificador o leite, ${fruta[1]}${aveia ? ', a aveia' : ''}${amendoim ? ' e a pasta de amendoim' : ''} por 1 minuto.`,
        'Sirva gelada.',
      ],
    };
  },
  // 9. Salada de frutas
  (rng) => {
    const frutas = distinct(rng, FRUTAS, 3);
    const seed = chance(rng, 0.6) ? pick(rng, SEMENTES) : undefined;
    return {
      title: `Salada de frutas com ${join(frutas.map((f) => f[1]))}${seed ? ` e ${seed[1]}` : ''}`,
      items: [
        ...frutas.map((f): [Food, number] => [f, grams(rng, 60, 110)]),
        ...(seed ? [[seed, 10] as [Food, number]] : []),
        ...(chance(rng, 0.4) ? [[MEL, 8] as [Food, number]] : []),
      ],
      steps: [
        `Corte ${join(frutas.map((f) => f[1]))} em cubos.`,
        `Misture${seed ? ` com ${seed[1]}` : ''} e sirva gelada.`,
      ],
    };
  },
  // 10. Mingau de aveia
  (rng) => {
    const fruta = pick(rng, FRUTAS);
    const seed = chance(rng, 0.5) ? pick(rng, SEMENTES) : undefined;
    return {
      title: `Mingau de aveia com ${fruta[1]}${seed ? ` e ${seed[1]}` : ''}`,
      items: [
        [AVEIA, grams(rng, 30, 50)],
        [LEITE, grams(rng, 180, 250)],
        [fruta, grams(rng, 60, 110)],
        ...(seed ? [[seed, 10] as [Food, number]] : []),
      ],
      steps: [
        'Aqueça o leite com a aveia mexendo por 5 minutos.',
        `Finalize com ${fruta[1]}${seed ? ` e ${seed[1]}` : ''}.`,
      ],
    };
  },
  // 11. Crepioca
  (rng) => {
    const recheio = pick(rng, [AVES[1] as Food, QUEIJO, ATUM, TOFU, LEGUMINOSAS[3] as Food]);
    const extra = pick(rng, [...CRUS, ...LEGUMES.slice(0, 4)]);
    return {
      title: `Crepioca de ${recheio[1]} com ${extra[1]}`,
      items: [
        [TAPIOCA, grams(rng, 30, 50)],
        [OVO, 50],
        [recheio, grams(rng, 40, 80)],
        [extra, grams(rng, 30, 60)],
      ],
      steps: [
        'Misture a goma de tapioca com o ovo e espalhe em frigideira antiaderente.',
        `Recheie com ${recheio[1]} e ${extra[1]} e dobre.`,
      ],
    };
  },
  // 12. Salada de atum com leguminosa
  (rng) => {
    const leg = pick(rng, LEGUMINOSAS);
    const veg = distinct(rng, CRUS, 2);
    return {
      title: `Salada de atum com ${join([leg[1].replace(' cozido', '').replace(' cozida', ''), ...veg.map((v) => v[1])])}`,
      items: [
        [ATUM, grams(rng, 60, 90)],
        [leg, grams(rng, 70, 110)],
        ...veg.map((v): [Food, number] => [v, grams(rng, 40, 70)]),
        [CEBOLA, 20],
        [AZEITE, 5],
      ],
      steps: [
        'Escorra o atum e pique a cebola e os legumes.',
        `Misture com ${leg[1]} e tempere com azeite.`,
      ],
    };
  },
  // 13. Purê com proteína
  (rng) => {
    const raiz = pick(rng, RAIZES);
    const prot = pick(rng, [...AVES, ...CARNES.slice(0, 3)]);
    const veg = pick(rng, LEGUMES);
    const leite = chance(rng, 0.5);
    return {
      title: `Purê de ${raiz[1].replace(' cozida', '').replace(' cozido', '')} com ${prot[1]} e ${veg[1]}`,
      items: [
        [raiz, grams(rng, 130, 200)],
        ...(leite ? [[LEITE, 30] as [Food, number]] : []),
        [prot, grams(rng, 90, 130)],
        [veg, grams(rng, 50, 100)],
        [AZEITE, 5],
      ],
      steps: [
        `Amasse ${raiz[1]}${leite ? ' com o leite' : ''} até formar um purê.`,
        `Sirva com ${prot[1]} e ${veg[1]}.`,
      ],
    };
  },
  // 14. Lanche de fruta
  (rng) => {
    const fruta = pick(rng, FRUTAS);
    const extra = pick(rng, [AMENDOIM, AVEIA, ...SEMENTES.map((s) => s as Food)]);
    return {
      title: `${cap(fruta[1])} com ${extra[1]}`,
      items: [
        [fruta, grams(rng, 100, 170)],
        [extra, extra === AMENDOIM ? 15 : 20],
      ],
      steps: [`Corte ${fruta[1]} e finalize com ${extra[1]}.`],
    };
  },
  // 15. Arroz com leguminosa e proteína
  (rng) => {
    const arroz = pick(rng, ARROZES);
    const leg = pick(rng, LEGUMINOSAS);
    const prot = chance(rng, 0.6) ? pick(rng, [...AVES, ...CARNES.slice(0, 3), OVO]) : undefined;
    const veg = pick(rng, [...LEGUMES, ...CRUS]);
    return {
      title: `${cap(arroz[1].replace(' cozido', ''))} com ${leg[1].replace(' cozido', '').replace(' cozida', '')}${prot ? `, ${prot[1]}` : ''} e ${veg[1]}`,
      items: [
        [arroz, grams(rng, 100, 160)],
        [leg, grams(rng, 70, 120)],
        ...(prot ? [[prot, grams(rng, 70, 120)] as [Food, number]] : []),
        [veg, grams(rng, 50, 90)],
        [CEBOLA, 20],
        [ALHO, 5],
        [AZEITE, 5],
      ],
      steps: [
        'Refogue a cebola e o alho no azeite e junte a leguminosa.',
        `Sirva sobre ${arroz[1]}${prot ? ` com ${prot[1]}` : ''} e ${veg[1]}.`,
      ],
    };
  },
  // 16. Carne moída com legumes
  (rng) => {
    const veg = distinct(rng, LEGUMES, 2);
    const carb = pick(rng, [...ARROZES, ...RAIZES.slice(0, 3)]);
    return {
      title: `Carne moída com ${join([...veg.map((v) => v[1]), carb[1]])}`,
      items: [
        [MOIDA, grams(rng, 90, 130)],
        ...veg.map((v): [Food, number] => [v, grams(rng, 60, 100)]),
        [carb, grams(rng, 100, 160)],
        [CEBOLA, 20],
        [ALHO, 5],
        [AZEITE, 5],
      ],
      steps: [
        'Refogue a cebola e o alho e junte a carne moída.',
        `Acrescente ${join(veg.map((v) => v[1]))} e cozinhe por 8 minutos.`,
        `Sirva com ${carb[1]}.`,
      ],
    };
  },
];

export interface GenerateOptions {
  /** Quantas receitas (padrão 300). */
  count?: number;
  /** Semente do sorteio (padrão 42): a mesma semente gera sempre o mesmo conjunto. */
  seed?: number;
}

/** Soma gramas × kcal/100 g pela tabela, arredondada: a MESMA conta do validator de calorias do pack. */
export function caloriesOf(
  ingredients: ReadonlyArray<{ key: string; grams: number }>,
  table: Readonly<Record<string, NutritionFact>>,
): number {
  return Math.round(
    ingredients.reduce(
      (sum, item) => sum + ((table[item.key]?.kcalPer100g ?? 0) * item.grams) / 100,
      0,
    ),
  );
}

export function generateRecipes(
  table: Readonly<Record<string, NutritionFact>>,
  options: GenerateOptions = {},
): GeneratedRecipe[] {
  const count = options.count ?? 300;
  const rng = createRng(options.seed ?? 42);

  const missing = new Set<string>();
  const check = (list: readonly Food[]) => list.forEach(([key]) => !table[key] && missing.add(key));
  [
    AVES,
    CARNES,
    [MOIDA],
    LEGUMINOSAS,
    [TOFU],
    ARROZES,
    RAIZES,
    OUTROS_CARBOS,
    LEGUMES,
    CRUS,
    FRUTAS,
    SEMENTES,
    [OVO, QUEIJO, LEITE, AVEIA, ATUM, AMENDOIM, TAPIOCA, AZEITE, ALHO, CEBOLA, MEL],
  ].forEach(check);
  if (missing.size > 0) {
    throw new Error(
      `Alimentos fora da tabela nutricional (falta PACK_DATA_DIR com a TACO?): ${[...missing].join('; ')}`,
    );
  }

  const titles = new Set<string>();
  const recipes: GeneratedRecipe[] = [];
  let guard = 0;
  while (recipes.length < count && guard++ < count * 200) {
    const template = TEMPLATES[recipes.length % TEMPLATES.length] as Template;
    const draft = template(rng);
    if (titles.has(draft.title)) continue;
    titles.add(draft.title);

    // O mesmo alimento não pode aparecer duas vezes na mesma receita.
    const merged = new Map<string, GeneratedIngredient>();
    for (const [[key, name], g] of draft.items) {
      const found = merged.get(key);
      if (found) found.grams += g;
      else merged.set(key, { key, name, grams: g });
    }
    const ingredients = [...merged.values()];
    recipes.push({
      id: `receita-gerada-${String(recipes.length + 1).padStart(3, '0')}`,
      title: draft.title,
      servings: 1,
      ingredients,
      steps: draft.steps,
      calories: caloriesOf(ingredients, table),
    });
  }
  return recipes;
}
