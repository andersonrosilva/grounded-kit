// Experimento (ADR-012): testes sem rede, com modelos e embeddings falsos do próprio LangChain.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/**/*.test.ts'] },
});
