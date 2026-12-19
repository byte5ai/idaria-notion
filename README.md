# idaria-notion

**Notion integration** for [idaria](https://idaria.ai) — semantic search over
a Notion workspace, packaged as a standalone, signable plugin ZIP.

## Why an embedding index (and not just Notion search)

Notion's REST API `POST /v1/search` matches **page/database titles only** —
there is no full-text or semantic search endpoint. To find content *by
meaning*, this plugin builds and maintains its **own** embedding index:

```
cron job ──> /v1/search (enumerate pages, paginated)
         ──> GET /v1/pages/{id}/markdown (one call per page)
         ──> chunk markdown ──> embed each chunk (kernel embeddingClient)
         ──> JSON vector store in plugin memory
notion_semantic_search ──> embed query ──> cosine-rank chunks locally
```

## Tools

| Tool | What it does |
|------|--------------|
| `notion_semantic_search` | Embeds the query, cosine-ranks the indexed chunks, returns the top page sections. Primary content-discovery path. |
| `read_notion_page` | Fetches a page as Markdown (live), following Notion's `truncated`/`unknown_block_ids` for large pages. |
| `reindex_notion` | Incremental crawl: re-embeds only pages whose `last_edited_time` changed; drops pages removed from the workspace. |

## Plugin boundary (spec 2042)

A plugin has no personality and no model loop. The tools are registered with
`ctx.tools.register` (`src/registerTools.ts`) and offered by the kernel to the
agents an administrator granted this integration to; each tool declares
`capabilities[].side_effects` in the manifest. The former Notion-expert personality
ships as two inactive agent templates (en/de, `agent_templates:` in
`manifest.yaml`) that an administrator turns into an agent in the Agent Builder.
Requires idaria kernel `compat.core` `>=2.6.0 <3.0` (the kernel 2.x line, from plugin-api 2.6.0). `embeddingClient@^1` stays allowed; all
network traffic uses `ctx.http.fetch` (`api.notion.com`).

## Setup (administrator)

1. Create an internal integration at <https://www.notion.so/my-integrations>
   and copy its token.
2. **Share** the pages/databases you want searchable *with that integration*
   in Notion — the API only sees shared content.
3. Install this plugin, paste the token into **Notion API Token**.
4. Trigger `reindex_notion` once for the initial crawl (or wait for the cron).

Requires `@idaria/embeddings` (provides the `embeddingClient` service) and
`@idaria/memory`. The capability resolver activates both before this plugin;
without `embeddingClient` the plugin refuses to start.

## Develop

```bash
nvm use            # Node 22
npm ci
npm run typecheck  # tsc gate (no emit)
npm run build      # esbuild bundle → out/idaria-integration-notion-0.7.0.zip
```

`src/plugin.ts` is the entry; esbuild bundles all local modules into
`dist/plugin.js`. Host-provided peers (`@idaria/plugin-api`, `zod`, `express`)
are kept external — `zod` in particular must NOT be bundled, or the host's
zod→tool-schema bridge breaks on a second zod instance.

`@idaria/plugin-api` comes from npm, pinned exactly in `devDependencies`, so `npm ci`
is the whole setup. That version is also the lower bound of `compat.core` in
`manifest.yaml`; `npm run build` fails if they differ, so raise both together.

Upload the resulting ZIP through the store in idaria Admin.

## Contracts

- `requires: ["embeddingClient@^1"]` → `ctx.services.get('embeddingClient')`
- `requires: ["memoryStore@^1"]` → `ctx.memory` backs the index. Resolves to
  EITHER `@idaria/memory` (filesystem) or `@idaria/memory-postgres` (Postgres) —
  it depends on the capability, not a specific provider id.
- `optional_requires: ["graphPool@1"]` + `permissions.sql` (ledger
  `plg_idaria_integration_notion_migrations`) → the kernel's Postgres pool for
  the pgvector index, **only after the administrator grants SQL access** for this
  plugin (plugin grants panel, or
  `PUT /api/v1/admin/runtime/installed/@idaria%2Fintegration-notion/grants`
  with `{"sql": true}`). Without the grant the plugin activates normally and
  uses the memory store.
- `permissions.network.outbound: ["api.notion.com"]` → `ctx.http.fetch`
- Pins `Notion-Version: 2026-03-11` (page-markdown endpoint + data sources).

## Storage

The index uses a `VectorStore` interface with two implementations, chosen at
activation by what the instance provides:

- **pgvector (preferred).** When the kernel hands over its `graphPool`
  (instances on Postgres, i.e. `@idaria/knowledge-graph-neon` +
  `@idaria/memory-postgres`, **and** an administrator SQL grant for this plugin),
  embeddings live in a native `vector` column and
  ranking is `ORDER BY embedding <=> $query` **in the database** (exact KNN).
  Tables: `notion_pages` + `notion_chunks` + `notion_index_meta`, scoped by
  `agent_id`. No JSON-float bloat, no loading the index into JS, granular
  per-page upserts. For very large corpora pin the vector dimension and add an
  hnsw index — the column is dimension-free today for model flexibility.
  The plugin creates only its own three tables and never runs
  `CREATE EXTENSION`: the `vector` extension belongs to the kernel's
  migrations. The borrowed pool is table-guarded (ADR-0255), so these
  statements name only the plugin's tables.
- **Sharded memory (fallback).** Instances without a granted pool (no
  Postgres provider, no SQL grant, the kernel refusing the pool, or a database
  without the pgvector extension) use `ctx.memory`: a small `pages.json` manifest + one
  `pages/<pageId>.json` shard per page; reindex writes only changed pages,
  search reads shards once into an in-memory cache. Here the embedding vector
  dominates file size (~11 KB/chunk as JSON) — fine for a few hundred pages.

## Scaling notes

- Notion rate-limits ~3 req/s; the plugin HTTP accessor caps **60 req/min**
  (the tighter bound). The client paces itself and honours `Retry-After`;
  `crawl_max_pages` bounds a single run, so very large workspaces fill in over
  several cron ticks.
- Embeddings from different models are incomparable — the store tags itself
  with a model label and self-clears if it changes.

## Privacy & the model boundary

idaria ships a Privacy Shield (v4) that, by default (`_privacy_mode: shielded`),
**interns every tool result server-side and hands the model only an identity-free
digest** — raw tool output never reaches the model. That protection is
automatic; this plugin does not (and should not) call it itself.

The catch for a document-RAG plugin: the shield is built for row/dataset-shaped
results. The content this plugin returns — prose snippets from
`notion_semantic_search` and full pages from `read_notion_page` — is exactly the
"document-shaped" case the shield cannot usefully summarise. Under `shielded`,
the model would receive a digest instead of the page text, which defeats the
plugin's purpose.

To make the plugin answer from real content, the administrator must set
`_privacy_mode` on this plugin (in the post-install config editor) to either:

- **`bypass`** — all of this plugin's tool output reaches the model (a
  transparency entry is recorded in the privacy evidence of the turn for every
  call), or
- **`per_tool`** with `_privacy_bypass_scopes` = `notion_semantic_search,
  read_notion_page` — bypass only the content-returning tools; everything else
  stays shielded.

This is a deliberate data-governance decision: Notion page content (including
any PII it contains) will then be sent to the configured model. Choose the model
provider accordingly (a local/EU-hosted model for sensitive workspaces).

Two paths the shield does **not** cover:

- **Embeddings.** Indexing sends raw page text to the configured
  `embeddingClient`. With the default local `@idaria/embeddings` (Ollama) this
  stays in your instance; a cloud embeddings provider means content leaves your box.
- **The local index.** Chunks + embeddings are stored unencrypted in this
  plugin's memory scope (at rest, inside your instance).

## License

[MIT](LICENSE) — Copyright (c) 2026 byte5 GmbH
