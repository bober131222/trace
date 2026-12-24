import { receipt } from './studio-usage.js';
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

const worker = fileURLToPath(new URL('./studio-agent-worker.mjs', import.meta.url));
const assistant = fileURLToPath(new URL('../ui/studio/src/assistant.js', import.meta.url));
const bodyLimit = 1_048_576;
const count = z.number().int().nonnegative().nullish();
const result = z.strictObject({
  status: z.enum([
    'ok',
    'invalid_request',
    'unknown_model',
    'invalid_response',
    'error',
    'timeout',
    'cancelled',
  ]),
  data: z.unknown().optional(),
  input: count,
  output: count,
});
type Result = z.infer<typeof result>;
const failures = {
  invalid_request: [400, 'Состав запроса не совпадает с форматом предпросмотра.'],
  unknown_model: [400, 'Выберите установленную локальную модель Ollama.'],
  invalid_response: [
    502,
    'Не удалось применить ответ модели. Проверьте выбранные узлы и назовите начало и конец связи. Холст сохранён.',
  ],
  error: [502, 'Проверьте запуск локальной Ollama и доступность модели.'],
  timeout: [504, 'Истекло время ожидания локальной модели.'],
  cancelled: [499, 'Запрос остановлен.'],
} as const;

function execute(request: unknown, port: number, timeoutMs: number, signal: AbortSignal) {
  return new Promise<Result>((resolve) => {
    if (signal.aborted) return resolve({ status: 'cancelled' });
    let payload: string;
    try {
      payload = JSON.stringify(request);
    } catch {
      return resolve({ status: 'invalid_request' });
    }
    const args = [
      '--permission',
      '--allow-fs-read=' + worker,
      '--allow-fs-read=' + assistant,
      '--no-addons',
      '--disallow-code-generation-from-strings',
      '--disable-proto=throw',
      '--max-old-space-size=64',
      '--max-semi-space-size=4',
      worker,
      String(port),
    ];
    const child = spawn(process.execPath, args, {
      cwd: dirname(worker),
      env: {},
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let failure: Result | undefined;
    const stop = (status: 'timeout' | 'cancelled' | 'error') => {
      if (failure) return;
      failure = { status };
      child.kill('SIGKILL');
    };
    const cancel = () => stop('cancelled');
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (failure) return;
      if (output.length + chunk.length > bodyLimit) stop('error');
      else output += chunk;
    });
    child.stdout.on('error', () => stop('error'));
    child.stdin.on('error', () => stop('error'));
    child.once('error', () => {
      failure ??= { status: 'error' };
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (failure) return resolve(failure);
      try {
        if (code === 0) return resolve(result.parse(JSON.parse(output)));
      } catch {
        /* Unreadable worker response. */
      }
      resolve({ status: 'error' });
    });
    child.stdin.end(payload);
  });
}

// These options are process configuration only. Neither the client nor the
// checked-out project can choose a provider, a URL, an executable or a timeout.
export function registerAgents(
  app: FastifyInstance,
  projectId: string,
  database: string,
  { port = 11434, timeoutMs = 120_000 } = {},
) {
  const envelope = z.strictObject({
    projectId: z.literal(projectId),
    agentId: z.string().uuid(),
    request: z.looseObject({
      model: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[a-z0-9][a-z0-9._:/-]*$/i),
    }),
  });
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS studio_usage (
      id INTEGER PRIMARY KEY, project TEXT NOT NULL, agent TEXT NOT NULL, model TEXT NOT NULL,
      input INTEGER, output INTEGER, at TEXT NOT NULL, status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_usage_budget ON studio_usage(project,agent,model,at);
    CREATE INDEX IF NOT EXISTS studio_usage_project ON studio_usage(project, id);
  `);
  const record = db.prepare(
    'INSERT INTO studio_usage(project,agent,model,input,output,at,status) VALUES(?,?,?,?,?,?,?)',
  );
  const list = db.prepare(
    'SELECT agent AS agentId,model,input,output,at,status FROM studio_usage WHERE project=? ORDER BY id DESC',
  );
  const active = new Set<AbortController>();
  app.addHook('preClose', async () => {
    for (const controller of active) controller.abort();
  });
  app.addHook('onClose', async () => db.close());

  async function dispatch(reply: FastifyReply, job?: z.infer<typeof envelope>) {
    if (active.size >= 4)
      return reply.code(429).send({ error: 'Заняты все четыре процесса. Повторите позже.' });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    active.add(controller);
    reply.raw.once('close', cancel);
    try {
      if (reply.raw.destroyed) cancel();
      const { status, data, input, output } = await execute(
        job?.request ?? null,
        port,
        job ? timeoutMs : Math.min(timeoutMs, 8000),
        controller.signal,
      );
      if (job && status !== 'invalid_request') {
        const at = new Date().toISOString();
        record.run(projectId, job.agentId, job.request.model, input ?? null, output ?? null, at, status);
        receipt(reply, at, status, input, output);
      }
      if (status === 'ok') return data;
      const [code, error] = failures[status];
      return reply.code(code).send({ error });
    } finally {
      reply.raw.off('close', cancel);
      active.delete(controller);
    }
  }

  app.get('/api/studio/models', async (_, reply) => dispatch(reply));
  app.post('/api/studio/ask', { bodyLimit }, async (req, reply) => {
    const body = envelope.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Проверьте проект, агента и запрос.' });
    return dispatch(reply, body.data);
  });
  app.get('/api/studio/usage', async () => ({ projectId, usage: list.all(projectId) }));
  return db;
}
