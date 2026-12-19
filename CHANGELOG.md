# Changelog

## 0.7.0

- Breaking: needs idaria kernel 2.x. `compat.core` is now `>=2.6.0 <3.0` and the build uses `@idaria/plugin-api` 2.6.0 (exact devDependency), the version of kernel release v0.317.0. This follows kernel PR byte5ai/idaria#2978, which renamed the kernel's code names to the glossary as a hard cut; a kernel of the 2.x line refuses a package whose `compat.core` does not admit it.
- Changed: the README names the privacy mode by its new value `shielded` (was `guarded`). The kernel moves a stored `_privacy_mode: guarded` at boot; `bypass` and `per_tool` are unchanged.
- Unchanged: tools, setup keys, the index tables and the memory files. The plugin used none of the renamed names in code.

- Changed: texts use the words of the binding idaria glossary of 2026-12-08 (`docs/terminology.md` in byte5ai/idaria): administrator (was operator), personality (was persona), model (was LLM), kernel (was core), instance (was deployment), helper (was sub-agent), idaria Admin (was admin UI), privacy evidence (was run receipt). The two agent templates are named "Notion Knowledge Agent" and "Notion-Wissensagent" (were "Notion Knowledge Assistant", "Notion-Wissensassistent"); their ids are unchanged. The log hints for a refused `graphPool` say "administrator" and "this kernel". Code names, manifest keys and tool ids are unchanged.

## 0.6.0

- Version only: the first release through the publish workflow (`.github/workflows/publish.yml`, `scripts/sync-manifest-version.mjs`). The plugin code is that of 0.5.0; `compat.core` stays `>=1.137.0 <2.0`.

## 0.5.0

- Added: `permissions.sql.tables` declares the three index tables for the kernel's user purge (byte5ai/idaria ADR 0426, byte5ai/idaria#2681). None holds a person key (`agent_id`, `page_id`), so all three are `person: none`; the purge preview lists them as declared instead of undeclared. Page text in `notion_chunks.content` may name people; the purge does not search prose.
- Changed: `compat.core` and the exact `@idaria/plugin-api` devDependency move to 1.137.0 (core v0.305.0), the first that reads the declaration.

- Changed: builds against `@idaria/plugin-api` 1.120.0 from npm (exact devDependency, ADR 0405); replaces the hand-written type stub. `npm run package` fails if that version and the `compat.core` lower bound differ.
- Changed: `compat.core` is now `>=1.120.0 <2.0`, so the next release installs only on idaria core v0.271.1 or newer. idaria.byte5.net runs v0.267, so publish to the Hub only after its next deploy.
- Changed: the `package.json` inside the ZIP no longer carries `devDependencies` or `scripts` (ADR 0405 §7).

## 0.4.1

- Every tool parameter now carries a `.describe()` text (`query`, `top_k`,
  `page_id`, `max_pages`), so the model sees them in the JSON schema; the
  parameter descriptions in the manifest use the same wording.
- `notion_semantic_search` states the hit contract: one hit per passage
  (size-based chunk) with `pageId`, `url`, `snippet` (cut at 600 characters)
  and `score`, and results only as fresh as the last reindex. `reindex_notion`
  says why it is expensive and that a call during a running reindex waits for
  that run, whose `max_pages` then applies instead of the caller's.
- Tools, names, inputs and behaviour are unchanged. New test: every parameter
  of every registered tool has a description.

## 0.4.0

<!-- rebrand-keep:start -->
### Product rename omadia -> idaria

- The plugin id is now `@idaria/integration-notion` (was `@omadia/integration-notion`). Hard cut, no alias for the old id.
- `permissions.sql.ledger` is `plg_idaria_integration_notion_migrations` (was `plg_omadia_integration_notion_migrations`; the kernel requires `plg_<folded id>_`). The plugin has no migration files and its three tables (`notion_pages`, `notion_chunks`, `notion_index_meta`) do not carry the brand, so no table is renamed.
- Memory scope is `integration:@idaria/integration-notion:*` (was `integration:@omadia/integration-notion:*`).
- `agent_id` in the three tables holds `ctx.agentId`, i.e. the installed plugin id: existing rows carry `@omadia/integration-notion` and must become `@idaria/integration-notion` (one-time instance migration).
- The local type stub is `types/idaria-plugin-api.d.ts` (declares `@idaria/plugin-api`); bundler externals are `@idaria/plugin-api` and `@idaria/channel-sdk`.
<!-- rebrand-keep:end -->
- Unchanged: tools, services, setup fields, behaviour.

## 0.3.0 — declared graphPool, SQL permission (#4)

- `graphPool@1` is declared under `optional_requires:`. Before, `activate()`
  asked for the undeclared service, which the kernel's service gate refuses
  with `ServiceNotDeclaredError`.
- `permissions.sql` (ledger `plg_idaria_integration_notion_migrations`, no
  kernel-run migrations) declares the plugin's own tables `notion_pages`,
  `notion_chunks` and `notion_index_meta`. The operator must grant it before
  the kernel hands over the pool (C7, ADR-0050).
- Without the grant, without a pool, or on a database without the pgvector
  extension (`PgVectorUnavailableError`, code `NO_PGVECTOR`), activation falls
  back to the sharded memory store with one log line that names the reason
  (`src/storeSelection.ts`). Any other schema-setup failure (a database error,
  a table-guard refusal) still fails activation, so the kernel retries.
- `CREATE EXTENSION vector` is gone: the kernel's migrations own the
  extension. The store checks `pg_extension` and falls back if it is missing.
- Tests (`npm test`): store selection with a granted pool, the kernel's
  refusals (`SqlPermissionError`, `ServiceNotDeclaredError`), no pool, a
  missing extension, that no statement creates the extension or a table other
  than the plugin's own three, and `activate()` with and without the grant.

## 0.2.0 (unreleased) — spec 2042 plugin boundary

Requires idaria core `>=1.78.0 <2.0`.

- Kind stays `integration`. The `prompt_partial` persona skill
  (`skills/notion-expert.md`) is gone; its tool knowledge moved into the tool
  descriptions and `playbook.when_to_use`, its role became two inactive
  `agent_templates` (en, de).
- Tools are registered via `ctx.tools.register` + `{ close }`
  (`src/registerTools.ts`); `activate()` no longer returns a `toolkit`. Tool
  names are unchanged.
- Removed the `llm:` preferences. The memory permission stays: it backs the
  technical vector index, not a conversation memory.
- Local `PluginContext` stub gained `tools.register`.
- `reindex_notion` stays `side_effects: write` (writes the plugin's own index);
  the other tools are `read`.
