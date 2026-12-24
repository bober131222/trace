import test from 'node:test';
import assert from 'node:assert/strict';
import { ask, buildRequest, models } from './src/assistant.js';

const prompt = 'Как отделить отправку писем?';
const request = {
  model: 'qwen3:4b',
  role: 'Архитектор',
  prompt,
  nodes: [
    {
      id: 'a',
      name: 'Signup',
      kind: 'function',
      file: 'app.ts',
      line: 42,
      code: 'send()',
      history: 'SECRET',
    },
    { id: 'b', name: 'Mailer', kind: 'service', file: '', path: 'SECRET' },
  ],
  edges: [
    { from: 'a', to: 'b', data: 'SECRET' },
    { from: 'a', to: 'SECRET' },
    { from: 'SECRET', to: 'b' },
    { from: 'a', to: null },
  ],
  past: ['SECRET'],
};
const queue = { id: 'q', name: 'Почтовая очередь', file: 'mail.ts', kind: 'queue' };
const change = {
  message: 'Добавим очередь писем.',
  nodes: [queue],
  edges: [
    { from: 'a', to: 'q' },
    { from: 'q', to: 'b' },
  ],
};
const reply = (suggestion, data = {}) =>
  Response.json({
    done: true,
    message: { role: 'assistant', content: JSON.stringify(suggestion) },
    ...data,
  });

test('the generation grammar separates new IDs from existing ones and supports explicit single-node edits', () => {
  const body = buildRequest({ ...request, prompt: 'Добавь один новый узел с id worker между a и b' });
  const { properties, required } = body.format;
  assert.deepEqual(required, ['removeEdges', 'edges', 'nodes', 'message']);
  assert.equal(properties.nodes.maxItems, 1);
  const allowed = properties.nodes.items.properties.id.enum;
  assert.ok(allowed.includes('worker'));
  assert.ok(!allowed.includes('a') && !allowed.includes('b'));
  assert.equal(body.options.temperature, 0);
  const other = buildRequest({ ...request, prompt: 'Опиши альтернативный план с id a' });
  assert.equal(other.format.properties.nodes.maxItems, 8);
  assert.ok(!other.format.properties.nodes.items.properties.id.enum.includes('a'));
});

test('only selected nodes and enclosed edges go into a fresh user message', () => {
  const body = buildRequest(request);
  assert.deepEqual(
    body.messages.map((m) => m.role),
    ['system', 'user'],
  );
  assert.equal(body.stream, false);
  assert.equal(body.model, request.model);
  assert.equal(JSON.stringify(body).includes('SECRET'), false);
  assert.equal(body.tools, undefined);
  const input = JSON.parse(body.messages[1].content);
  assert.deepEqual(input.edges, [{ from: 'a', to: 'b' }]);
  assert.equal(input.nodes[0].code, 'send()');
  const other = buildRequest({ ...request, role: 'Тестировщик', nodes: request.nodes.slice(1) });
  assert.equal(JSON.stringify(other).includes('send()'), false);
  assert.deepEqual(JSON.parse(other.messages[1].content).edges, []);
});

test('a chat call targets only loopback and remaps all new references', async (t) => {
  const { signal } = new AbortController();
  const call = t.mock.method(globalThis, 'fetch', async () =>
    reply(
      {
        ...change,
        nodes: [{ ...queue, code: 'SECRET' }],
        edges: [...change.edges, ...change.edges, { from: 'a', to: 'b' }],
      },
      { prompt_eval_count: 111, eval_count: 42 },
    ),
  );
  const body = buildRequest(request);
  body.messages.push({ role: 'assistant', content: 'SECRET' });
  body.tools = ['SECRET'];
  const result = await ask(body, signal);
  assert.equal(call.mock.callCount(), 1);
  const [url, options] = call.mock.calls[0].arguments;
  assert.equal(url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.signal, signal);
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(options.body), buildRequest(request));
  const id = result.nodes[0].id;
  assert.match(id, /^new-[a-f0-9-]+$/);
  assert.deepEqual(result, {
    message: change.message,
    nodes: [{ ...queue, id }],
    removeEdges: [],
    edges: [
      { from: 'a', to: id },
      { from: id, to: 'b' },
    ],
    input: 111,
    output: 42,
  });
});

test('only selected directed edges can be removed, with no contradictory addition', async (t) => {
  const edge = { from: 'a', to: 'b' };
  let edit = { ...change, removeEdges: [edge] };
  t.mock.method(globalThis, 'fetch', async () => reply(edit));
  assert.deepEqual((await ask(buildRequest(request))).removeEdges, [edge]);
  for (const invalid of [
    { removeEdges: [{ from: 'a', to: 'hidden' }] },
    { removeEdges: [{ from: 'b', to: 'a' }] },
    { removeEdges: [edge], edges: [edge] },
    { removeEdges: [edge, edge] },
    { removeEdges: 'all' },
  ]) {
    edit = { ...change, ...invalid };
    await assert.rejects(ask(buildRequest(request)), /некорректное/);
  }
});

test('abort propagates without fallback or retry', async (t) => {
  const controller = new AbortController();
  const call = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    signal.throwIfAborted();
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const pending = ask(buildRequest(request), controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(call.mock.callCount(), 1);
});

test('unknown token counts stay null, reported zero is retained', async (t) => {
  const counts = [{}, { prompt_eval_count: -1, eval_count: '7' }, { prompt_eval_count: 0, eval_count: 0 }];
  t.mock.method(globalThis, 'fetch', async () => reply(change, counts.shift()));
  for (const expected of [null, null, 0]) {
    const result = await ask(buildRequest(request));
    assert.equal(result.input, expected);
    assert.equal(result.output, expected);
  }
});

test('rejects invalid changes and malformed or incomplete responses atomically', async (t) => {
  const invalid = [
    ...[{ id: 'a' }, { kind: 'shell' }, { file: '../other' }, { name: [] }].map(
      (extra) => () => reply({ ...change, nodes: [{ ...queue, ...extra }] }),
    ),
    () => reply({ ...change, nodes: [queue, queue] }),
    () => reply({ ...change, nodes: Array(9).fill(queue) }),
    () => reply({ ...change, edges: [{ from: 'q', to: 'unselected' }] }),
    () => reply(change, { done: false }),
    () => reply(change, { message: { content: 'broken' } }),
    () => reply(change, { message: { content: JSON.stringify(change), tool_calls: [{}] } }),
    () => new Response('x'.repeat(1_048_577)),
    () => new Response('secret details', { status: 500 }),
  ];
  let respond;
  t.mock.method(globalThis, 'fetch', async () => respond());
  for (respond of invalid) await assert.rejects(ask(buildRequest(request)), /некорректное|большой|HTTP 500/);
});

test('invalid inputs do not reach Ollama', async (t) => {
  const call = t.mock.method(globalThis, 'fetch', async () => reply(change));
  for (const change of [
    { model: 'foo:cloud' },
    { prompt: '' },
    { role: {} },
    { nodes: [request.nodes[0], request.nodes[0]] },
    { nodes: [{ ...request.nodes[0], code: { secret: true } }] },
    { nodes: [{ ...request.nodes[0], code: 'x'.repeat(132000) }] },
  ])
    assert.throws(() => buildRequest({ ...request, ...change }));
  await assert.rejects(ask({ messages: [] }));
  assert.equal(call.mock.callCount(), 0);
});

test('discovery deduplicates installed models and omits cloud entries', async (t) => {
  const call = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      models: [
        { name: 'local' },
        { name: 'remote', remote_host: 'host' },
        { name: 'local' },
        { name: 'demo:cloud' },
        { name: 'demo:12b-cloud' },
        { name: 'other:3b' },
        {},
      ],
    }),
  );
  assert.deepEqual(await models(), ['local', 'other:3b']);
  const [url, opts] = call.mock.calls[0].arguments;
  assert.equal(url, 'http://127.0.0.1:11434/api/tags');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.method, 'GET');
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.body, undefined);
});

test('Ollama can explain a selected edge without changing it and keeps counters for invalid answers', async (t) => {
  const discussion = {
    focus: { from: 'a', to: 'b', hidden: 'SECRET' },
    history: [{ question: 'Как работает вызов?', answer: 'Синхронно.', log: 'SECRET' }],
  };
  const packet = buildRequest({ ...request, discussion });
  assert.doesNotMatch(JSON.stringify(packet), /SECRET/);
  const payload = JSON.parse(packet.messages[1].content);
  assert.deepEqual(payload.discussion, {
    focus: { from: 'a', to: 'b' },
    history: [{ question: 'Как работает вызов?', answer: 'Синхронно.' }],
  });
  assert.equal(packet.format.properties.message.maxLength, 700);
  assert.equal(packet.format.properties.edges.items.properties.to.maxLength, undefined);
  assert.equal(packet.format.properties.tradeoff.maxLength, 240);
  assert.equal(buildRequest(request).format.properties.tradeoff, undefined);
  assert.throws(() => buildRequest({ ...request, discussion: { focus: { from: 'b', to: 'a' } } }));
  assert.throws(() => buildRequest({ ...request, discussion: { focus: { from: 'a', to: 'SECRET' } } }));
  const counts = { prompt_eval_count: 21, eval_count: 5 };
  const answer = { message: 'Обработчик ждёт отправки письма.', nodes: [], edges: [], removeEdges: [] };
  let output = answer;
  const call = t.mock.method(globalThis, 'fetch', async () => reply(output, counts));
  assert.deepEqual(await ask(packet), { ...answer, input: 21, output: 5 });
  assert.deepEqual(JSON.parse(call.mock.calls[0].arguments[1].body), packet);
  output = { ...change, tradeoff: 'Быстрее, но возможны повторы.' };
  assert.equal((await ask(packet)).tradeoff, output.tradeoff);
  let spend;
  output = { ...change, tradeoff: 'x'.repeat(241) };
  await assert.rejects(ask(packet, undefined, { onUsage: (usage) => (spend = usage) }), /некорректное/);
  assert.deepEqual(spend, { input: 21, output: 5 });
});
