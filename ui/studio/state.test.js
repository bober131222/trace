import test from 'node:test';
import assert from 'node:assert/strict';
import { additions, compare, connect, demo, same, title } from './src/state.js';
import { baselineFor, fromReport, toExpected } from './src/trace.js';
import example from './example.json' with { type: 'json' };

const signupMail = connect('signup', 'mail');
const suggestion={
  nodes:[{id:'q',kind:'queue',name:'enqueue',file:'queue/jobs.ts'}],
  edges:[connect('signup','q'),connect('q','mail')],
  removeEdges:[signupMail]
};
const node = (id) => ({ id, name: id, file: id + '.ts', start: 1, kind: 'function' });
const call = (from, to) => ({ from, to, kind: 'call', resolution: 'resolved' });

test('adding a queue changes the draft and replaces only the selected direct call', () => {
  const before = structuredClone(demo);
  const graph = additions(demo,suggestion);
  assert.deepEqual(demo, before);
  const queue = graph.nodes.find((n) => n.kind === 'queue');
  assert.equal(queue.name, 'enqueue');
  assert.equal(graph.nodes.length, demo.nodes.length + 1);
  assert.deepEqual(graph.edges, [
    ...demo.edges.filter((e) => !same(e, signupMail)),
    connect('signup', queue.id),
    connect(queue.id, 'mail'),
  ]);
  assert.equal(new Set(graph.nodes.map((n) => n.x + ',' + n.y)).size, graph.nodes.length);
  assert.throws(() => additions(graph, suggestion), /связь/);

  const { expectedEdges } = toExpected(graph.nodes, graph.edges);
  const enqueue = { file: 'queue/jobs.ts', symbol: 'enqueue' };
  assert.deepEqual(expectedEdges.slice(-2), [
    { kind: 'call', from: { file: 'services/signup.ts', symbol: 'signup' }, to: enqueue },
    { kind: 'call', from: enqueue, to: { file: 'services/mail.ts', symbol: 'sendEmail' } },
  ]);
  const difference = compare(graph, demo);
  assert.equal(difference.filter((e) => e.state === 'matched').length, 3);
  assert.deepEqual(
    difference.filter((e) => e.state === 'extra').map((e) => connect(e.from.id, e.to.id)),
    [signupMail],
  );
  // The new queue has no matching symbol in the original snapshot.
  assert.equal(difference.filter((e) => e.state === 'unknown').length, 2);
});

test('proposed additions are deduplicated and never replace existing nodes', () => {
  const queue = { id: 'q', name: 'queueJob', kind: 'queue', file: 'jobs.ts' };
  const next = connect('signup', queue.id);
  const result = additions(demo, { nodes: [queue], edges: [next, next, signupMail] });
  assert.deepEqual(result.edges, [...demo.edges, next]);
  assert.equal(result.nodes.length, demo.nodes.length + 1);
  assert.throws(() => additions(result, { nodes: [queue], edges: [] }), /идентификатор/);
});

test('a stale draft cannot add links to a removed source or target', () => {
  const before = structuredClone(demo);
  const queue = { id: 'q', name: 'queueJob', kind: 'queue', file: 'jobs.ts' };
  for (const edge of [connect('q', 'deleted'), connect('deleted', 'q')]) {
    assert.throws(() => additions(demo, { nodes: [queue], edges: [connect('mail', 'q'), edge] }), /узел/);
  }
  assert.deepEqual(demo, before);
});

test('an agent can replace only an existing directed link with both endpoints', () => {
  assert.throws(() => additions(demo, {...suggestion,removeEdges:[connect('mail', 'signup')]}), /связь/i);
  for (const missing of ['signup', 'mail']) {
    const graph = { ...demo, nodes: demo.nodes.filter((n) => n.id !== missing) };
    assert.throws(() => additions(graph, suggestion), /узел/i);
  }
});

test('imports the bundled TRACE report and exports the original anonymous test symbol', () => {
  const graph = fromReport(example);
  assert.deepEqual(fromReport({ report: example }), graph);
  assert.equal(graph.partial, true);
  assert.equal(graph.nodes.length, 4);
  const testNode = graph.nodes.find((n) => n.kind === 'test');
  assert.equal(title(testNode), 'Без имени');
  assert.equal(testNode.line, 3);
  const expected = toExpected(graph.nodes, graph.edges).expectedEdges;
  assert.equal(expected.length, 3);
  assert.deepEqual(
    expected.find((e) => e.from.file === 'entry.test.ts'),
    {
      kind: 'call',
      from: { file: 'entry.test.ts', symbol: '<anonymous>' },
      to: { file: 'entry.ts', symbol: 'charge' },
    },
  );
  assert.deepEqual(
    expected
      .filter((e) => e.from.symbol === 'charge')
      .map((e) => e.to.symbol)
      .sort(),
    ['cashback', 'decline'],
  );
  assert.ok(compare(graph, graph).every((e) => e.state === 'matched'));
});

test('only current and resolved links between visible nodes survive import', () => {
  const graph = fromReport({
    graph: {
      nodes: [
        node('a'),
        node('b'),
        { ...node('deleted'), state: 'removed' },
        { ...node('old'), after: null },
      ],
      edges: [
        call('a', 'b'),
        call('a', 'b'),
        { ...call('b', 'a'), state: 'removed' },
        { ...call('b', 'a'), resolution: 'unknown' },
        { ...call('b', 'a'), after: null },
        call('a', 'deleted'),
        call('b', 'old'),
        call('b', 'b'),
        call('b', null),
      ],
    },
  });
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    ['a', 'b'],
  );
  assert.deepEqual(graph.edges, [connect('a', 'b')]);
  assert.equal(graph.partial, true);
});

test('cyclic module imports keep their direction and have no symbol in expectedEdges', () => {
  const nodes = [node('a'), node('b')].map((n) => ({ ...n, kind: 'module' }));
  const edges = [call('a', 'b'), call('b', 'a')].map((e) => ({ ...e, kind: 'import' }));
  const graph = fromReport({ graph: { nodes, edges } });
  assert.equal(graph.partial, false);
  assert.deepEqual(toExpected(graph.nodes, [...graph.edges, graph.edges[0]]), {
    expectedEdges: [
      { kind: 'import', from: { file: 'a.ts' }, to: { file: 'b.ts' } },
      { kind: 'import', from: { file: 'b.ts' }, to: { file: 'a.ts' } },
    ],
  });
});

test('comparison follows file and symbol even when snapshot IDs differ', () => {
  const nodes = [node('a'), node('b')];
  const plan = { nodes, edges: [connect('a', 'b')] };
  const base = { nodes: nodes.map((n) => ({ ...n, id: n.id + '-other' })), edges: [] };
  assert.equal(compare(plan, base)[0].state, 'missing');
  assert.equal(compare(plan, { ...base, partial: true })[0].state, 'unknown');
  const actual = { ...base, edges: [connect('a-other', 'b-other')] };
  assert.equal(compare(plan, actual)[0].state, 'matched');
  const ambiguous = { ...actual, nodes: [...actual.nodes, { ...nodes[1], id: 'duplicate' }] };
  assert.equal(compare(plan, ambiguous)[0].state, 'unknown');
});

test('stale, truncated and incomplete snapshots do not imply a missing call', () => {
  const base = { nodes: [node('a'), node('b')], edges: [] };
  const plan = { ...base, edges: [connect('a', 'b')] };
  for (const metadata of [
    { truncated: true },
    { incomplete: true },
    { limitations: ['unknown'] },
    { nodes: [{ ...node('a'), hasMore: true }, node('b')] },
  ]) {
    const graph = fromReport({ graph: { ...base, ...metadata } });
    assert.equal(compare(plan, graph)[0].state, 'unknown');
  }
  assert.equal(fromReport({ run: { stale: true }, graph: base }).partial, true);
});

test('large imports mark the result partial and drop links to trimmed nodes', () => {
  const nodes = Array.from({ length: 64 }, (_, i) => node('f' + i));
  const edges = nodes.slice(1).map((n) => call('f0', n.id));
  const graph = fromReport({ graph: { nodes, edges } });
  assert.equal(graph.partial, true);
  assert.equal(graph.nodes.length, 60);
  assert.equal(graph.edges.length, 59);
  assert.equal(toExpected(graph.nodes, graph.edges).expectedEdges.length, 59);
});

test('dense imports remain exportable and missing links beyond the cap have unknown status', () => {
  const nodes = Array.from({ length: 11 }, (_, i) => node('f' + i));
  const edges = nodes.flatMap((a) => nodes.filter((b) => b !== a).map((b) => call(a.id, b.id)));
  const graph = fromReport({ graph: { nodes, edges } });
  assert.equal(graph.partial, true);
  assert.equal(graph.edges.length, 100);
  assert.equal(toExpected(graph.nodes, graph.edges).expectedEdges.length, 100);
  const unseen = edges.find((e) => !graph.edges.some((kept) => same(e, kept)));
  assert.equal(compare({ nodes, edges: [unseen] }, graph)[0].state, 'unknown');
  const atLimit = fromReport({ graph: { nodes, edges: edges.slice(0, 100) } });
  assert.equal(atLimit.partial, false);
  assert.equal(atLimit.edges.length, 100);
});

test('malformed reports, unsafe file paths, missing endpoints and oversized plans are rejected', () => {
  for (const input of [
    null,
    {},
    { graph: { nodes: [], edges: [] } },
    { graph: { ...example.graph, version: 99 } },
  ])
    assert.throws(() => fromReport(input));
  assert.throws(() => toExpected([node('a')], [connect('a', 'b')]), /отсутствующий/);
  assert.throws(() => toExpected([node('a'), node('a')], []), /идентификаторы/);
  for (const file of ['../foo.ts', 'path/../main.ts', '/tmp/app.ts', 'C:/app.ts', '']) {
    assert.throws(() => toExpected([{ ...node('a'), file }, node('b')], [connect('a', 'b')]), /путь/);
  }
  const nodes = Array.from({ length: 11 }, (_, i) => node('f' + i));
  const edges = nodes.flatMap((a) => nodes.filter((b) => b !== a).map((b) => connect(a.id, b.id)));
  assert.throws(() => toExpected(nodes, edges), /100/);
});

test('reloading a drawing preserves the plan while refreshing context identifiers', async () => {
  const { restore } = await import('./src/state.js');
  const raw = { ...demo, format: 'trace-studio-v1' };
  const restored = restore(raw);
  assert.notEqual(restored.nodes[0].id, demo.nodes[0].id);
  assert.deepEqual(toExpected(restored.nodes, restored.edges), toExpected(demo.nodes, demo.edges));
  assert.throws(() => restore({ ...raw, edges: [{ from: 'missing', to: 'signup' }] }));
});

test('signup rehearsal identifies and locates the remaining direct call', async () => {
  const { default: samples } = await import('./src/iterations.json', { with: { type: 'json' } });
  const graph = additions(demo,suggestion);
  const extra = compare(graph, samples[0]).filter((r) => r.state === 'extra');
  assert.equal(extra.length, 1);
  const { from, to } = extra[0];
  const line = samples[0].callSites[from.id + '>' + to.id];
  assert.equal(samples[0].files[from.file].split('\n')[line - 1].trim(), 'sendEmail(user.email)');
  assert.deepEqual(
    compare(graph, samples[1]).map((e) => e.state),
    Array(5).fill('matched'),
  );
});

test('model edits insert an intermediate step on the replaced route without moving unrelated branches', () => {
  const before = structuredClone(demo);
  const graph = additions(demo, {
    nodes: [{ id: 'q', kind: 'queue', name: 'enqueue', file: 'queue.ts' }],
    edges: [connect('signup', 'q'), connect('q', 'mail')],
    removeEdges: [signupMail],
  });
  const point = (key) => graph.nodes.find((n) => n.id === key);
  assert.ok(point('signup').x < point('q').x && point('q').x < point('mail').x);
  assert.equal(point('q').y, point('mail').y);
  assert.deepEqual(
    point('session'),
    before.nodes.find((n) => n.id === 'session'),
  );
  assert.deepEqual(demo, before);
});

test('mixed architecture plans compare both imports and function calls', () => {
  const modules = [node('a'), node('b')].map((n) => ({...n,kind:'module'}));
  const graph = {
    nodes: [...modules, node('first'), node('second')],
    edges: [{...call('a','b'),kind:'import'},call('first','second')],
  };
  const imports = fromReport({graph},'imports');
  const calls = fromReport({graph},'calls');
  const live = {plan:calls,imports,calls};
  const plan = {nodes:graph.nodes,edges:graph.edges};
  assert.deepEqual(compare(plan,baselineFor(plan,live)).map(e=>e.state),['matched','matched']);
  assert.equal(baselineFor(imports,live), imports);
  assert.equal(baselineFor(calls,live), calls);
});

test('Unconnected files occupy a grid below linked modules', () => {
  const nodes = Array.from({ length: 16 }, (_, i) => ({ ...node('file' + i), kind: 'module' }));
  const graph = fromReport({
    graph: { nodes, edges: [{ from: nodes[0].id, to: nodes[1].id, kind: 'import' }] },
  });
  const [a, b, ...rest] = graph.nodes;
  assert.equal(a.y, b.y);
  assert(a.x < b.x);
  assert(rest.every((n) => n.y > a.y + 88));
  assert.equal(new Set(rest.map((n) => n.x + ',' + n.y)).size, rest.length);
  assert(new Set(rest.map((n) => n.x)).size > 1);
});
