import { expect, test } from 'vitest';
import type { Graph, GraphEdge, GraphNode } from '../src/graph.js';
import { impact } from '../src/impact.js';

function node(id: string, start = 1, digest = id): GraphNode {
  return { id, file: id + '.ts', name: id, kind: 'function', start, end: start + 5, digest };
}

function call(from: string, to: string, line = 2): GraphEdge {
  const id = from + '-' + to;
  return { id, from, to, file: from + '.ts', line, kind: 'call', resolution: 'resolved', digest: id };
}

function graph(nodes: GraphNode[], edges: GraphEdge[] = []): Graph {
  return { version: 1, nodes, edges, incomplete: false, limitations: [] };
}

const base = graph(
  [node('controller'), node('service'), node('db'), node('unrelated')],
  [call('controller', 'service'), call('service', 'db')],
);
const bypass = graph(
  [node('controller', 2, 'edited'), ...base.nodes.slice(1)],
  [call('controller', 'service', 3), call('controller', 'db', 4), call('service', 'db')],
);

test('new call preserves exact source and adjacent service without inferring execution', () => {
  const result = impact(base, bypass);
  expect(result).toMatchObject({
    source: 'static',
    context: 'potential',
    execution: 'unknown',
    incomplete: false,
  });
  expect(result.nodes.map((n) => [n.name, n.state]).sort()).toEqual([
    ['controller', 'changed'],
    ['db', 'context'],
    ['service', 'context'],
  ]);
  expect(
    result.edges.map((e) => [e.id, e.state, e.before?.line ?? null, e.after?.line ?? null]).sort(),
  ).toEqual([
    ['controller-db', 'added', null, 4],
    ['controller-service', 'context', 2, 3],
    ['service-db', 'context', 2, 2],
  ]);
  const direct = result.edges.find((e) => e.id === 'controller-db');
  expect(direct).toMatchObject({
    file: 'controller.ts',
    line: 4,
    from: 'controller',
    to: 'db',
    kind: 'call',
  });
});

test('removed edges and symbols retain old paths and lines; a rename is not inferred', () => {
  const previous = graph([node('old', 12), node('caller')], [call('caller', 'old', 5)]);
  const current = graph([node('new', 14, 'old'), node('caller')], [call('caller', 'new', 6)]);
  const result = impact(previous, current);
  expect(result.nodes.find((n) => n.id === 'old')).toMatchObject({
    state: 'removed',
    before: { file: 'old.ts', start: 12 },
    after: null,
  });
  expect(result.nodes.find((n) => n.id === 'new')).toMatchObject({ state: 'added', before: null });
  expect(result.edges.find((e) => e.id === 'caller-old')).toMatchObject({
    state: 'removed',
    before: { file: 'caller.ts', line: 5 },
    after: null,
  });
  expect(impact(bypass, base).edges.find((e) => e.id === 'controller-db')?.state).toBe('removed');
});

test('shifting lines alone is not a change and the chosen baseline matters', () => {
  expect(impact(base, base)).toMatchObject({ nodes: [], edges: [], truncated: false });
  const shifted = graph(
    base.nodes.map((n) => node(n.id, n.start + 1)),
    base.edges.map((e) => ({ ...e, line: e.line + 1 })),
  );
  expect(impact(base, shifted)).toMatchObject({ nodes: [], edges: [] });
  const previous = graph([...bypass.nodes, node('isolated')], bypass.edges);
  expect(impact(bypass, previous).nodes.map((n) => n.id)).toEqual(['isolated']);
  expect(impact(base, previous).nodes.map((n) => n.id)).toContain('controller');
});

test('cycles terminate; depth and node limits mark missing context without dangling links', () => {
  const cycle = graph(
    ['a', 'b', 'c', 'd'].map((id) => node(id)),
    [call('a', 'b'), call('b', 'c'), call('c', 'd'), call('d', 'a')],
  );
  const nearby = impact(cycle, cycle, { focus: 'a' });
  expect(nearby.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'd']);
  expect(nearby).toMatchObject({ incomplete: true, truncated: true });
  expect(nearby.nodes.find((n) => n.id === 'b')?.hasMore).toBe(true);
  expect(nearby.nodes.find((n) => n.id === 'd')?.relations).toContain('dependent');
  const all = impact(cycle, cycle, { focus: 'a', depth: 8 });
  expect(all.nodes).toHaveLength(4);
  expect(all.edges).toHaveLength(4);
  expect(all.incomplete).toBe(false);
  const clipped = impact(cycle, cycle, { focus: 'c', depth: 8, limit: 2 });
  expect(clipped.nodes[0].id).toBe('c');
  expect(clipped.nodes).toHaveLength(2);
  expect(clipped.incomplete).toBe(true);
  const ids = new Set(clipped.nodes.map((n) => n.id));
  expect(clipped.edges.every((e) => ids.has(e.from) && (!e.to || ids.has(e.to)))).toBe(true);
  expect(impact(cycle, cycle, { focus: 'a', depth: 0 }).nodes.map((n) => n.id)).toEqual(['a']);
});

test('changed call arguments, unresolved targets and parser limitations remain distinguishable', () => {
  const unknown: GraphEdge = { ...call('controller', 'dynamic', 8), to: null, resolution: 'unknown' };
  const edit = graph(base.nodes, [{ ...base.edges[0], digest: 'new expression' }, base.edges[1], unknown]);
  edit.incomplete = true;
  edit.limitations.push('unknown_target');
  const result = impact(base, edit);
  expect(result.edges.find((e) => e.id === base.edges[0].id)?.state).toBe('changed');
  expect(result.edges.find((e) => e.id === unknown.id)).toMatchObject({
    state: 'added',
    to: null,
    resolution: 'unknown',
  });
  expect(result.incomplete).toBe(true);
  expect(result.limitations).toContain('unknown_target');
});

test('bad focus and invalid traversal bounds fail explicitly', () => {
  for (const options of [{ focus: 'missing' }, { depth: -1 }, { limit: 0 }, { limit: NaN }, { depth: 1.5 }]) {
    expect(() => impact(base, bypass, options)).toThrow();
  }
});

test('parallel calls obey the edge budget and a new call has priority over unchanged links', () => {
  const calls = Array.from({ length: 10 }, (_, n) => ({
    ...call('controller', 'service', n + 1),
    id: 'existing-' + n,
  }));
  const nodes = [node('controller'), node('service')];
  const old = graph(nodes, calls);
  const added = { ...call('controller', 'service', 15), id: 'new' };
  const current = graph(nodes, [...calls, added]);
  const result = impact(old, current, { limit: 2 });
  expect(result).toMatchObject({ truncated: true, incomplete: true, limitations: ['edge_limit'] });
  expect(result.edges).toHaveLength(result.edgeLimit);
  expect(result.edges[0]).toMatchObject({ id: added.id, state: 'added', line: 15 });
  expect(result.nodes.every((n) => n.hasMore)).toBe(true);
  expect(impact(old, graph(nodes, [...current.edges].reverse()), { limit: 2 })).toEqual(result);
});

test('real TypeScript snapshots show the controller bypass at the exact call site', async () => {
  const { buildGraph } = await import('../src/graph.js');
  const files = {
    'controller.ts': "import { submit } from './service.js';\nexport function controller() {\n  submit();\n}",
    'service.ts': "import { save } from './db.js';\nexport function submit() { save(); }",
    'db.ts': 'export function save() {}',
  };
  const old = buildGraph(files);
  const current = buildGraph({
    ...files,
    'controller.ts':
      "import { submit } from './service.js';\nimport { save } from './db.js';\nexport function controller() {\n  submit();\n  save();\n}",
  });
  const result = impact(old, current);
  const names = new Map(result.nodes.map((n) => [n.id, n.name]));
  const calls = result.edges
    .filter((e) => e.kind === 'call')
    .map((e) => [
      names.get(e.from),
      names.get(e.to!),
      e.state,
      e.file,
      e.before?.line ?? null,
      e.after?.line ?? null,
    ])
    .sort();
  expect(calls).toEqual([
    ['controller', 'save', 'added', 'controller.ts', null, 5],
    ['controller', 'submit', 'context', 'controller.ts', 3, 4],
    ['submit', 'save', 'context', 'service.ts', 2, 2],
  ]);
});

test('inserting a first call and editing a later one preserve the intervening call', () => {
  const calls = (args: string[]) =>
    graph(
      [node('caller'), node('service')],
      args.map((digest, index) => ({
        ...call('caller', 'service', index + 2),
        id: 'slot-' + index,
        digest,
      })),
    );
  const old = calls(['a', 'b']);
  const inserted = calls(['new', 'a', 'b']);
  const result = impact(old, inserted);
  expect(result.edges.filter((e) => e.state !== 'context')).toMatchObject([
    { state: 'added', line: 2, digest: 'new' },
  ]);
  expect(new Set(result.edges.map((e) => e.id)).size).toBe(3);
  const mixed = impact(inserted, calls(['a', 'modified']));
  expect(mixed.edges.find((e) => e.state === 'removed')?.before).toMatchObject({ line: 2, digest: 'new' });
  expect(mixed.edges.find((e) => e.state === 'context')).toMatchObject({
    before: { line: 3, digest: 'a' },
    after: { line: 2, digest: 'a' },
  });
  expect(mixed.edges.find((e) => e.state === 'changed')).toMatchObject({
    before: { line: 4, digest: 'b' },
    after: { line: 3, digest: 'modified' },
  });
});
