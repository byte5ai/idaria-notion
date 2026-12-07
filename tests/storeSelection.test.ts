import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MemoryAccessor, MemoryEntryInfo, PluginContext } from '@idaria/plugin-api';

import { activate } from '../src/plugin.js';
import { selectVectorStore, type StoreSelectionInput } from '../src/storeSelection.js';

const OWN_TABLES = new Set(['notion_pages', 'notion_chunks', 'notion_index_meta']);

/** Minimal `pg.Pool` stand-in: records every statement, answers the few the store reads. */
function fakePool(opts: { hasVector?: boolean; failOn?: RegExp } = {}) {
  const statements: string[] = [];
  const pool = {
    async query(text: string): Promise<{ rows: unknown[] }> {
      statements.push(text);
      if (opts.failOn?.test(text)) throw kernelError('Error', 'connection terminated unexpectedly');
      if (/FROM pg_extension/.test(text)) {
        return { rows: opts.hasVector === false ? [] : [{ extname: 'vector' }] };
      }
      if (/count\(\*\)/.test(text)) return { rows: [{ c: 0 }] };
      return { rows: [] };
    },
  };
  return { pool, statements };
}

function fakeMemory(): MemoryAccessor {
  const files = new Map<string, string>();
  return {
    async readFile(p) {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT ${p}`);
      return v;
    },
    async writeFile(p, c) {
      files.set(p, c);
    },
    async createFile(p, c) {
      files.set(p, c);
    },
    async delete(p) {
      files.delete(p);
    },
    async list(): Promise<readonly MemoryEntryInfo[]> {
      return [];
    },
    async exists(p) {
      return files.has(p);
    },
  };
}

/** Errors in the shape the kernel throws (`@idaria/plugin-api`), matched by name only. */
function kernelError(name: string, message: string, reason?: string): Error {
  const err = Object.assign(new Error(message), reason === undefined ? {} : { reason });
  err.name = name;
  return err;
}

function input(get: (name: string) => unknown, opts: { withMemory?: boolean } = {}) {
  const memory = opts.withMemory === false ? undefined : fakeMemory();
  const logs: string[] = [];
  const value: StoreSelectionInput = {
    services: { get: <T>(name: string) => get(name) as T | undefined },
    memory,
    agentId: 'agent-1',
    model: 'test-model',
    log: (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    },
  };
  return { value, logs };
}

describe('selectVectorStore', () => {
  it('uses pgvector on a granted pool and never creates the extension', async () => {
    const { pool, statements } = fakePool();
    const { value } = input((n) => (n === 'graphPool' ? pool : undefined));
    const sel = await selectVectorStore(value);
    assert.equal(sel.backend, 'pgvector');
    assert.ok(statements.length > 0);
    for (const s of statements) assert.doesNotMatch(s, /CREATE\s+EXTENSION/i);
    const created = statements
      .map((s) => /CREATE\s+(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+\w+(?:\s+ON\s+(\w+))?/i.exec(s))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => m[1] ?? /EXISTS\s+(\w+)/i.exec(m[0])![1]!);
    assert.ok(created.length >= 3);
    for (const t of created) assert.ok(OWN_TABLES.has(t), `touches foreign table ${t}`);
  });

  for (const [name, reason] of [
    ['SqlPermissionError', 'ungranted'],
    ['ServiceNotDeclaredError', 'undeclared'],
    ['SharedPoolRefusedError', 'refused'],
  ] as const) {
    it(`falls back to memory when the kernel throws ${name}`, async () => {
      const { value, logs } = input(() => {
        throw kernelError(name, `graphPool ${reason}`, reason);
      });
      const sel = await selectVectorStore(value);
      assert.equal(sel.backend, 'memory');
      assert.ok(logs.some((l) => l.includes(name)), 'logs the refusal');
      const grantHint = logs.some((l) => l.includes('operator grants permissions.sql'));
      assert.equal(grantHint, name === 'SqlPermissionError', 'grant hint only for an ungranted pool');
    });
  }

  it('falls back to memory when no pool is registered', async () => {
    const { value, logs } = input(() => undefined);
    const sel = await selectVectorStore(value);
    assert.equal(sel.backend, 'memory');
    assert.ok(logs.some((l) => l.includes('no graphPool')));
  });

  it('falls back to memory when the pgvector extension is missing', async () => {
    const { pool, statements } = fakePool({ hasVector: false });
    const { value, logs } = input((n) => (n === 'graphPool' ? pool : undefined));
    const sel = await selectVectorStore(value);
    assert.equal(sel.backend, 'memory');
    assert.ok(logs.some((l) => l.includes('pgvector extension is not installed')));
    assert.ok(!statements.some((s) => /CREATE TABLE/i.test(s)), 'no tables without the extension');
  });

  it('rethrows a database error during schema setup instead of falling back', async () => {
    const { pool } = fakePool({ failOn: /CREATE TABLE/ });
    const { value } = input((n) => (n === 'graphPool' ? pool : undefined));
    await assert.rejects(selectVectorStore(value), /connection terminated/);
  });

  it('rethrows a table-guard refusal instead of falling back', async () => {
    const pool = {
      async query(): Promise<never> {
        throw kernelError('SqlTableRefusedError', 'statement names a kernel relation');
      },
    };
    const { value } = input((n) => (n === 'graphPool' ? pool : undefined));
    await assert.rejects(selectVectorStore(value), { name: 'SqlTableRefusedError' });
  });

  it('throws when neither a pool nor memory is available', async () => {
    const { value } = input(() => undefined, { withMemory: false });
    await assert.rejects(selectVectorStore(value), /no vector store available/);
  });
});

/** A `PluginContext` with just enough for `activate()`: ping, embedder, jobs, tools. */
function fakeContext(getService: (name: string) => unknown) {
  const logs: string[] = [];
  const disposed: string[] = [];
  const ctx: PluginContext = {
    agentId: 'agent-1',
    secrets: {
      get: async () => 'secret_test',
      require: async () => 'secret_test',
      keys: async () => ['notion_api_token'],
    },
    config: {
      get: () => undefined,
      require: () => {
        throw new Error('unexpected config.require');
      },
    },
    services: {
      get: <T>(name: string) => {
        if (name === 'embeddingClient') return { embed: async () => [0.1, 0.2] } as T;
        return getService(name) as T | undefined;
      },
      getOptional: () => undefined,
      has: () => true,
      provide: () => () => undefined,
      replace: () => () => undefined,
    },
    http: {
      fetch: async () =>
        new Response(JSON.stringify({ object: 'user', id: 'bot' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
    memory: fakeMemory(),
    jobs: { register: () => () => disposed.push('job') },
    status: { report: () => undefined, clear: () => undefined },
    tools: {
      register: () => () => disposed.push('tool'),
      registerHandler: () => () => disposed.push('tool'),
    },
    log: (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    },
  };
  return { ctx, logs };
}

describe('activate', () => {
  it('activates on the granted pool (pgvector)', async () => {
    const { pool } = fakePool();
    const { ctx, logs } = fakeContext((n) => (n === 'graphPool' ? pool : undefined));
    const handle = await activate(ctx);
    assert.ok(logs.some((l) => l.includes('vector store: pgvector')));
    await handle.close();
  });

  it('activates without the SQL grant and falls back to memory', async () => {
    const { ctx, logs } = fakeContext((n) => {
      if (n === 'graphPool') throw kernelError('SqlPermissionError', "'graphPool' needs an operator grant", 'ungranted');
      return undefined;
    });
    const handle = await activate(ctx);
    assert.ok(logs.some((l) => l.includes('SqlPermissionError')));
    assert.ok(logs.some((l) => l.includes('vector store: sharded memory')));
    await handle.close();
  });

  it('fails activation when the database errors during CREATE TABLE', async () => {
    const { pool } = fakePool({ failOn: /CREATE TABLE/ });
    const { ctx } = fakeContext((n) => (n === 'graphPool' ? pool : undefined));
    await assert.rejects(activate(ctx), /connection terminated/);
  });
});
