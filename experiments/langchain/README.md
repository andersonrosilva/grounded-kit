# Experimento: LangChain + OpenRouter (ADR-012)

Isolado do kit: `package.json` e lockfile próprios; nada em `src/` importa esta pasta. Apagar `experiments/langchain/`
não afeta o resto do projeto.

## O que tem aqui

| Parte                   | Arquivo                | O que faz                                                                                                                  |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **A. Adaptadores**      | `src/provider.ts`      | Um modelo de chat do LangChain (ex.: `ChatOpenRouter`) como `Provider` do kit. O pipeline à mão roda sem saber.            |
|                         | `src/embeddings.ts`    | Embeddings do LangChain como `Embeddings` do kit; `createOpenRouterEmbeddings` usa o endpoint `/embeddings` do OpenRouter. |
| **B. Pipeline em LCEL** | `src/lcel-pipeline.ts` | O mesmo fluxo (pre, retrieve, gerar, validar com nova tentativa, post) com `RunnableSequence`, usando o **mesmo pack**.    |
| **Comparação real**     | `src/compare.ts`       | Roda os mesmos pedidos por A e por B, com o mesmo modelo e a mesma recuperação. Opt-in.                                    |

## Como rodar

Testes (sem rede; modelo e embeddings falsos do LangChain):

```powershell
pnpm --dir experiments/langchain install
pnpm --dir experiments/langchain test
pnpm --dir experiments/langchain typecheck
```

Comparação real (precisa de chave do OpenRouter, do ambiente do quickstart e do Postgres no ar):

```powershell
# no .env da raiz: OPENROUTER_API_KEY=... e OPENROUTER_MODEL=...
pnpm --dir experiments/langchain compare
pnpm --dir experiments/langchain compare -- "frango e legumes"
```

`OPENROUTER_STRUCTURED=false` desliga a saída estruturada nativa para modelos que não a suportam (o pipeline continua
validando pelo schema do pack). A chave nunca é impressa.

## O que o experimento mostra

- **O kit é agnóstico de provider de verdade:** o port `Provider` aceita um modelo do LangChain sem mudar o pack nem o pipeline.
- **Equivalência:** os testes rodam o mesmo roteiro no pipeline à mão e no LCEL e exigem o mesmo veredito, as mesmas
  tentativas e os mesmos erros.
- **O que o LCEL dá:** composição declarativa dos passos, o modelo como Runnable, callbacks e tracing do ecossistema.
- **O que o LCEL não resolve sozinho:** "validar e tentar de novo com o erro no prompt". `withRetry` só repete
  **exceções** com a **mesma entrada**; aqui a entrada da próxima tentativa muda. O laço virou um `for` dentro de um passo
  da sequência, igual ao do pipeline à mão (o caminho natural no ecossistema seria LangGraph, fora do escopo).
- **A política continua no pack** (ADR-002): guardrails e validators são os mesmos nos dois caminhos.

## Primeira execução real (OpenRouter, 2 pedidos, 1 execução cada)

| Pedido                          | A (kit + provider LangChain)          | B (pipeline LCEL)                      |
| ------------------------------- | ------------------------------------- | -------------------------------------- |
| frango e legumes                | ok, 285 kcal, 12,7 s, tokens 1193/621 | ok, 360 kcal, 22,9 s, tokens 1193/1027 |
| sobremesa sem açúcar com frutas | ok, 97 kcal, 12,2 s, tokens 942/768   | ok, 142 kcal, 23,5 s, tokens 942/823   |

- **Prompt e recuperação iguais:** os tokens de entrada coincidem em cada pedido.
- **Receitas diferentes:** as calorias divergem por não determinismo do modelo, não por diferença de orquestração.
- **Tempo não é conclusivo:** B gerou mais tokens de saída e levou cerca do dobro. Com uma execução por caso não se separa o efeito do LCEL do efeito do modelo.

## OpenRouter e LangChain resolvem problemas diferentes

**OpenRouter é um gateway:** uma API e uma chave para centenas de modelos.

- Ganha: trocar de modelo mudando uma string (`OPENROUTER_MODEL`), sem um adaptador por fornecedor; uma conta e uma fatura;
  fallback entre modelos e provedores (útil contra 429); comparar modelos com o mesmo código.
- Perde: um intermediário a mais (latência, terceiro, margem no preço); recursos específicos de um fornecedor chegam com atraso.
- Sozinho, não precisa de LangChain: um adaptador com `fetch` seria parecido com o do Gemini.

**LangChain é um framework de orquestração:** peças padronizadas (modelos, prompts, parsers, retrievers) e a composição entre elas (LCEL).

- Ganha: contrato único para modelos (`BaseChatModel`); ecossistema de integrações (vector stores, loaders, agentes);
  observabilidade padrão (callbacks, LangSmith); composição declarativa.
- Perde: a abstração esconde o mecanismo (o oposto do estudo manual); mais dependências e uma API que muda rápido; não
  resolve o laço de validação com feedback (ver acima).

| Combinação                                 | O que se ganha                                                  |
| ------------------------------------------ | --------------------------------------------------------------- |
| Kit à mão + Gemini (antes)                 | Controle total, zero dependência, um fornecedor                 |
| Kit à mão + LangChain/OpenRouter (parte A) | Qualquer modelo do OpenRouter sem tocar no pack nem no pipeline |
| LCEL + OpenRouter (parte B)                | Mesmo resultado, com a orquestração no estilo do framework      |

**Quando compensa**

- **OpenRouter:** experimentar modelos, ter fallback ou unificar a cobrança.
- **LangChain:** muitas integrações prontas (loaders, vector stores, agentes) ou observabilidade padrão. Para um pipeline
  pequeno e bem definido como este, o motor à mão basta e é mais fácil de depurar.
- **As duas juntas:** prototipar rápido com vários modelos. Em produção estável, muita gente mantém só o gateway e a própria orquestração.

O ganho mais claro é o da **parte A**: o port `Provider` do kit absorveu um framework e um gateway sem mudar o pack, as
regras ou os testes (ADR-001, ADR-008). A **parte B** é a mais didática, mas pouco útil na prática, porque a política já
está no pack e é a mesma nos dois caminhos.

## Como reaproveitar este experimento

O experimento fica no repositório para novos usos:

- **Trocar de modelo:** mude `OPENROUTER_MODEL` no `.env` e rode `compare` de novo.
- **Outro fornecedor ou framework:** copie `src/provider.ts` e troque o `BaseChatModel` (ex.: `ChatOpenAI`, `ChatAnthropic`);
  o resto não muda.
- **Outro pack:** `createLcelPipeline` recebe qualquer `DomainPack`; passe o pack do novo domínio em `compare.ts`.
- **Outro experimento de framework:** use esta pasta como modelo (`package.json` e lockfile próprios, ADR, testes sem rede).
- **Próximos passos possíveis:** repetir cada pedido N vezes e medir tentativas (exige expor o número de tentativas no `ok`),
  tentar o laço de validação em LangGraph, ou indexar com embeddings do OpenRouter em um índice separado.

## Limites conhecidos

- A recuperação reutiliza os ports do kit (Gemini + pgvector). O `createOpenRouterEmbeddings` está coberto só por teste
  de contrato com falsos: um índice com outro modelo de embeddings exige reindexar (regras 16 e 17) e não foi rodado.
- O pipeline LCEL não emite os eventos do `Tracer` do kit; o equivalente no LangChain são os callbacks.
- A comparação real foi executada só uma vez por pedido (veja abaixo): serve para ver que funciona, não para medir desempenho.
- O `usage` do kit é o da última tentativa, então a comparação não mostra quantas tentativas cada caminho gastou.
