import { z } from 'zod';
import type { Client } from './client.js';
import type { EmbeddingClient, IndexResult } from './indexer.js';
import type { SearchHit, VectorStore } from './vectorStore.js';

/**
 * Toolkit = capability → executable handler with a Zod input schema.
 * Each entry mirrors 1:1 a capability in manifest.yaml. `registerTools.ts`
 * registers them via `ctx.tools.register`; this package builds no model client
 * and runs no tool loop of its own.
 */

export interface ToolkitOptions {
  client: Client;
  embedder: EmbeddingClient;
  store: VectorStore;
  /** Locked, in-flight-coalescing reindex provided by the plugin so the tool
   *  and the cron can never write the index concurrently. */
  reindex: (maxPages?: number) => Promise<IndexResult>;
  log: (...args: unknown[]) => void;
}

export interface ToolDescriptor<I, O> {
  readonly id: string;
  readonly description: string;
  readonly input: z.ZodType<I>;
  run(input: I): Promise<O>;
}

export interface Toolkit {
  readonly tools: readonly ToolDescriptor<unknown, unknown>[];
  close(): Promise<void>;
}

const semanticSearchInput = z.object({
  query: z
    .string()
    .min(1)
    .max(1000)
    .describe(
      'Natural-language question or topic. Matched by meaning against the local embedding index, not by exact keywords, so phrase it the way the answer would be written.',
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Number of passages to return (1–20, default 6). Several hits can come from the same page.'),
});

const readPageInput = z.object({
  page_id: z
    .string()
    .min(1)
    .describe(
      'Notion page id (UUID, with or without dashes), e.g. the pageId of a notion_semantic_search hit. Not a URL.',
    ),
});

const reindexInput = z.object({
  max_pages: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe(
      'Upper bound on pages crawled in this run (1–1000). Without a value, the crawl_max_pages setting applies (default 200). A capped run indexes only part of a large workspace.',
    ),
});

export function createToolkit(opts: ToolkitOptions): Toolkit {
  const semanticSearch: ToolDescriptor<z.infer<typeof semanticSearchInput>, SearchHit[]> = {
    id: 'notion_semantic_search',
    description: [
      'Finds the most relevant passages in the indexed Notion workspace by embedding similarity. Start here for almost every Notion question: Notion\'s own API only searches titles, this search runs over a local embedding index and finds content by meaning.',
      'Each hit is one passage of a page (pages are split into chunks of roughly equal size; neighbouring chunks overlap, so two hits from one page can repeat some text) and carries pageId, url, snippet (the passage text, cut at 600 characters) and score (cosine similarity, higher is closer); one page can yield several hits. The index stores only content and page id (no title); call read_notion_page with the pageId when you need the title or the full page.',
      'Results are only as fresh as the last reindex (the cron job, every 6 hours by default): edits made in Notion since then are not visible here, read_notion_page reads live.',
      'Cite the page url so the user can open the source. If nothing useful comes back, say so plainly and consider whether the index is empty or stale (then reindex_notion). You only see pages that were shared with the integration in Notion; a missing page is often a missing share.',
    ].join(' '),
    input: semanticSearchInput,
    async run({ query, top_k }) {
      opts.log('tool:notion_semantic_search', { query, top_k });
      const queryEmbedding = await opts.embedder.embed(query);
      return opts.store.search(queryEmbedding, top_k ?? 6);
    },
  };

  const readPage: ToolDescriptor<
    z.infer<typeof readPageInput>,
    { pageId: string; markdown: string; truncated: boolean }
  > = {
    id: 'read_notion_page',
    description:
      'Loads the full content of a Notion page as Markdown (live from Notion). Use it to go deeper on a notion_semantic_search hit or when a page id is known; also the way to get a page title. Read-only: Notion pages cannot be created or edited with this plugin.',
    input: readPageInput,
    async run({ page_id }) {
      opts.log('tool:read_notion_page', { page_id });
      const { markdown, truncated } = await opts.client.pageMarkdown(page_id);
      return { pageId: page_id, markdown, truncated };
    },
  };

  const reindex: ToolDescriptor<z.infer<typeof reindexInput>, IndexResult> = {
    id: 'reindex_notion',
    description:
      'Crawls the workspace and updates the local embedding index incrementally (only changed or new pages are re-embedded). Expensive: it lists the shared pages against Notion\'s rate limit, then fetches every changed page and calls the embedding model once per passage. Use it only when the index is empty or stale (e.g. a freshly written page is missing), never unprompted on every question. The cron job normally keeps the index fresh. If a run is already in progress, the call waits for that run and returns its result; your max_pages does not apply to that run. Changes only the plugin\'s own index, never Notion.',
    input: reindexInput,
    async run({ max_pages }) {
      opts.log('tool:reindex_notion', { max_pages });
      return opts.reindex(max_pages);
    },
  };

  // Dynamic setup-options provider (idaria post-install picker): returns the
  // top-level Notion pages the integration can see, as selectable roots for
  // `notion_root_ids`. Tagged via the manifest field's `options_provider`.
  const listRootsInput = z.object({}).passthrough();
  const listRoots: ToolDescriptor<
    z.infer<typeof listRootsInput>,
    Array<{ value: string; label: string; group?: string }>
  > = {
    id: 'list_notion_roots',
    description:
      'Lists the top-level Notion pages that can be selected as index roots. Used by the setup picker; returns [{value,label,group}].',
    input: listRootsInput,
    async run() {
      opts.log('tool:list_notion_roots');
      const { pages } = await opts.client.listAllPages({ maxPages: 500 });
      return pages
        .filter((p) => p.parent?.type === 'workspace')
        .map((p) => ({ value: p.id, label: p.title, group: 'Page' }));
    },
  };

  const tools = [
    semanticSearch,
    readPage,
    reindex,
    listRoots,
  ] as unknown as readonly ToolDescriptor<unknown, unknown>[];

  return {
    tools,
    async close() {
      await opts.client.dispose();
    },
  };
}
