import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { registerStudio } from '../src/studio.js';
import { type Graph } from '../src/graph.js';

test('Studio selects exact syntax spans, without adjacent or nested symbols', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trace-studio-spans-'));
  const app = Fastify();
  try {
    await promisify(execFile)('git', ['init', '-q', '--template=', root]);
    const file = 'orders.ts';
    const chosen = 'export function order(){ return 1 }';
    const adjacent = "export function adjacent(){ return 'HIDDEN_ONLY' }";
    const method = 'run(){ return 3 }';
    await writeFile(
      join(root, file),
      [
        "const emoji = '😊'; " + chosen + ' ' + adjacent,
        "function parent(){ function nested(){return 'NESTED_ONLY'} return nested() }",
        "const increment = () => 1, other = () => 'OTHER_ONLY';",
        'class Cart { ' + method + " hidden(){return 'METHOD_ONLY'} }",
        'function duplicate(){ return 1 }',
        'function duplicate(){ return 2 }',
      ].join('\r\n'),
    );
    await writeFile(join(root, 'broken.ts'), 'function broken(){');
    registerStudio(app, 'demo', ':memory:', root, new Uint8Array(32));
    const { graph, fingerprint } = (await app.inject('/api/studio/graph')).json<{
      graph: Graph;
      fingerprint: string;
    }>();
    const range = (name: string) => {
      const n = graph.nodes.find((n) => n.name === name)!;
      return { file: n.file, id: n.id, line: n.start, end: n.end };
    };
    const request = (...ranges: object[]) =>
      app.inject({
        method: 'POST',
        url: '/api/studio/context',
        payload: { projectId: 'demo', fingerprint, ranges },
      });
    const good = await request(range('order'), range('parent'), range('increment'), range('Cart.run'));
    expect(good.json().codes).toEqual([
      chosen,
      'function parent(){ /* … */ return nested() }',
      'increment = () => 1',
      method,
    ]);
    const explicit = await request(range('adjacent'), range('parent.nested'));
    expect(explicit.json().codes).toEqual([adjacent, "function nested(){return 'NESTED_ONLY'}"]);
    for (const invalid of [
      { file, line: 1, end: 1 },
      { ...range('order'), line: 2, end: 2 },
      { ...range('order'), file: 'broken.ts' },
      { ...range('order'), id: 'a'.repeat(64) },
      range('broken'),
      range('duplicate'),
      { file, line: 5, end: 5 },
    ]) {
      const bad = await request(range('adjacent'), invalid);
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain('HIDDEN_ONLY');
    }
    await writeFile(join(root, file), adjacent);
    expect((await request(range('order'))).statusCode).toBe(409);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
