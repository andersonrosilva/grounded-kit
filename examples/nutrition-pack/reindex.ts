/**
 * [Passo 7 · Reindexação] Reconstrói o índice vetorial do pack do zero: descarta as tabelas do índice, recria com o
 * modelo e a dimensão ATUAIS e reindexa a base de conhecimento (regras 16 e 17).
 *
 * Quando usar: depois de trocar `GEMINI_EMBED_MODEL` ou `GEMINI_EMBED_DIMENSIONS` (o `ensureSchema` falha pedindo
 * "reindexar"), ou quando um item saiu da base e ainda está no índice (o `upsert` nunca remove nada).
 *
 * Reconstrução completa, sem mudar o port `VectorStore`: o custo é re-embedar tudo e o índice ficar indisponível
 * durante a reconstrução (aceitável para poucas centenas de itens; blue/green fica como melhoria futura).
 * Só toca as tabelas do índice (derivadas); a tabela de receitas e o resto do banco não são alterados.
 * Nunca loga nem inclui connection string em mensagens (regra 18, CR-04).
 */
import { Pool } from 'pg';
import type { DomainPack } from '../../src/core';
import { createGeminiEmbeddings } from '../../src/providers/gemini';
import { indexKnowledge, type Embeddings } from '../../src/retrieval';
import { createPgVectorStore, type PgClientLike } from '../../src/retrieval/pgvector';
import { readConfig } from './run';
import { loadPack } from './pack-source';
import { throttleEmbeddings } from './throttled-embeddings';

/** Mesmo padrão e mesma regra de nome do adaptador pgvector. */
const DEFAULT_TABLE = 'knowledge_vectors';
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export interface RebuildOptions {
  embeddings: Embeddings;
  client: PgClientLike;
  /** Tabela do índice (a de metadados é `<table>_meta`). Padrão: a mesma do `createPgVectorStore`. */
  table?: string;
}

/**
 * Descarta o índice e o reconstrói. Devolve quantos itens foram indexados.
 * O nome da tabela é validado ANTES de qualquer comando (ele é interpolado no SQL). Se o `DROP` falhar, nada é
 * indexado; se os embeddings falharem depois do `DROP`, o índice fica vazio e o erro sobe: é só rodar de novo.
 */
export async function rebuildIndex<TIn, TOut>(
  pack: DomainPack<TIn, TOut>,
  options: RebuildOptions,
): Promise<{ indexed: number }> {
  const table = options.table ?? DEFAULT_TABLE;
  if (!SAFE_IDENTIFIER.test(table)) {
    throw new Error(`Nome de tabela inválido: ${table}`);
  }

  try {
    await options.client.query(`DROP TABLE IF EXISTS ${table}`);
    await options.client.query(`DROP TABLE IF EXISTS ${table}_meta`);
  } catch {
    // A mensagem original pode conter a connection string (regra 18).
    throw new Error('reindex: falha ao descartar o índice no banco');
  }

  const store = createPgVectorStore({
    client: options.client,
    embeddingsId: options.embeddings.id,
    dimensions: options.embeddings.dimensions,
    table,
  });
  await store.ensureSchema();
  return indexKnowledge(pack, { embeddings: options.embeddings, store });
}

/**
 * Reindexação ponta a ponta: lê o ambiente, reconstrói o índice do pack de nutrição e encerra o pool.
 * Recebe `env` e `log` por parâmetro (padrão: `process.env` e `console.log`). Não é chamada no módulo: veja `reindex-start.ts`.
 */
export async function main(
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = console.log,
): Promise<void> {
  const config = readConfig(env);
  // Lotes pequenos com pausa e nova tentativa em 429: indexar centenas de receitas estoura a cota por minuto do Gemini.
  const embeddings = throttleEmbeddings(
    createGeminiEmbeddings({
      apiKey: config.geminiApiKey,
      model: config.embedModel,
      dimensions: config.embedDimensions,
    }),
    { onProgress: (done, total) => log(`  embeddings: ${done}/${total}`) },
  );
  const pool = new Pool({ connectionString: config.databaseUrl });

  try {
    const { indexed } = await rebuildIndex(await loadPack(env), { embeddings, client: pool });
    log(
      `Índice reconstruído: ${indexed} receita(s) com ${embeddings.id} (${embeddings.dimensions} dimensões).`,
    );
  } finally {
    await pool.end();
  }
}
