/**
 * Picks the vector store at activation: pgvector on the kernel's `graphPool`
 * when the administrator granted it, else the sharded memory store.
 *
 * `graphPool` is optional for this plugin (manifest `optional_requires:`).
 * The kernel answers `services.get('graphPool')` in one of three ways:
 *   - the borrowed pool, when `permissions.sql` is declared and granted;
 *   - a throw (`SqlPermissionError` `ungranted` without the administrator grant,
 *     `ServiceNotDeclaredError` on a kernel that does not read the declaration,
 *     `SharedPoolRefusedError`, …);
 *   - `undefined`, when no Postgres provider runs (filesystem instances).
 * Every "no" falls back to the memory store with one log line naming why, so
 * a missing grant never fails activation. The same holds when the pool is
 * there but the database has no pgvector extension. Any other schema-setup
 * failure (a transient database error, a statement the kernel's table guard
 * refuses) is rethrown: activation fails visibly and the kernel retries,
 * rather than silently indexing into the memory store.
 */

import type { Pool } from 'pg';

import type { MemoryAccessor } from '@idaria/plugin-api';

import { createPgVectorStore, PgVectorUnavailableError } from './pgVectorStore.js';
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

/** What the administrator or author can do about a refused `graphPool`. */
function refusalHint(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  const reason = (err as { reason?: unknown } | null)?.reason;
  if (name === 'SqlPermissionError' && reason === 'ungranted') {
    return 'the administrator grants permissions.sql to enable pgvector';
  }
  if (name === 'SqlPermissionError' && reason === 'undeclared') {
    return 'this kernel does not read the permissions.sql declaration; using the memory store';
  }
  if (name === 'ServiceNotDeclaredError') {
    return 'this kernel does not read the optional_requires declaration; using the memory store';
  }
  if (name === 'SharedPoolRefusedError') {
    return 'this kernel does not hand the shared pool to this plugin; using the memory store';
  }
  return 'using the memory store';
}

/** The granted pool, or undefined with the reason logged. Never throws. */
export function resolveGraphPool(input: StoreSelectionInput): Pool | undefined {
  try {
    const pool = input.services.get<Pool>('graphPool');
    if (!pool) input.log('vector store: no graphPool registered on this host');
    return pool ?? undefined;
  } catch (err) {
    input.log(`vector store: graphPool not available (${describeError(err)}); ${refusalHint(err)}`);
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
      if (!(err instanceof PgVectorUnavailableError)) throw err;
      input.log(`vector store: ${err.message}; falling back to memory`);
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
