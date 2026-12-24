import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, demo } from './src/state.js';
import { contextKey, locationFor, optionFor, previousTurns } from './src/decisions.js';
import { overview, position } from './src/overview.js';
import iterations from './src/iterations.json' with { type: 'json' };

test('A file in a wide directory can be reached without ever losing a sibling', () => {
  const paths = Array.from({ length: 1000 }, (_, i) => 'src/domain/unit' + i + '.ts');
  function traverse(files) {
    const { groups } = overview(files, []);
    assert(groups.length <= 9);
    return groups.flatMap(({ paths }) => {
      if (paths.length === 1) return paths;
      assert(paths.length < files.length);
      return traverse(paths);
    });
  }
  assert.deepEqual(traverse(paths).sort(), [...paths].sort());
});

test('Collapsed arrows keep their direction, cycles and counts at phone and desktop sizes', () => {
  const file = (n) => ({ file: 'src/' + n + '.ts' });
  const edges = [
    [0, 1],
    [0, 1],
    [1, 0],
    [1, 2],
    [0, 2],
    [1, 1],
    [1, null],
  ].map(([from, to], i) => ({
    from: file(from),
    to: to == null ? undefined : file(to),
    kind: i === 4 ? 'import' : 'call',
  }));
  const files = Array.from({ length: 9 }, (_, i) => file(i).file);
  const graph = overview(files, edges);
  assert.deepEqual(
    graph.routes.map((e) => e.count),
    [2, 1, 1, 1],
  );
  assert.equal(overview(files, edges, 'call').routes.length, 3);
  assert.equal(overview(files, edges, 'import').routes.length, 1);
  for (const size of [244, 320, 393, 640, 768, 1280]) {
    const { groups, routes, width, height, box } = position(graph, size);
    assert(width <= size);
    for (const g of groups) assert(g.x >= 0 && g.x + box <= width && g.y >= 0 && g.y + 55 <= height);
    for (const path of routes) assert(!/NaN|undefined/.test(path.d));
  }
});

test('A comparison does not mutate its base. Matching a link requires unique declarations', () => {
  const original = structuredClone(demo);
  const option = optionFor(demo, {
    nodes: [{ id: 'jobs', kind: 'queue', name: 'enqueue', file: 'queue/jobs.ts' }],
    edges: [
      { from: 'signup', to: 'jobs' },
      { from: 'jobs', to: 'mail' },
    ],
    removeEdges: [{ from: 'signup', to: 'mail' }],
  });
  assert.equal(option.added.length, 2);
  assert.deepEqual(option.fresh, ['jobs']);
  assert.deepEqual(demo, original);
  assert.equal(optionFor(demo, { nodes: [], edges: [] }), null);
  const source = structuredClone(iterations[0]);
  const extras = () => compare(option.graph, source).filter((r) => r.state === 'extra');
  assert.equal(extras().length, 1);
  assert.equal(locationFor(source, extras()[0]).line, 9);
  assert.equal(locationFor({ ...source, live: true }, extras()[0], 'changed'), null);
  source.nodes.push({ ...extras()[0].from, id: 'duplicate' });
  assert.equal(extras().length, 0);
  assert(compare(option.graph, source).some((r) => r.state === 'unknown'));
});

test('Reusing history requires identical context and sends at most two bounded answers', () => {
  const scope = {
    focus: { from: 'a', to: 'b' },
    nodes: [{ id: 'a' }, { id: 'b' }],
    role: 'review',
    include: true,
    fingerprint: 'v1',
  };
  const key = contextKey(scope);
  const turns = ['one', 'two', 'three'].map((q) => ({ question: q, key, message: 'x'.repeat(800) }));
  for (const change of [
    { focus: { from: 'b', to: 'a' } },
    { nodes: [{ id: 'a' }] },
    { role: 'other' },
    { include: false },
    { fingerprint: 'v2' },
  ])
    assert.deepEqual(previousTurns(turns, contextKey({ ...scope, ...change })), []);
  const recent = previousTurns(turns, key);
  assert.deepEqual(
    recent.map((t) => t.question),
    ['two', 'three'],
  );
  assert.equal(recent[0].answer.length, 700);
});

test('A collapsed folder exposes internal dependencies before drilling down', () => {
  const paths = ['Config/game.ini', ...Array.from({ length: 10 }, (_, i) => 'Source/' + i + '.cpp')];
  const edges = [{ from: { file: paths[1] }, to: { file: paths[2] }, kind: 'import' }];
  const graph = overview(paths, edges);
  assert.equal(graph.routes.length, 0);
  assert.equal(graph.groups.find((g) => g.label === 'Source/').internal, 1);
  assert.equal(
    overview(paths, edges, 'call').groups.some((g) => g.internal),
    false,
  );
});
