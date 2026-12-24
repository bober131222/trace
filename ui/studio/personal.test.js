import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packet, readReply, usageTotal } from './src/personal.js';

const input = {
  role: 'Architect',
  prompt: 'Add a queue',
  nodes: [
    { id: 'private-01', name: 'signup', kind: 'function', note: 'private note' },
    { id: 'secret-02', name: 'mail', kind: 'service' },
  ],
  edges: [
    { from: 'private-01', to: 'secret-02' },
    { from: 'private-01', to: 'excluded' },
  ],
};
const data = packet(input);
const reply = {
  message: 'Готово',
  nodes: [{ id: 'q', kind: 'queue', name: 'enqueue', file: 'jobs.ts' }],
  edges: [
    { from: 'n1', to: 'q' },
    { from: 'q', to: 'n2' },
  ],
  removeEdges: [{ from: 'n1', to: 'n2' }],
};

test('personal chat uses short opaque IDs and the selected subgraph only', () => {
  assert.doesNotMatch(data.text, /private|secret|excluded/);
  assert.match(data.text, /signup/);
  assert.equal(data.selected.edges.length, 1);
  const result = readReply(['```json', JSON.stringify(reply), '```'].join('\n'), data);
  assert.deepEqual(result.removeEdges, [input.edges[0]]);
  assert.deepEqual(result.edges, [
    { from: 'private-01', to: result.nodes[0].id },
    { from: result.nodes[0].id, to: 'secret-02' },
  ]);
});
test('untrusted chat cannot remove invisible links or reuse hidden identifiers', () => {
  for (const field of ['edges', 'removeEdges']) {
    assert.throws(() => readReply(JSON.stringify({ ...reply, [field]: [input.edges[1]] }), data));
  }
  assert.throws(() => readReply('invalid', data));
});
test('partial usage keeps known tokens visible and distinguishes zero from unavailable', () => {
  assert.equal(usageTotal([{ input: 12 }, { input: null }], 'input'), '12 + ?');
  assert.equal(usageTotal([{ input: 0 }], 'input'), '0');
  assert.equal(usageTotal([{ input: null }], 'input'), '—');
});
test('unsupported edits cannot be presented as a successful proposal', () => {
  assert.throws(() =>
    readReply(JSON.stringify({ ...reply, renameNodes: [{ id: 'n1', name: 'x' }] }), data),
  );
});

test('a blank board has no existing link example to copy from another context', () => {
  const clean = packet({ ...input, nodes: [], edges: [] });
  assert.doesNotMatch(clean.text, /"n1"|signup|sendEmail/);
  const result = readReply(
    JSON.stringify({
      ...reply,
      nodes: [...reply.nodes, { id: 'x', kind: 'service', name: 'worker', file: 'worker.ts' }],
      edges: [{ from: 'q', to: 'x' }],
      removeEdges: [],
    }),
    clean,
  );
  assert.deepEqual(result.edges, [{ from: result.nodes[0].id, to: result.nodes[1].id }]);
});
