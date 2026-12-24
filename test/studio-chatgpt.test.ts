import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { registerAgents } from '../src/studio-agents.js';
import { registerChatGPT } from '../src/studio-chatgpt.js';

const route = '/api/studio/chatgpt';
const provider = 'https://api.openai.com/v1/';
const text = '{"message":"Схема готова 🛠️","nodes":[],"edges":[]}';
const payload = { projectId: 'demo', agentId: randomUUID(), model: 'small', prompt: 'Составь схему' };
const available = { visibility: 'list', slug: 'small', display_name: 'Быстрая' };
const event = (type: string, fields: object = {}) =>
  'data: ' + JSON.stringify({ type, ...fields }) + '\r\n\r\n';
const delta = event('response.output_text.delta', { delta: text });
const usage = { input_tokens: 152, output_tokens: 31 };
const completed = event('response.completed', { response: { status: 'completed', usage } });

// Force a boundary at *every* byte, including within Cyrillic characters,
// surrogate pairs after decoding, CRLF line endings and the "data:" prefix.
function fragmented(raw: string) {
  const bytes = new TextEncoder().encode(raw);
  return new Response(
    new ReadableStream({
      start(ctrl) {
        for (const byte of bytes) ctrl.enqueue(Uint8Array.of(byte));
        ctrl.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}
function fixture() {
  const account = { active: 'A', revision: 1, ready: true, pending: false, message: 'Подключено' };
  const access = vi.fn(async () => 'private-token');
  const app = Fastify();
  const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  // No handler ever delegates to the network.
  vi.stubGlobal('fetch', http);
  onTestFinished(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });
  registerChatGPT(app, 'demo', registerAgents(app, 'demo', ':memory:'), {
    status: () => ({ ...account }),
    access,
  });
  const session = async () => (await app.inject(route + '/session')).json();
  const send = (change = {}) =>
    app.inject({
      method: 'POST',
      url: route,
      payload: { ...payload, revision: account.revision, ...change },
    });
  const ledger = async () => (await app.inject('/api/studio/usage')).json().usage;
  const list = (...rows: object[]) =>
    http.mockResolvedValueOnce(Response.json({ models: rows.length ? rows : [available] }));
  return { http, account, access, session, send, ledger, list };
}

it('ChatGPT filters the picker, caches only the active account and rejects unlisted models before dispatch', async () => {
  const { http, account, session, send, ledger, list } = fixture();
  list(
    available,
    { ...available, display_name: 'duplicate' },
    { ...available, visibility: 'hide', slug: 'hidden' },
    { ...available, slug: 'https://invalid/' },
    { visibility: 'list', slug: 'other' },
    { slug: 'no-visibility' },
  );
  const expected = [
    { id: 'small', name: 'Быстрая' },
    { id: 'other', name: 'other' },
  ];
  expect((await session()).models).toEqual(expected);
  expect((await session()).models).toEqual(expected);
  expect((await send({ model: 'hidden' })).statusCode).toBe(400);
  expect(http).toHaveBeenCalledTimes(1);
  expect(await ledger()).toEqual([]);
  account.active = 'B';
  list({ ...available, slug: 'another' });
  expect((await session()).models).toEqual([{ id: 'another', name: 'Быстрая' }]);
  expect(http.mock.calls.map((c) => c[0])).toEqual([provider + 'models', provider + 'models']);
});

it('ChatGPT accepts fragmented SSE text and exposes counts without sending previous history or logging the prompt', async () => {
  const { http, send, ledger, list } = fixture();
  const first =
    ': keepalive\n\nevent: response.output_text.delta\ndata: {"type":"response.output_text.delta",\ndata: "delta":"  "}\n\n';
  list().mockResolvedValueOnce(fragmented(first + delta + completed + 'data: [DONE]\n\n'));
  const turn = await send();
  expect(turn.statusCode).toBe(200);
  expect(turn.json()).toEqual({ content: '  ' + text, input: 152, output: 31 });
  expect(http.mock.calls.map((c) => c[0])).toEqual([provider + 'models', provider + 'responses']);
  for (const [, init] of http.mock.calls) {
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer private-token');
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store' });
  }
  expect(http.mock.calls[0][1].body).toBeUndefined();
  const body = JSON.parse(String(http.mock.calls[1][1].body));
  expect(body).toMatchObject({
    model: 'small',
    store: false,
    stream: true,
    input: [{ role: 'user', content: payload.prompt }],
  });
  expect(body.tools).toBeUndefined();
  expect(body.previous_response_id).toBeUndefined();
  const logs = await ledger();
  expect(logs).toEqual([
    expect.objectContaining({
      agentId: payload.agentId,
      model: 'chatgpt/small',
      input: 152,
      output: 31,
      status: 'ok',
    }),
  ]);
  expect(JSON.stringify(logs)).not.toContain(payload.prompt);
  expect(turn.body + JSON.stringify(logs)).not.toContain('private-token');
});

it('ChatGPT rejects partial, failed, malformed, oversized or refused streams and preserves any reported consumption', async () => {
  const { send, ledger, list, http } = fixture();
  list();
  const invalid = [
    delta + 'data: [DONE]\n\n',
    'data: {bad-json}\n\n',
    event('response.failed', { response: { error: 'private failure' } }),
    event('response.refusal.delta', { delta: 'private refusal' }) + delta + completed,
    event('response.output_text.delta', { delta: 'x'.repeat(32769) }) + completed,
    'X'.repeat(2097153),
    delta + event('response.incomplete', { response: { status: 'incomplete', usage } }),
  ];
  for (const content of invalid) {
    http.mockResolvedValueOnce(new Response(content));
    const reply = await send({ requestLimit: invalid.length });
    expect(reply.statusCode).toBe(502);
    expect(reply.body).not.toContain('private');
  }
  const logs = await ledger();
  expect(logs).toHaveLength(invalid.length);
  expect(logs[0]).toMatchObject({ status: 'error', input: 152, output: 31 });
  expect(logs.at(-1)).toMatchObject({ status: 'error', input: null, output: null });
});

it('ChatGPT does not access the provider without consent or when input is invalid, and stops if identity changes during discovery', async () => {
  const { http, account, access, session, send, ledger } = fixture();
  account.ready = false;
  expect((await session()).ready).toBe(false);
  expect((await send()).statusCode).toBe(403);
  account.ready = true;
  account.pending = true;
  expect((await session()).ready).toBe(false);
  expect((await send()).statusCode).toBe(403);
  account.pending = false;
  for (const patch of [
    { requestLimit: 0 },
    { prompt: 'x'.repeat(12001) },
    { projectId: 'other' },
    { agentId: 'bad' },
    { extra: 'secret' },
  ]) {
    expect((await send(patch)).statusCode).toBe(400);
  }
  expect(access).not.toHaveBeenCalled();
  access.mockRejectedValueOnce(Error('private'));
  expect((await send()).statusCode).toBe(403);
  expect(http).not.toHaveBeenCalled();
  http.mockImplementationOnce(async () => {
    account.active = 'B';
    return Response.json({ models: [available] });
  });
  expect((await send()).statusCode).toBe(403);
  expect(http).toHaveBeenCalledTimes(1);
  expect(await ledger()).toHaveLength(0);
});

it('ChatGPT enforces the rolling request ceiling after failed dispatch, isolated by agent, with no automatic retry', async () => {
  const { http, list, send, ledger } = fixture();
  list().mockResolvedValueOnce(new Response('private provider details', { status: 429 }));
  const first = await send({ requestLimit: 1 });
  expect(first.statusCode).toBe(429);
  expect(first.body).not.toContain('private');
  expect((await send({ requestLimit: 1 })).statusCode).toBe(429);
  expect(http).toHaveBeenCalledTimes(2);
  const next = randomUUID();
  http.mockResolvedValueOnce(
    new Response(
      delta +
        event('response.completed', {
          response: { status: 'completed', usage: { input_tokens: -1, output_tokens: 0 } },
        }),
    ),
  );
  expect((await send({ requestLimit: 1, agentId: next })).json()).toEqual({
    content: text,
    input: null,
    output: 0,
  });
  expect(await ledger()).toEqual([
    expect.objectContaining({ agentId: next, status: 'ok', input: null, output: 0 }),
    expect.objectContaining({ agentId: payload.agentId, status: 'limit', input: null, output: null }),
  ]);
});

it('ChatGPT distinguishes denied access, invalid model and service failure without exposing provider diagnostics', async () => {
  const { send, ledger, list } = fixture();
  for (const [status, expected] of [
    [401, 403],
    [403, 403],
    [404, 400],
    [500, 502],
  ]) {
    list().mockResolvedValueOnce(new Response('private provider error', { status }));
    const response = await send({ requestLimit: 4 });
    expect(response.statusCode).toBe(expected);
    expect(response.body).not.toContain('private');
  }
  expect((await ledger()).map((r: { status: string }) => r.status)).toEqual([
    'error',
    'model',
    'login',
    'login',
  ]);
});

it('ChatGPT invalidates a stale catalog after reauthorization of the same account, including mid-dispatch changes', async () => {
  const { account, session, list, http, send, ledger, access } = fixture();
  list();
  expect((await session()).models[0].id).toBe('small');
  account.revision++;
  expect((await send({ revision: 1 })).statusCode).toBe(409);
  expect(http).toHaveBeenCalledTimes(1);
  list({ ...available, slug: 'new-model' });
  expect((await session()).models[0].id).toBe('new-model');
  expect(http).toHaveBeenCalledTimes(2);
  access.mockImplementationOnce(async () => {
    account.revision++;
    return 'replacement';
  });
  expect((await send({ model: 'new-model' })).statusCode).toBe(403);
  expect(http).toHaveBeenCalledTimes(2);
  http.mockImplementationOnce(async () => {
    account.revision++;
    return Response.json({ models: [available] });
  });
  expect((await send()).statusCode).toBe(403);
  expect(http.mock.calls.every(([url]) => url === provider + 'models')).toBe(true);
  expect(await ledger()).toHaveLength(0);
});

it('surfaces plan limits even after streaming has started and does not retry', async () => {
  const { send, ledger, list, http } = fixture();
  list().mockResolvedValueOnce(
    fragmented(
      delta +
        event('response.failed', {
          response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
        }),
    ),
  );
  const response = await send();
  expect(response.statusCode).toBe(429);
  expect(response.json().error).toMatch(/лимит ChatGPT/);
  expect(http).toHaveBeenCalledTimes(2);
  expect((await ledger())[0].status).toBe('limit');
});
