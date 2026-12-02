// Servidor estático mínimo (só módulos nativos do Node) para o playground: `pnpm playground`.
// Uso: node examples/playground/serve.mjs [--port 5173]
// Com `pnpm playground` (carrega .env e tsx) também expõe /api/*, que roda o kit REAL (veja api.ts).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = fileURLToPath(new URL('.', import.meta.url));
const argPort = process.argv.indexOf('--port');
const port = Number(argPort > -1 ? process.argv[argPort + 1] : process.env.PORT) || 5173;

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

// A API do kit real é opcional: sem `tsx` (ex.: `node serve.mjs` puro) o import falha e a UI cai na simulação.
let api;
let apiError = 'API do kit real indisponível: rode com `pnpm playground`.';
try {
  api = await import('./api.ts');
  apiError = '';
} catch (error) {
  apiError = `API do kit real indisponível (${error instanceof Error ? error.message : 'erro'}). Use \`pnpm playground\`.`;
}

const json = (res, code, body) =>
  res
    .writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    .end(JSON.stringify(body));

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new Error('Corpo grande demais.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

const ROUTES = {
  'POST /api/pack': (body) => api.runPack(process.env, body),
  'POST /api/index': () => api.runIndex(process.env),
  'POST /api/query': (body) => api.runQuery(process.env, body),
};

async function handleApi(req, res, pathname) {
  if (pathname === '/api/status' && req.method === 'GET') {
    return json(res, 200, {
      available: Boolean(api),
      reason: apiError,
      ...(api ? api.status(process.env) : {}),
    });
  }
  const route = ROUTES[`${req.method} ${pathname}`];
  if (!route) return json(res, 404, { error: 'Rota inexistente.' });
  if (!api) return json(res, 503, { error: apiError });
  try {
    // Só a MENSAGEM do erro sai (nunca a causa nem o objeto): ela poderia carregar segredos (CR-04).
    return json(res, 200, await route(await readBody(req)));
  } catch (error) {
    return json(res, 500, { error: error instanceof Error ? error.message : 'erro desconhecido' });
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url.pathname);
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = normalize(join(root, rel));
    if (file !== root.slice(0, -1) && !file.startsWith(root)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (file.endsWith(`${sep}serve.mjs`) || file.endsWith(`${sep}api.ts`)) {
      res.writeHead(404).end('Not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});

server.on('error', (err) => {
  const msg =
    err.code === 'EADDRINUSE'
      ? `Porta ${port} em uso. Tente: pnpm playground -- --port 5174`
      : String(err);
  process.stderr.write(`${msg}\n`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`grounded-kit playground em http://localhost:${port}\n(Ctrl+C para sair)\n`);
});
