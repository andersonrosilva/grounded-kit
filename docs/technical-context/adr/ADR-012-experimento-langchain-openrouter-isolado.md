# ADR-012: Experimento LangChain + OpenRouter, isolado do kit

**Status:** Aceita · **Data:** 2026-12-03 · **Relacionados:** ADR-001, ADR-003, ADR-004, ADR-008, ADR-010, ADR-011

## Contexto
A trilha manual (passos 1 a 7) está fechada: motor, retrieval, quality, providers, pack de exemplo e pgvector foram escritos
à mão. O plano de estudo prevê, só agora, comparar o motor com **LangChain** e **OpenRouter**, ambos parte do curso. O
ADR-008 já previa OpenRouter como provider via port. Dependência nova exige ADR.

## Decisão
- **Isolamento total:** o experimento vive em `experiments/langchain/`, com **`package.json` e lockfile próprios**. O
  `package.json` da raiz, o `src/`, o build (`tsup`) e o `dist/` não ganham dependência nova (CR-01, ADR-004).
- **Dependências só do experimento:** `@langchain/core`, `@langchain/openrouter`, `@langchain/openai` (embeddings por endpoint
  compatível). Versões fixadas pelo lockfile.
- **Duas partes, mesmo pack:**
  - **A. Adaptadores:** LangChain/OpenRouter implementando os ports `Provider` e `Embeddings` do kit; o pipeline à mão roda
    sem mudança.
  - **B. Pipeline em LCEL:** o mesmo fluxo (pre, retrieve, prompt, gerar, validar com nova tentativa, post) recriado com
    Runnables, reaproveitando guardrails, validators, schema e conhecimento do **mesmo pack** de nutrição.
- **O experimento importa o kit, nunca o contrário.** Nada em `src/` importa `experiments/`.
- **Testes sem rede:** modelos e embeddings falsos do próprio LangChain (`@langchain/core/utils/testing`). A comparação real
  (`compare.ts`) é opt-in e exige `OPENROUTER_API_KEY`; a chave nunca é logada (CR-04, ADR-009).

## Consequências
- (+) Comparação direta entre o motor à mão e o framework, com o mesmo pack e os mesmos dados.
- (+) O kit continua sem dependência de LangChain; o experimento pode ser apagado sem efeito colateral.
- (−) Um segundo `package.json` e lockfile para manter.
- (−) O laço "validar e tentar de novo com o erro no prompt" não é nativo do LCEL linear (`withRetry` só repete exceções): o
  experimento registra como foi resolvido.

## Alternativas consideradas
- Dependências na raiz (devDependencies): mais simples, mas contamina o projeto principal.
- LangGraph para o laço de retry: mais próximo do problema, porém amplia o escopo; fica como possível passo seguinte.
