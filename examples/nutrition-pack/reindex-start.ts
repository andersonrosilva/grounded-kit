/**
 * [Passo 7 · Ponto de entrada da reindexação] Executa `main()` de `reindex.ts` com o ambiente do processo: `pnpm db:reindex`.
 * Mostra só a MENSAGEM do erro, nunca o objeto nem a causa (poderiam carregar segredos — CR-04).
 */
import { main } from './reindex';

main().catch((error: unknown) => {
  console.error(
    `Falha na reindexação: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
  );
  process.exitCode = 1;
});
