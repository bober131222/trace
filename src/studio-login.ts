import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { findAgentBinary } from './studio-codex.js';

const route = '/api/studio/codex';
const empty = z.strictObject({});
const args = [
  'app-server',
  '--listen',
  'stdio://',
  '-c',
  'model_provider="openai"',
  '-c',
  'project_doc_max_bytes=0',
  ...[
    'plugins',
    'apps',
    'hooks',
    'memories',
    'multi_agent',
    'shell_tool',
    'shell_snapshot',
    'unified_exec',
  ].flatMap((name) => ['--disable', name]),
];
const cancelled = 'Вход в ChatGPT отменён.';
const failed = 'Codex не подтвердил вход. Проверьте подключение и версию Codex CLI.';
type Model = { id: string; name: string; effort?: string };
type Session = { ready: boolean; installed: boolean; message: string; models: Model[]; pending?: boolean };
const closed = (message: string, installed = true): Session => ({
  ready: false,
  installed,
  message,
  models: [],
});

// The managed browser flow belongs to the CLI. Accept only the documented
// provider origins and a loopback callback. Never forward a token response.
function authorizationURL(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 16384) throw Error();
  const url = new URL(raw);
  if (
    !['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    ['code', 'access_token', 'refresh_token', 'id_token', 'token', 'api_key'].some((k) =>
      url.searchParams.has(k),
    )
  )
    throw Error();
  const callbacks = url.searchParams.getAll('redirect_uri');
  if (callbacks.length !== 1) throw Error();
  const local = new URL(callbacks[0]);
  if (
    local.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(local.hostname) ||
    !local.port ||
    local.pathname !== '/auth/callback' ||
    local.username ||
    local.password ||
    local.search ||
    local.hash
  )
    throw Error();
  return url.href;
}

const picker = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        model: z.string().optional(),
        displayName: z.string().optional(),
        hidden: z.boolean().optional(),
        inputModalities: z.array(z.string()).optional(),
        supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional(),
      }),
    )
    .max(250),
  nextCursor: z.string().max(4096).nullish(),
});

type Provider = NonNullable<Awaited<ReturnType<typeof findAgentBinary>>>;

// Stdio is private to this process. No WebSocket listener, raw RPC endpoint,
// account metadata, session tokens or arbitrary CLI arguments reach the web UI.
async function inspect(
  cli: Provider,
  cwd: string,
  signal: AbortSignal,
  onLogin: ((url: string) => void) | undefined,
  timeoutMs: number,
  loginMs: number,
): Promise<Session> {
  const group = process.platform !== 'win32';
  const child = spawn(cli.bin, args, {
    cwd,
    env: cli.env,
    detached: group,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  let bytes = 0,
    seq = 0,
    timedOut = false;
  let loginId: string | undefined;
  const kill = () => {
    if (group && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {}
    }
    child.kill('SIGKILL');
  };
  const stopped = new Promise<void>((resolve) => child.once('close', () => resolve()));
  child.once('error', () => reader.close());
  child.stdin.on('error', kill);
  child.stdout.on('error', kill);
  child.stdout.on('data', (chunk: Buffer | string) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 2_097_152) kill();
  });
  const timeout = () => {
    timedOut = true;
    kill();
  };
  let timer = setTimeout(timeout, timeoutMs);
  function write(message: unknown) {
    child.stdin.write(JSON.stringify(message) + '\n');
  }
  function abort() {
    if (!loginId) return kill();
    clearTimeout(timer);
    // Cancel only the attempt this child started. Never call account/logout.
    write({ id: ++seq, method: 'account/login/cancel', params: { loginId } });
    timer = setTimeout(kill, 1000);
  }
  signal.addEventListener('abort', abort, { once: true });
  async function next() {
    const line = await lines.next();
    if (line.done || signal.aborted || bytes > 2_097_152) throw Error();
    const event = JSON.parse(line.value);
    if (!event || typeof event !== 'object' || ('method' in event && 'id' in event)) throw Error();
    return event;
  }
  async function rpc(method: string, params: unknown): Promise<unknown> {
    const id = ++seq;
    write({ id, method, params });
    for (;;) {
      const event = await next();
      if ('method' in event) continue;
      if (event.id !== id || event.error || !('result' in event)) throw Error();
      return event.result;
    }
  }
  try {
    if (signal.aborted) return closed(cancelled);
    await rpc('initialize', {
      clientInfo: { name: 'trace_studio', title: 'TRACE Studio', version: '1.0' },
      capabilities: null,
    });
    write({ method: 'initialized', params: {} });
    async function readAccount() {
      const result = await rpc('account/read', { refreshToken: false });
      return z.object({ account: z.object({ type: z.string() }).nullable() }).parse(result).account;
    }
    let account = await readAccount();
    if (account === null && onLogin) {
      const login = z
        .object({ type: z.literal('chatgpt'), loginId: z.string().min(1).max(256), authUrl: z.string() })
        .parse(await rpc('account/login/start', { type: 'chatgpt', useHostedLoginSuccessPage: true }));
      loginId = login.loginId;
      onLogin(authorizationURL(login.authUrl));
      clearTimeout(timer);
      timer = setTimeout(timeout, loginMs);
      for (;;) {
        const event = await next();
        if (event.method !== 'account/login/completed' || event.params?.loginId !== loginId) continue;
        loginId = undefined;
        if (event.params.success !== true) return closed(failed);
        break;
      }
      clearTimeout(timer);
      timer = setTimeout(timeout, timeoutMs);
      // A completion notification alone is insufficient to enable a request.
      account = await readAccount();
    }
    if (!account) return closed('Войдите в ChatGPT через Codex.');
    if (account.type !== 'chatgpt')
      return closed('Codex использует другой способ входа. Выберите вход через ChatGPT в Codex.');
    const models = new Map<string, Model>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const list = picker.parse(await rpc('model/list', { limit: 100, includeHidden: false, cursor }));
      for (const row of list.data) {
        const id = row.model ?? row.id;
        if (
          row.hidden ||
          id === 'default' ||
          !/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(id) ||
          (row.inputModalities && !row.inputModalities.includes('text'))
        )
          continue;
        const name = row.displayName?.trim();
        const effort = ['low', 'minimal', 'none'].find((e) =>
          row.supportedReasoningEfforts?.some((o) => o.reasoningEffort === e),
        );
        models.set(id, {
          id,
          name: name && name.length <= 100 && !/[\x00-\x1f]/.test(name) ? name : id,
          effort,
        });
      }
      if (!list.nextCursor) break;
      if (list.nextCursor === cursor || page === 9) throw Error();
      cursor = list.nextCursor;
    }
    if (!models.size) return closed('Codex не вернул доступных текстовых моделей.');
    return {
      ready: true,
      installed: true,
      message: 'Вход через ChatGPT подтверждён.',
      models: [...models.values()],
    };
  } catch {
    return closed(
      signal.aborted
        ? cancelled
        : timedOut
          ? 'Время ожидания Codex истекло. Повторите подключение.'
          : failed,
    );
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
    reader.close();
    child.stdin.end();
    const fallback = setTimeout(kill, 500);
    await stopped;
    clearTimeout(fallback);
  }
}

export function registerLogin(
  app: FastifyInstance,
  root: string,
  { timeoutMs = 20000, loginMs = 300000 } = {},
) {
  let latest: Session | undefined;
  let active: { login: boolean; ctrl: AbortController; result: Promise<Session> } | undefined;
  const allowed = new Map<string, string | undefined>();
  async function run(signal: AbortSignal, notify?: (url: string) => void): Promise<Session> {
    let cwd: string | undefined;
    try {
      const cli = await findAgentBinary(root, 'codex');
      if (!cli) return closed('Установите актуальный Codex CLI вне проекта и перезапустите TRACE.', false);
      cwd = await mkdtemp(join(tmpdir(), 'trace-login-'));
      return await inspect(cli, cwd, signal, notify, timeoutMs, loginMs);
    } catch {
      return closed(failed);
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
  function start(notify?: (url: string) => void) {
    const ctrl = new AbortController();
    const result = run(ctrl.signal, notify).then((value) => {
      const session = ctrl.signal.aborted ? closed(cancelled) : value;
      allowed.clear();
      for (const row of session.models) allowed.set(row.id, row.effort);
      active = undefined;
      if (notify) latest = session;
      return session;
    });
    active = { login: !!notify, ctrl, result };
    return result;
  }
  app.addHook('preClose', async () => {
    active?.ctrl.abort();
    await active?.result;
  });
  app.get(route + '/session', async (req, reply) => {
    if (req.headers['sec-fetch-site'] === 'cross-site')
      return reply.code(403).send({ error: 'Откройте подключение в TRACE.' });
    if (active?.login) return { ...closed('Завершите вход в ChatGPT.'), pending: true };
    // Share an in-flight check between tabs. Consume a completed login once.
    const session = latest ?? (await (active?.result ?? start()));
    latest = undefined;
    return { ...session, models: session.models.map(({ id, name }) => ({ id, name })) };
  });
  app.post(route + '/login', async (req, reply) => {
    if (!empty.safeParse(req.body).success)
      return reply.code(400).send({ error: 'Неверные параметры входа.' });
    if (active) return reply.code(409).send({ error: 'Подключение Codex уже выполняется.' });
    latest = undefined;
    allowed.clear();
    const response = await new Promise<{ url: string } | Session>((resolve) => {
      start((url) => resolve({ url })).then(resolve);
    });
    if ('url' in response) return response;
    return reply.code(response.ready ? 409 : 503).send({ error: response.message });
  });
  app.post(route + '/cancel', async (req, reply) => {
    if (!empty.safeParse(req.body).success)
      return reply.code(400).send({ error: 'Неверные параметры отмены.' });
    if (active?.login) {
      active.ctrl.abort();
      await active.result;
    }
    return { ok: true };
  });
  return (id: string) => (allowed.has(id) ? allowed.get(id) : null);
}
