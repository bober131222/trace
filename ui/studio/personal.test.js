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

test('discussion remaps the selected edge and sends only bounded, explicitly supplied turns', () => {
  const discussion = {
    focus: { ...input.edges[0], note: 'excluded' },
    history: [
      { question: 'old question', answer: 'old answer' },
      { question: 'Что произойдёт при сбое?', answer: 'Пользователь не получит письмо.', code: 'private' },
      { question: 'Как избежать потери?', answer: 'Сохраняйте событие.' },
    ],
    title: 'secret',
  };
  const chat = packet({ ...input, discussion });
  const expected = {
    focus: { from: 'n1', to: 'n2' },
    history: discussion.history.slice(1).map(({ question, answer }) => ({ question, answer })),
  };
  assert.deepEqual(chat.selected.discussion, expected);
  assert.doesNotMatch(chat.text, /private|secret|excluded|old question|old answer/);
  const { role, task, diagram } = JSON.parse(chat.text.split('\n').at(-1));
  assert.deepEqual(diagram.discussion, expected);
  // Approval reconstructs the exact prompt from aliases alone.
  assert.equal(packet({ role, prompt: task, ...diagram }).text, chat.text);
  const response = readReply(
    JSON.stringify({ ...reply, tradeoff: ' Быстрый ответ, нужен обработчик. ' }),
    chat,
  );
  assert.equal(response.tradeoff, 'Быстрый ответ, нужен обработчик.');
  assert.deepEqual(response.removeEdges, [input.edges[0]]);
  assert.equal(response.edges[0].from, 'private-01');
  assert.equal(response.edges[1].to, 'secret-02');
  assert.ok(!packet(input).text.includes('Пользователь не получит письмо.'));
});

test('a discussion target cannot address an alias, a hidden node or the reverse direction', () => {
  const focus = { from: input.nodes[0].id };
  const chat = packet({ ...input, discussion: { focus } });
  assert.deepEqual(chat.selected.discussion, { focus: { from: 'n1' } });
  for (const discussion of [
    {},
    { focus: { from: 'n1' } },
    { focus: input.edges[1] },
    { focus: { from: input.nodes[1].id, to: input.nodes[0].id } },
    { focus, history: 'previous conversation' },
    { focus, history: [{ question: 'x'.repeat(501), answer: 'ok' }] },
    { focus, history: [{ question: 'ok', answer: 'y'.repeat(701) }] },
    { focus, history: [{ question: 'ok', answer: { code: 'private' } }] },
  ])
    assert.throws(() => packet({ ...input, discussion }));
});

test('an explanation is a valid answer only in discussion mode and cannot disguise a malformed patch', () => {
  const chat = packet({ ...input, discussion: { focus: input.edges[0] } });
  const message = 'При сбое регистрация может прерваться.';
  const answer = { message, nodes: [], edges: [], removeEdges: [] };
  assert.deepEqual(readReply(JSON.stringify({ message }), chat), answer);
  assert.deepEqual(readReply(JSON.stringify({ ...answer, tradeoff: '' }), chat), answer);
  assert.throws(() => readReply(JSON.stringify({ message }), data));
  assert.throws(() => readReply(JSON.stringify({ ...reply, tradeoff: 'Другой вариант' }), data));
  for (const result of [
    { message: '  ' },
    { message: 'x'.repeat(701) },
    { message, tradeoff: 'x'.repeat(241) },
    { message, tradeoff: [1, 2] },
    { message, variants: [reply] },
    { message, nodes: [] },
    { message, removeEdges: [input.edges[0]] },
    { ...reply, edges: [{ from: 'q', to: 'excluded' }] },
    { ...reply, removeEdges: [{ from: 'n2', to: 'n1' }] },
  ])
    assert.throws(() => readReply(JSON.stringify(result), chat));
});
