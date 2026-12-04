import { describe, expect, it } from 'vitest';
import { buildRouter } from '../../src/server/http/routes.js';
import spec from '../../src/server/openapi.json' with { type: 'json' };

type Spec = { paths: Record<string, Record<string, { parameters?: { $ref?: string; name?: string }[] }>> };
const paths = (spec as unknown as Spec).paths;

describe('OpenAPI spec', () => {
  it('is OpenAPI 3.1', () => {
    expect(spec.openapi).toBe('3.1.0');
  });

  it('documents every route the server exposes, and nothing else', () => {
    const fromRouter = buildRouter()
      .list()
      .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, '{$1}')}`)
      .sort();
    const fromSpec = Object.entries(paths)
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`))
      .sort();
    expect(fromSpec).toEqual(fromRouter);
  });

  it('requires the Idempotency-Key header on every POST', () => {
    for (const [path, ops] of Object.entries(paths)) {
      if (!ops.post) continue;
      const refs = (ops.post.parameters ?? []).map((p) => p.$ref);
      expect(refs, path).toContain('#/components/parameters/IdempotencyKey');
    }
  });

  it('has no dangling $ref', () => {
    const text = JSON.stringify(spec);
    for (const m of text.matchAll(/"\$ref":"#\/([^"]+)"/g)) {
      let node: unknown = spec;
      for (const part of m[1]!.split('/')) node = (node as Record<string, unknown>)[part];
      expect(node, m[1]).toBeDefined();
    }
  });
});
