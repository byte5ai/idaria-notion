/**
 * Picks the vector store at activation: pgvector on the kernel's `graphPool`
 * when the operator granted it, else the sharded memory store.
 *
 * `graphPool` is optional for this plugin (manifest `optional_requires:`).
 * The kernel answers `services.get('graphPool')` in one of three ways:
 *   - the borrowed pool, when `permissions.sql` is declared and granted;
 *   - a throw (`SqlPermissionError` `ungranted` without the operator grant,
 *     `ServiceNotDeclaredError` on a core that does not read the declaration,
 *     `SharedPoolRefusedError`, …);
 *   - `undefined`, when no Postgres provider runs (filesystem deployments).
 * Every "no" falls back to the memory store with one log line naming why, so
 * a missing grant never fails activation. The same holds when the pool is
 * there but the schema cannot be set up (no pgvector extension, a refused
 * statement): the memory store takes over.
 */

import type { Pool } from 'pg';

import type { MemoryAccessor } from '@omadia/plugin-api';

import { createPgVectorStore } from './pgVectorStore.js';
import { createVectorStore, type VectorStore } from './vectorStore.js';

export interface StoreSelectionInput {
  readonly services: { get<T>(name: string): T | undefined };
  readonly memory?: MemoryAccessor | undefined;
  readonly agentId: string;
  readonly model: string;
  readonly log: (...args: unknown[]) => void;
}

export interface StoreSelection {
  readonly store: VectorStore;
  readonly backend: 'pgvector' | 'memory';
}

function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

/** The granted pool, or undefined with the reason logged. Never throws. */
export function resolveGraphPool(input: StoreSelectionInput): Pool | undefined {
  try {
    const pool = input.services.get<Pool>('graphPool');
    if (!pool) input.log('vector store: no graphPool registered on this host');
    return pool ?? undefined;
  } catch (err) {
    input.log(
      `vector store: graphPool not available (${describeError(err)}); the operator grants permissions.sql to enable pgvector`,
    );
    return undefined;
  }
}

export async function selectVectorStore(input: StoreSelectionInput): Promise<StoreSelection> {
  const pool = resolveGraphPool(input);
  if (pool) {
    const pgStore = createPgVectorStore({
      pool,
      agentId: input.agentId,
      model: input.model,
      log: input.log,
    });
    try {
      await pgStore.init();
      input.log('vector store: pgvector (graphPool)');
      return { store: pgStore, backend: 'pgvector' };
    } catch (err) {
      input.log(`vector store: pgvector setup failed (${describeError(err)}); falling back to memory`);
    }
  }
  if (!input.memory) {
    throw new Error(
      'notion: no vector store available — need either a granted graphPool (Postgres) or ctx.memory (memoryStore@1)',
    );
  }
  input.log('vector store: sharded memory');
  return {
    store: createVectorStore({ memory: input.memory, model: input.model, log: input.log }),
    backend: 'memory',
  };
}
