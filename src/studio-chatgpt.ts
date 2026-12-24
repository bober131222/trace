import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

type Auth = {
  status(): { ready: boolean; pending: boolean; message: string; active?: string; revision?: number };
  access(): Promise<string>;
};
type Model = { id: string; name: string };
const task = z.strictObject({
  projectId: z.string(),
  revision: z.number().int().nonnegative(),
  agentId: z.string().uuid(),
  model: z.string().min(1).max(128),
  prompt: z
    .string()
    .max(12000)
    .refine((s) => !!s.trim() && !s.includes('\0')),
  requestLimit: z.number().int().min(1).max(100).default(3),
});
const reasons = {
  login: 'Подключите ChatGPT заново и разрешите использование плана.',
  limit: 'Достигнут лимит ChatGPT. Проверьте расход в настройках ChatGPT.',
  model: 'Модель недоступна. Обновите список в настройках агента.',
  error: 'ChatGPT не завершил запрос. Проверьте сеть и доступ к модели.',
  cancelled: 'Запрос остановлен.',
  timeout: 'ChatGPT не ответил за отведённое время.',
};
type Status = keyof typeof reasons;
class Failure extends Error {
  constructor(readonly status: Status) {
    super(reasons[status]);
  }
}
const code = (status: Status) =>
  ({ login: 403, limit: 429, model: 400, error: 502, cancelled: 499, timeout: 504 })[status];

async function request(
  http: typeof fetch,
  path: 'models' | 'responses',
  token: string,
  signal: AbortSignal,
  body?: object,
) {
  const res = await http('https://api.openai.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    signal,
    redirect: 'error',
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    throw new Failure(
      res.status === 401 || res.status === 403
        ? 'login'
        : res.status === 429
          ? 'limit'
          : res.status === 400 || res.status === 404
            ? 'model'
            : 'error',
    );
  }
  return res.body;
}

// Only data from the authenticated model catalog is eligible for a turn.
async function* chunks(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(),
    decoder = new TextDecoder();
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2_097_152) throw new Failure('error');
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
async function catalog(http: typeof fetch, token: string) {
  const stream = await request(http, 'models', token, AbortSignal.timeout(15000));
  let raw = '';
  for await (const part of chunks(stream)) raw += part;
  const list = JSON.parse(raw).models;
  if (!Array.isArray(list)) throw new Failure('model');
  const models: Model[] = [];
  for (const entry of list) {
    if (
      entry?.visibility !== 'list' ||
      typeof entry.slug !== 'string' ||
      !/^[-a-zA-Z0-9._:]{1,128}$/.test(entry.slug)
    )
      continue;
    if (!models.some((m) => m.id === entry.slug))
      models.push({
        id: entry.slug,
        name:
          typeof entry.display_name === 'string' && entry.display_name
            ? entry.display_name.slice(0, 120)
            : entry.slug,
      });
  }
  if (!models.length) throw new Failure('model');
  return models;
}
async function* events(stream: ReadableStream<Uint8Array>) {
  let buffer = '';
  for await (const part of chunks(stream)) {
    buffer += part;
    let end;
    while ((end = /\r?\n\r?\n/.exec(buffer))) {
      const data = buffer
        .slice(0, end.index)
        .split(/\r?\n/)
        .filter((s) => s.startsWith('data:'))
        .map((s) => s.slice(5).trimStart())
        .join('\n');
      buffer = buffer.slice(end.index + end[0].length);
      if (!data) continue;
      if (data === '[DONE]') return;
      yield JSON.parse(data);
    }
  }
}
type Counts = { input: number | null; output: number | null };
function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
async function completion(stream: ReadableStream<Uint8Array>, usage: Counts) {
  let text = '';
  for await (const event of events(stream)) {
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta;
    const r = event.response;
    if (r?.usage) {
      usage.input = count(r.usage.input_tokens);
      usage.output = count(r.usage.output_tokens);
    }
    const reason = r?.error?.code ?? event.error?.code ?? event.code;
    if (event.type === 'error' || event.type === 'response.failed') {
      if (
        reason === 'subscription_sharing_usage_limit_exceeded' ||
        reason === 'subscription_sharing_usage_unavailable'
      )
        throw new Failure('limit');
      throw new Failure('error');
    }
    if (['response.incomplete', 'response.refusal.delta'].includes(event.type)) throw new Failure('error');
    if (event.type === 'response.completed') {
      if (r?.status !== 'completed' || !text.trim() || text.length > 32768) throw new Failure('error');
      return text;
    }
  }
  throw new Failure('error');
}

export function registerChatGPT(
  app: FastifyInstance,
  projectId: string,
  db: DatabaseSync,
  auth: Auth,
  http = fetch,
) {
  const record = db.prepare(
    'INSERT INTO studio_usage(project,agent,model,input,output,at,status) VALUES(?,?,?,?,?,?,?)',
  );
  const recent = db.prepare(
    "SELECT COUNT(*) AS used FROM studio_usage WHERE project=? AND agent=? AND model GLOB 'chatgpt/*' AND at>?",
  );
  let cache: { active?: string; revision?: number; at: number; models: Model[] } | undefined;
  let running: AbortController | undefined;
  app.addHook('preClose', async () => running?.abort());
  async function access() {
    try {
      return await auth.access();
    } catch {
      throw new Failure('login');
    }
  }
  async function list(token: string, active?: string, revision?: number) {
    if (cache && cache.active === active && cache.revision === revision && Date.now() - cache.at < 60_000)
      return cache.models;
    const models = await catalog(http, token);
    if (auth.status().active !== active || auth.status().revision !== revision) throw new Failure('login');
    cache = { active, revision, at: Date.now(), models };
    return models;
  }
  app.get('/api/studio/chatgpt/session', async (req, reply) => {
    if (req.headers['sec-fetch-site'] === 'cross-site')
      return reply.code(403).send({ error: 'Откройте подключение в TRACE.' });
    const account = auth.status();
    if (!account.ready || account.pending) {
      cache = undefined;
      return { ...account, ready: false, models: [] };
    }
    try {
      const models = await list(await access(), account.active, account.revision);
      return { ...account, models };
    } catch (error) {
      return {
        ...account,
        ready: false,
        models: [],
        message: reasons[error instanceof Failure ? error.status : 'error'],
      };
    }
  });
  app.post('/api/studio/chatgpt', async (req, reply) => {
    const parsed = task.safeParse(req.body);
    if (!parsed.success || parsed.data.projectId !== projectId)
      return reply.code(400).send({ error: 'Проверьте проект и параметры запроса.' });
    const { agentId, model, prompt, requestLimit } = parsed.data;
    const account = auth.status();
    if (!account.ready || account.pending) return reply.code(403).send({ error: reasons.login });
    if (parsed.data.revision !== account.revision)
      return reply
        .code(409)
        .send({ error: 'Сессия ChatGPT изменилась. Подключите агента и выберите модель заново.' });
    if (running) return reply.code(429).send({ error: 'Подождите завершения текущего запроса.' });
    if (
      Number(recent.get(projectId, agentId, new Date(Date.now() - 86400000).toISOString())?.used) >=
      requestLimit
    )
      return reply
        .code(429)
        .send({ error: 'Достигнут предел запросов этого агента к ChatGPT за 24 часа.' });
    const ctrl = (running = new AbortController());
    const cancel = () => ctrl.abort();
    reply.raw.once('close', cancel);
    const timeout = AbortSignal.timeout(120000);
    const signal = AbortSignal.any([ctrl.signal, timeout]);
    const usage: Counts = { input: null, output: null };
    let sent = false,
      outcome: Status | 'ok' = 'error';
    try {
      const token = await access();
      if (!(await list(token, account.active, account.revision)).some((m) => m.id === model))
        throw new Failure('model');
      const current = auth.status();
      if (
        current.active !== account.active ||
        current.revision !== account.revision ||
        !current.ready ||
        current.pending
      )
        throw new Failure('login');
      if (reply.raw.destroyed || signal.aborted) throw new Failure('cancelled');
      sent = true;
      const stream = await request(http, 'responses', token, signal, {
        model,
        store: false,
        stream: true,
        input: [{ role: 'user', content: prompt }],
      });
      const content = await completion(stream, usage);
      outcome = 'ok';
      return { content, ...usage };
    } catch (error) {
      outcome = timeout.aborted
        ? 'timeout'
        : ctrl.signal.aborted
          ? 'cancelled'
          : error instanceof Failure
            ? error.status
            : 'error';
      if (outcome === 'login' || outcome === 'model') cache = undefined;
      return reply.code(code(outcome)).send({ error: reasons[outcome] });
    } finally {
      running = undefined;
      reply.raw.off('close', cancel);
      if (sent)
        record.run(
          projectId,
          agentId,
          'chatgpt/' + model,
          usage.input,
          usage.output,
          new Date().toISOString(),
          outcome,
        );
    }
  });
}
