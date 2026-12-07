import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { PluginContext } from '@idaria/plugin-api';

import { registerToolkit } from '../src/registerTools.js';
import { createToolkit, type ToolkitOptions } from '../src/toolkit.js';

interface RegisteredSpec {
  name: string;
  input_schema: { properties: Record<string, { description?: unknown }> };
}

function registeredSpecs(): RegisteredSpec[] {
  const specs: RegisteredSpec[] = [];
  const ctx = {
    tools: {
      register: (spec: RegisteredSpec) => {
        specs.push(spec);
        return () => {};
      },
    },
  } as unknown as PluginContext;
  const toolkit = createToolkit({ log: () => {} } as unknown as ToolkitOptions);
  registerToolkit(ctx, toolkit);
  return specs;
}

describe('tool input schemas', () => {
  it('describe every parameter the model sees', () => {
    const specs = registeredSpecs();
    assert.ok(specs.length > 0);
    for (const spec of specs) {
      for (const [param, schema] of Object.entries(spec.input_schema.properties)) {
        assert.equal(typeof schema.description, 'string', `${spec.name}.${param} has no description`);
        assert.ok((schema.description as string).length > 0, `${spec.name}.${param} has an empty description`);
      }
    }
  });

  it('carry the parameters of the search, read and reindex tools', () => {
    const byName = new Map(registeredSpecs().map((s) => [s.name, Object.keys(s.input_schema.properties)]));
    assert.deepEqual(byName.get('notion_semantic_search'), ['query', 'top_k']);
    assert.deepEqual(byName.get('read_notion_page'), ['page_id']);
    assert.deepEqual(byName.get('reindex_notion'), ['max_pages']);
  });
});
