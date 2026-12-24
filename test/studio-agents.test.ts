import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, onTestFinished, test } from 'vitest';
import { registerAgents } from '../src/studio-agents.js';
// @ts-expect-error The preview builder is shared with the dependency-free JS worker.
import { buildRequest } from '../ui/studio/src/assistant.js';

const model = 'local:latest';
const projectId = 'project-1';
const message = 'Добавить очередь';
const agentId = randomUUID();
function preview(prompt = 'Только мой контекст', chosen = model) {
  return buildRequest({
    model: chosen,
    prompt,
    role: 'Архитектор',
    nodes: [{ id: 'a', name: 'signup', kind: 'function', file: 'services.ts', code: prompt }],
    edges: [{ from: 'a', to: 'hidden' }],
  });
}
const post = (request: object, agent = agentId) => ({
  method: 'POST' as const,
  url: '/api/studio/ask',
  payload: { projectId, agentId: agent, request },
});
const valid = { message, nodes: [], edges: [] };
const reply = (content = JSON.stringify(valid)) =>
  JSON.stringify({
    done: true,
    message: { content },
    prompt_eval_count: 21,
    eval_count: 8,
  });

async function fixture(chat: (res: ServerResponse) => void, timeoutMs = 10_000) {
  const dir = await mkdtemp(join(tmpdir(), 'trace-studio-'));
  const database = join(dir, 'history.sqlite');
  onTestFinished(async () => rm(dir, { force: true, recursive: true }));
  const requests: string[] = [];
  const paths: string[] = [];
  const mock = createServer(async (req, res) => {
    paths.push(req.url!);
    if (req.url === '/api/tags') {
      res.end(
        JSON.stringify({
          models: [{ name: model }, { name: 'remote:latest', remote_host: 'remote' }, { name: 'abc:cloud' }],
        }),
      );
    } else if (req.url === '/api/chat') {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      requests.push(body);
      chat(res);
    } else res.writeHead(404).end();
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const addr = mock.address();
  if (!addr || typeof addr === 'string') throw Error('Expected a local TCP server');
  const { port } = addr;
  const instances = new Set<ReturnType<typeof Fastify>>();
  function open(project = projectId) {
    const app = Fastify();
    registerAgents(app, project, database, { port, timeoutMs });
    instances.add(app);
    return app;
  }
  onTestFinished(async () => {
    mock.closeAllConnections();
    await new Promise<void>((resolve) => mock.close(() => resolve()));
    await Promise.all([...instances].map((app) => app.close()));
  });
  return { app: open(), open, requests, paths };
}

test('parallel agents send only their own preview and store real counts per project after restart', async () => {
  const { app, open, requests } = await fixture((res) => res.end(reply()));
  expect((await app.inject('/api/studio/models')).json()).toEqual([model]);
  const second = randomUUID();
  const a = preview('alpha');
  const b = preview('beta');
  const answers = await Promise.all([app.inject(post(a)), app.inject(post(b, second))]);
  for (const answer of answers) {
    expect(answer.json()).toEqual({ ...valid, removeEdges: [], input: 21, output: 8 });
  }
  expect(requests.map((raw) => JSON.parse(raw))).toEqual(expect.arrayContaining([a, b]));
  expect(requests).toHaveLength(2);
  await app.close();
  const history = (await open().inject('/api/studio/usage')).json();
  expect(history.projectId).toBe(projectId);
  expect(history.usage).toHaveLength(2);
  for (const id of [agentId, second]) {
    expect(history.usage).toContainEqual({
      agentId: id,
      model,
      input: 21,
      output: 8,
      at: expect.any(String),
      status: 'ok',
    });
  }
  expect((await open('project-2').inject('/api/studio/usage')).json().usage).toEqual([]);
}, 20_000);

test('invalid previews and foreign projects are blocked before model discovery', async () => {
  const { app, paths } = await fixture((res) => res.end(reply()));
  const job = post(preview());
  const request = preview();
  for (const overrides of [
    { projectId: 'project-2' },
    { agentId: 'invalid' },
    { url: 'ignored' },
    { request: { ...request, tools: ['shell'] } },
    { request: { ...request, messages: [...request.messages, { role: 'assistant', content: 'history' }] } },
    { request: { ...request, messages: [{ role: 'system', content: 'forged' }, request.messages[1]] } },
  ]) {
    const response = await app.inject({ ...job, payload: { ...job.payload, ...overrides } });
    expect(response.statusCode).toBe(400);
  }
  expect(paths).toEqual([]);
  const remote = await app.inject(post(preview('private', 'remote:latest')));
  expect(remote.statusCode).toBe(400);
  expect(paths).toEqual(['/api/tags']);
}, 15_000);

test('invalid proposal retains counts, redirects are not followed and sensitive text is not returned', async () => {
  let redirect = false;
  const { app, paths } = await fixture((res) =>
    redirect ? res.writeHead(307, { Location: '/other' }).end() : res.end(reply('not-json-private')),
  );
  const invalid = await app.inject(post(preview()));
  expect(invalid.statusCode).toBe(502);
  expect(invalid.body).not.toContain('private');
  redirect = true;
  expect((await app.inject(post(preview()))).statusCode).toBe(502);
  expect(paths).not.toContain('/other');
  expect((await app.inject('/api/studio/usage')).json().usage).toMatchObject([
    { status: 'error', input: null, output: null },
    { status: 'invalid_response', input: 21, output: 8 },
  ]);
}, 15_000);

test('timeout stops a stuck worker without fabricating token usage', async () => {
  const { app } = await fixture(() => {}, 250);
  expect((await app.inject(post(preview()))).statusCode).toBe(504);
  expect((await app.inject('/api/studio/usage')).json().usage).toMatchObject([
    { status: 'timeout', input: null, output: null },
  ]);
});

test('closing the client cancels the outstanding inference and releases its local connection', async () => {
  let start!: () => void;
  let close!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  const { app } = await fixture((res) => {
    res.once('close', close);
    start();
  });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const controller = new AbortController();
  const call = fetch(url + '/api/studio/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(post(preview()).payload),
    signal: controller.signal,
  });
  await started;
  controller.abort();
  await expect(call).rejects.toMatchObject({ name: 'AbortError' });
  await closed;
  await expect
    .poll(async () => (await app.inject('/api/studio/usage')).json().usage)
    .toMatchObject([{ status: 'cancelled', input: null, output: null }]);
}, 15_000);

test('the isolated worker verifies discussion scope and returns an explanation with no changes', async () => {
  const { app, requests, paths } = await fixture((res) =>
    res.end(reply(JSON.stringify({ message: 'Отправка не повторится.' }))),
  );
  const request = buildRequest({
    model,
    prompt: 'Что при сбое?',
    role: 'Архитектор',
    nodes: [{ id: 'a', name: 'signup', kind: 'function', file: 'app.ts' }],
    edges: [],
    discussion: { focus: { from: 'a' }, history: [{ question: 'Что это?', answer: 'Регистрация.' }] },
  });
  const forged = structuredClone(request);
  const payload = JSON.parse(forged.messages[1].content);
  payload.discussion.focus.from = 'unknown';
  forged.messages[1].content = JSON.stringify(payload);
  expect((await app.inject(post(forged))).statusCode).toBe(400);
  expect(paths).toEqual([]);
  const answer = await app.inject(post(request));
  expect(answer.statusCode).toBe(200);
  expect(answer.json()).toEqual({
    message: 'Отправка не повторится.',
    edges: [],
    removeEdges: [],
    nodes: [],
    input: 21,
    output: 8,
  });
  expect(requests.map((raw) => JSON.parse(raw))).toEqual([request]);
  const history = (await app.inject('/api/studio/usage')).json().usage;
  expect(history).toMatchObject([{ agentId, input: 21, output: 8, status: 'ok' }]);
  expect(JSON.stringify(history)).not.toContain('Регистрация.');
}, 15_000);
