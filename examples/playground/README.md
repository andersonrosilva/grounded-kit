# Playground do grounded-kit

Interface web para aprender a consumir o kit: visão geral, passo a passo com código copiável, playground
interativo e referência da API. Sem dependências extras e sem build: HTML/CSS/JS puros.

## Como rodar

Na raiz do repositório (Node ≥ 22):

```powershell
pnpm playground
```

Abra <http://localhost:5173>. Outra porta: `pnpm playground -- --port 5174`.

Sem pnpm: `node examples/playground/serve.mjs`. Também funciona abrir `examples/playground/index.html`
direto no navegador (duplo clique), pois os scripts não usam módulos ES.

## O que tem

| Aba               | Conteúdo                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Visão geral       | O que o kit faz, fluxo do pipeline, motor × domínio, regras críticas, instalação                         |
| Passo a passo     | 9 passos (instalar → schema → política → pack → providers → indexar → tracer → rodar → script completo)  |
| Playground        | Simulação interativa com 11 cenários prontos, linha do tempo, prompts, RAG, tracer e código equivalente  |
| Kit real          | Os 3 momentos (pack, índice, consulta) no kit de verdade, com o dado cru que entrou e saiu de cada etapa |
| Referência da API | Todos os subpaths de `exports`, com assinatura, parâmetros, retorno, ADRs e `arquivo:linha` de `src/`    |

## Dois modos

- **Kit real** (aba nova): `pnpm playground` carrega o `.env` e o `tsx`, e o servidor expõe `/api/*` (`api.ts`), que
  roda o pipeline de `src/` com Gemini e Postgres/pgvector. A aba segue os três momentos: **1 montar o pack**
  (`/api/pack`), **2 indexar** (`/api/index`) e **3 consultar** (`/api/query`). Cada etapa mostra o dado cru que
  entrou e saiu: SQL/itens, vetores (dimensão + 8 primeiros valores), prompt e resposta do modelo, veredito de cada
  guardrail e validator. As chamadas consomem cota do Gemini. O servidor escuta só em `127.0.0.1`, nunca devolve
  chave nem connection string, e erros saem só com a mensagem (CR-04).
- **Simulação** (aba Playground): `kit-sim.js` é uma reimplementação de referência em JS puro, com um `FakeProvider`
  roteirizado e embeddings falsos. Sem chave nem rede. Os dados do pack (`nutrition-pack.js`) são sintéticos.

Sem `pnpm playground` (por exemplo `node examples/playground/serve.mjs` puro, ou abrir o `index.html` por duplo
clique), a aba Kit real avisa que a API está indisponível e o resto funciona normalmente.

Os trechos TypeScript do passo a passo (`content.js`) são código real, checados com `tsc` contra os tipos de `src/`.

## Onde a TACO entra

A TACO (Tabela Brasileira de Composição de Alimentos) **não faz parte do motor**. Nada em `src/` a conhece (CR-01): ela é
um dado do **pack de nutrição** (`examples/nutrition-pack/`), lido só no **momento 1 (montar o pack)**.

| Pergunta                           | Resposta                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Qual arquivo e coluna?             | `data/taco/taco-db-nutrientes.csv`, colunas `Nome` e `Energia (kcal)` (os outros CSVs da pasta não são lidos) |
| Como liga?                         | `PACK_DATA_DIR` no `.env` aponta para `data/taco`; sem a variável, a TACO não entra                           |
| Onde aparece no playground?        | Aba Kit real, etapa **Fonte dos dados**: `foods` sobe de 18 para ~604 e `tacoMerged` fica `true`              |
| O que a TACO alimenta?             | A **tabela nutricional** do pack: kcal por 100 g de ~590 alimentos                                            |
| Quem usa essa tabela?              | O **validator de calorias** (etapa Validar) e a lista de **nomes válidos** que vai no prompt (etapa Gerar)    |
| O que a TACO **não** alimenta?     | O RAG: a busca de vizinhos (RETRIEVE) e o índice `knowledge_vectors` só têm as 6 receitas sintéticas          |
| E os alérgenos?                    | A TACO não tem. Só os 6 alimentos sintéticos de `data.ts` têm alérgeno; o guardrail `post` não vê os demais   |
| Quem prevalece num alimento comum? | A base sintética (mantém os alérgenos); a TACO só acrescenta os que faltam                                    |

Resumo: a TACO é **dicionário de calorias e de nomes**, usado para conferir a resposta do modelo. Ela não ensina o
modelo (isso é o RAG) e não decide o que é bloqueado (isso são os guardrails).

## Arquivos

| Arquivo                    | Papel                                                    |
| -------------------------- | -------------------------------------------------------- |
| `index.html`, `styles.css` | Estrutura e tema (claro/escuro automático, responsivo)   |
| `app.js`                   | Navegação por hash, passo a passo, playground e API      |
| `real.js`, `api.ts`        | Aba Kit real (UI) e endpoints que rodam o kit de verdade |
| `content.js`               | Trechos TypeScript e referência da API                   |
| `kit-sim.js`               | Simulação de referência do kit (mock)                    |
| `nutrition-pack.js`        | Pack de exemplo, dados sintéticos e cenários             |
| `serve.mjs`                | Servidor estático mínimo (só módulos nativos do Node)    |

Nada em `src/` foi alterado. Fora desta pasta: o script `playground` (agora com `.env` e `tsx`) e `loadPackData` em `pack-source.ts`.
