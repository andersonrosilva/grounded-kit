/**
 * [Passo 6 · Ponto de entrada do quickstart] Executa `main()` de `run.ts` com o ambiente do processo: `pnpm quickstart`.
 * O `run.ts` não se auto-executa (é importado pelos testes); este arquivo é o único que o dispara.
 *
 * Pré-requisitos: `.env` com as variáveis do Gemini e a connection string (veja `.env.example`) e o Postgres no ar
 * (`pnpm db:up`). Mostra só a MENSAGEM do erro: nunca o objeto inteiro nem a causa, que poderiam carregar segredos (CR-04).
 */
import { main } from './run';

main().catch((error: unknown) => {
  console.error(`Falha no quickstart: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exitCode = 1;
});
