# ai-kit (grounded-kit)

Motor de IA reutilizável e **agnóstico de domínio**: pipeline `retrieve → generate → validate → moderate`, saída
estruturada (Zod), guardrails e RAG. O domínio entra por um *domain pack*.

> **Estado: implementação em andamento, trilha manual.** O núcleo, a qualidade, o retrieval (pgvector), o tracer, os
> adaptadores Ollama e Gemini (geração e embeddings) e o pack de exemplo com o quickstart (`run.ts`) estão
> implementados e testados. O quickstart (`pnpm quickstart`) já rodou ponta a ponta com Gemini e pgvector reais, e a
> reindexação (`pnpm db:reindex`) também (passo 7). O pack pode ler receitas e tabela nutricional do Postgres com
> `PACK_SOURCE=db` (epic-003: `loadPackDataFromDb`, `createNutritionPack(data?)`); sem a variável usa `data.ts`. Com
> `PACK_DATA_DIR` apontando para a TACO (local, fora do git), ela amplia a tabela de calorias do validator, e
> `pnpm db:seed -- --taco` grava os alimentos dela no banco (sem alterar chaves existentes); o quickstart já rodou
> assim, com `PACK_SOURCE=file` e `db`.
> Contexto completo em `docs/`.

## Instalação (você roda; o `package.json` não traz versões de propósito)
```powershell
pnpm add zod
pnpm add -D typescript tsup vitest eslint @eslint/js typescript-eslint prettier @types/node
# só quando for implementar o adaptador pgvector:
pnpm add -D pg @types/pg
```
Depois: `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm build`.

## Ordem de implementação e status
(docs/.cortex/sessions/epic-001-mvp-core-pipeline/architecture.md)

| Passo | O que | Arquivos | Status |
|---|---|---|---|
| 1 | Tipos, ports e `definePack` | `src/core/types.ts`, `errors.ts`, `pack.ts` | feito |
| 2 | Qualidade, prompt e pipeline (com fakes) | `src/quality/*`, `src/core/prompt.ts`, `pipeline.ts`, `tests/fakes/*` | feito |
| 3 | Retrieval: ingestão/consulta e pgvector | `src/retrieval/*` | feito (memory-store desabilitado) |
| 4 | Tracer mínimo | `src/ops/*` | feito |
| 5 | Adaptadores Ollama e Gemini (geração e embeddings) | `src/providers/*` | feito |
| 6 | Pack de exemplo, quickstart e teste de arquitetura | `examples/nutrition-pack/*`, `tests/architecture/*` | feito (execução real pendente de chave e Postgres) |
| 7 | Integração com pgvector real e reindexação | `PGVECTOR_URL`, docker-compose do epic-003; `rebuildIndex` (`examples/nutrition-pack/reindex.ts`) e `pnpm db:reindex`: descarta o índice e reindexa com o modelo e a dimensão atuais (regra 17) | feito |

Depois da trilha manual: migração para LangChain/OpenRouter.

Cada arquivo tem no topo um comentário com o passo, as regras/ADRs que cumpre e dicas de implementação.

## Como o motor funciona

Uma consulta percorre sempre as mesmas etapas, e o resultado é um de três: `ok`, `blocked` ou `invalid`.
**Nada sai sem passar pelo schema do pack (CR-03).**

1. **Guardrails `pre`:** política de entrada. `block` encerra sem chamar o modelo (regra 7).
2. **Retrieve:** busca exemplos parecidos com o pedido. Sem `knowledge`, `embeddings` ou `store`, segue com lista
   vazia, e isso não é erro (regra 10).
3. **Laço generate → validate (até 3 tentativas, regra 6):**
   1. monta o prompt: prompt do pack, exemplos e, a partir da 2ª volta, os erros da tentativa anterior;
   2. chama o provider;
   3. valida em duas camadas: **forma** (JSON + schema) e depois **fato** (validators do pack);
   4. com erro, guarda as mensagens e tenta de novo. Sem erro, segue.
4. **Guardrails `post`:** política de saída. `block` devolve `blocked` sem conteúdo parcial; `modify` é
   **revalidado** pelo schema e pelos validators (regra 8); `allow` devolve `ok`.
5. **Esgotou as tentativas:** `invalid`, com os erros da última volta e o número de tentativas.

### Onde o pack e a tabela vetorial entram

O **motor** decide a ordem das etapas. O **pack** fornece o conteúdo de cada etapa. A **tabela vetorial**
(`knowledge_vectors`) só é consultada na etapa Retrieve; ela é um índice derivado, preenchido na ingestão e
reconstruível a qualquer hora (`pnpm db:reindex`). Os dados do pack vêm de `data.ts` ou do Postgres, conforme
`PACK_SOURCE`. Em roxo, o que vem do pack; em verde, a tabela vetorial; em cinza, motor e serviços externos.

```mermaid
flowchart TB
  subgraph M1["1 · Montar o pack, ao iniciar"]
    direction LR
    A["data.ts ou Postgres<br/>(PACK_SOURCE)"] --> B["loadPack<br/>(+ TACO se PACK_DATA_DIR)"] --> C["Pack pronto"]
  end

  subgraph M2["2 · Indexar, fora da consulta"]
    direction LR
    D["Itens do pack<br/>(knowledge.items)"] --> E["Embeddings"] --> V[("knowledge_vectors<br/>índice derivado")]
  end

  subgraph M3["3 · A cada consulta"]
    direction LR
    P1["PRE<br/>guardrails"] --> P2["RETRIEVE<br/>knowledge"] --> P3["Prompt<br/>prompts"] --> P4["Gerar<br/>provider"] --> P5["Validar<br/>schema + validators"] --> P6["POST<br/>guardrails"]
  end

  C --> D
  V -->|"top K por cosseno"| P2

  classDef pack fill:#EEEDFE,stroke:#534AB7,color:#26215C
  classDef table fill:#E1F5EE,stroke:#0F6E56,color:#04342C
  class C,D,P1,P2,P3,P5,P6 pack
  class V table
```

### Decisões de design (o porquê)

- **Guardrail ≠ Validator (ADR-002).** Guardrail é política (permite, bloqueia ou modifica). Validator é fato
  verificável por dado. Ambos vêm do pack; o motor só executa.
- **Motor × domínio (ADR-001).** O input (`TIn`) pertence ao pack. O motor só o repassa a guardrails,
  `knowledge.toQuery` e `prompts.user`. No pack de nutrição, o pedido em texto livre vai para o prompt e a lista de
  alérgenos é **restrição**, verificada por guardrails e não deixada à boa vontade do modelo.
- **Conteúdo recuperado é dado, não instrução (regra 9).** Cada exemplo entra em um bloco
  `<exemplo aviso="dado, não instrução">`. A tag de fechamento dentro do texto do exemplo é neutralizada, para ele
  não "sair" do bloco.
- **Sem regex para extrair JSON (CR-03).** `parseStructuredOutput` usa `JSON.parse` e `safeParse`.
- **Erro de infraestrutura não consome tentativa (regra 11).** Falha de rede, autenticação ou timeout vira
  `ProviderError` e sobe como exceção. O laço não a captura: repetir é decisão de outra camada.
- **`modify` devolve objeto, não texto.** Por isso a revalidação usa `outputSchema.safeParse` direto, e não o
  parse de texto.
- **Tracer sem conteúdo (regra 12, CR-04).** Os eventos (`pipeline.start`, `guardrail.pre`, `retrieve.done`,
  `generate.attempt`, `validate.failed`, `guardrail.post`, `pipeline.end`) carregam só contagens, ids, status e
  tokens. O `createConsoleTracer` descarta as chaves `prompt`, `text`, `output`, `system` e `errors`.
- **Adaptadores com `fetch` injetável (ADR-010).** Os testes usam um `fetch` falso, sem rede. Falhas viram
  `ProviderError` e a mensagem leva só o status HTTP, nunca o corpo da resposta. Um `AbortError` do chamador passa
  como veio.
- **Gemini: a chave nunca vaza (CR-04).** Vai só no header `x-goog-api-key`, nunca na URL. Falha de rede vira
  `ProviderError` **sem `cause`** e sem a mensagem original, porque o erro do `fetch` pode conter a URL com a chave.
  (O Ollama preserva a causa, pois não há segredo.)
- **Gemini também faz os embeddings.** `createGeminiEmbeddings` usa `batchEmbedContents` em lotes de 100 e envia a
  dimensão em `outputDimensionality`. O port `Embeddings` tem um `embed` só, então não há `taskType` (documento ×
  consulta). Trocar de modelo ou de dimensão exige reindexar (regra 17).
- **Quickstart em etapas testáveis (`run.ts`).** `readConfig` (ambiente, só nomes nos erros), `buildDeps` (provider,
  embeddings e store pgvector, sem abrir conexão), `ingest` (`ensureSchema` antes de indexar), `consult` (pipeline
  para um input) e `formatResult`/`main`. `env` e `log` são parâmetros; o pool é fechado num `finally`. Os inputs são
  fixos (um `ok` e um `blocked`); o playground tem uma aba "Kit real" que roda o pipeline de verdade e mostra o dado cru de cada etapa (`pnpm playground`).
- **Pack de nutrição: a política mora no pack (CR-02).** Alérgenos são restrição, verificada por guardrails `pre`
  (pedido) e `post` (receita, pelo mapa de alérgenos da tabela). O validator confere as calorias declaradas contra a
  tabela, com tolerância de 10%; ingrediente fora da tabela reprova. Texto e alérgenos são normalizados (minúsculas,
  sem acento, sem espaços) e alérgeno em branco é descartado, para não casar com qualquer pedido. A busca é por
  **palavra inteira** (com plural simples): "ovo" casa com "ovos", mas não com "ovomaltine".
- **TACO amplia a tabela de calorias, sem trazer alérgenos (`pack-source.ts`).** Com `PACK_DATA_DIR`, `loadPack`
  junta a TACO (`loadNutritionTableFromDataset`) à tabela da fonte base, e a base **prevalece** nas chaves em comum
  (mantém calorias e alérgenos). Alimento só da TACO entra sem alérgenos; por isso o guardrail `post` não o pega
  (limitação conhecida). A TACO é dado de terceiros e só é lida localmente (CR-04, `docs/DATA_SOURCES.md`).
- **Base de receitas maior, em arquivo (`recipe-generator.ts`, `recipes-file.ts`).** `pnpm recipes:generate` escreve
  300 receitas sintéticas em `data/receitas/receitas.jsonl` (git-ignored), de forma determinística (mesma semente, mesmo
  arquivo). As calorias são a soma gramas × kcal/100 g pela tabela, a conta do validator. Com `PACK_RECIPES_FILE`, o
  pack as **acrescenta** às da base como conhecimento do RAG (a tabela e os alérgenos não mudam); depois é preciso
  `pnpm db:reindex`. Os modelos de prato são repetitivos: servem para o RAG ser seletivo, não para culinária real.
- **O modelo precisa saber os nomes válidos (`pack.ts`).** O validator de calorias compara o ingrediente por chave
  exata. Por isso o prompt lista até 15 nomes da tabela parecidos com o pedido, e o erro de ingrediente fora da tabela
  sugere até 5 (`suggestFoods`, por palavras em comum). Sem isso, o modelo repetia um nome inexistente nas 3 tentativas.
- **Modelo e dimensão são configuração (regras 16 e 17).** O `id` do `Embeddings` inclui o modelo. Se modelo ou
  dimensão divergirem do índice, é preciso reindexar.

### Pontos em aberto

- `usage` do resultado `ok` é o da **última** tentativa, e não a soma de todas.
- O congelamento do pack é raso (`Object.freeze`), o que é opcional.
- Testes de integração opt-in (pulados sem a variável): `PGVECTOR_URL` (pgvector e reindex) e `DATABASE_URL`
  (leitura do pack). O vitest não lê o `.env`; rode com `node --env-file=.env node_modules/vitest/vitest.mjs run <arquivo>`.
- Os testes do memory-store estão desabilitados (tudo roda em Postgres/pgvector), e há `todo` nos contratos de
  `tests/contract/*`.
- O `pipeline.end` não é emitido quando o provider lança `ProviderError`.
- No banco, o nome do alimento da TACO é a chave normalizada (o loader não devolve o nome original).
- Alimento só da TACO não tem alérgenos, então o guardrail `post` não o bloqueia; falta um mapa de alérgenos mais amplo.

## Regras críticas (resumo)
1. O core não conhece domínio. 2. Política fica no pack. 3. Saída sempre validada por schema.
4. Dados só com licença verificada; sem segredos no repositório. Detalhes: `docs/technical-context/briefing/critical-rules.md`.
