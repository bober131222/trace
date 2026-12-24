import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

const task = z.strictObject({
  projectId: z.string(),
  agentId: z.string().uuid(),
  requestLimit: z.number().int().min(1).max(100).default(3),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/),
  prompt: z
    .string()
    .max(12000)
    .refine((s) => !!s.trim() && !s.includes('\0')),
});
const flags = [
  '--ignore-user-config',
  '--ephemeral',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--sandbox',
  'read-only',
  ...[
    'shell_tool',
    'unified_exec',
    'plugins',
    'multi_agent',
    'memories',
    'apps',
    'hooks',
    'shell_snapshot',
  ].flatMap((f) => ['--disable', f]),
  '-c',
  'web_search="disabled"',
  '-c',
  'model_provider="openai"',
  '-c',
  'forced_login_method="chatgpt"',
  '-c',
  'project_doc_max_bytes=0',
  '-c',
  'features.multi_agent_v2=false',
  '-c',
  'features.skip_host_skill_discovery=true',
  '--json',
];
const unavailable = 'Установите актуальный Codex CLI вне проекта и перезапустите TRACE.';
const needLogin = 'Подключите ChatGPT в настройках агента Studio.';
const failures = {
  error: 'Codex не завершил запрос. Проверьте подключение, модель и доступный лимит.',
  timeout: 'Истекло время ожидания Codex.',
  cancelled: 'Запрос Codex остановлен.',
  invalid_response: 'Codex не вернул поддерживаемый ответ.',
  overflow: 'Ответ Codex превысил допустимый размер.',
} as const;

function inside(root: string, file: string) {
  const name = relative(root, file);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

// npm run prepends project-local executables to PATH. Find an absolute binary
// outside both working trees before allowing it to access the user's CLI login.
export async function findAgentBinary(root: string, name: 'codex' | 'claude') {
  const excluded = await Promise.all([process.cwd(), root].map((p) => realpath(p)));
  const permitted = (path: string) => isAbsolute(path) && excluded.every((dir) => !inside(dir, path));
  const dirs: string[] = [];
  let bin: string | undefined;
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    if (!permitted(entry) || entry.split(sep).includes('node_modules')) continue;
    const dir = await realpath(entry).catch(() => null);
    if (!dir || !permitted(dir)) continue;
    dirs.push(dir);
    if (bin) continue;
    const candidate = join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try {
      const path = await realpath(candidate);
      if (!permitted(path) || !(await stat(path)).isFile()) continue;
      await access(path, constants.X_OK);
      bin = path;
    } catch {
      /* Not on this PATH entry. */
    }
  }
  if (!bin || !permitted(await realpath(tmpdir()))) return;
  const env: NodeJS.ProcessEnv = { PATH: dirs.join(delimiter), NO_COLOR: '1' };
  if (name === 'claude') return { bin, env };
  for (const name of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    'CODEX_HOME',
    'XDG_RUNTIME_DIR',
  ]) {
    const value = process.env[name];
    if (!value) continue;
    if (!permitted(value) || !permitted(await realpath(value).catch(() => value))) return;
    env[name] = value;
  }
  return { bin, env };
}

type Command = { bin: string; env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal };
type Run = { status: 'ok' | 'error' | 'timeout' | 'cancelled' | 'overflow'; out: string; err: string };
export function invoke(options: Command, args: string[], timeout: number, prompt?: string) {
  const { bin, cwd, env, signal } = options;
  return new Promise<Run>((resolve) => {
    if (signal.aborted) return resolve({ status: 'cancelled', out: '', err: '' });
    const group = process.platform !== 'win32';
    const child = spawn(bin, args, {
      cwd,
      env,
      windowsHide: true,
      detached: group,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let status: Run['status'] | undefined;
    let out = '',
      err = '',
      bytes = 0;
    const stop = (why: Run['status']) => {
      if (status) return;
      status = why;
      if (group && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
          return;
        } catch {
          /* Already exited. */
        }
      }
      child.kill('SIGKILL');
    };
    const abort = () => stop('cancelled');
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeout);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        if (status) return;
        bytes += Buffer.byteLength(text);
        if (bytes > 1_048_576) return stop('overflow');
        if (stream === child.stdout) out += text;
        else if (prompt === undefined) err += text;
      });
      stream.on('error', () => stop('error'));
    }
    child.stdin.on('error', () => stop('error'));
    child.once('error', () => {
      status ??= 'error';
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve({ status: status ?? (code === 0 ? 'ok' : 'error'), out, err });
    });
    child.stdin.end(prompt);
  });
}

async function check(options: Command) {
  const help = await invoke(options, ['exec', '--help'], 8000);
  const supported = [
    '--ignore-user-config',
    '--ignore-rules',
    '--ephemeral',
    '--skip-git-repo-check',
    '--json',
    '--sandbox',
    '--disable',
  ];
  if (help.status !== 'ok' || !supported.every((f) => help.out.includes(f)))
    return { ready: false, message: unavailable };
  const auth = await invoke(options, ['login', 'status'], 8000);
  const text = auth.out + '\n' + auth.err;
  const ready =
    auth.status === 'ok' &&
    /^Logged in using ChatGPT(?:\s*\(.*\))?\s*$/im.test(text) &&
    !/API[ _-]?key/i.test(text);
  return { ready, message: ready ? 'Вход через ChatGPT подтверждён.' : needLogin };
}

function count(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function parse(result: Run) {
  let content = '',
    completed = false,
    invalid = false;
  let input: number | null = null,
    output: number | null = null;
  for (const line of result.out.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (completed) invalid = true;
      if (event.type === 'turn.completed') {
        completed = true;
        input = count(event.usage?.input_tokens);
        output = count(event.usage?.output_tokens);
      } else if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        content = typeof event.item.text === 'string' ? event.item.text : '';
      } else if (
        !['thread.started', 'turn.started', 'item.started', 'item.updated', 'item.completed'].includes(
          event.type,
        )
      )
        invalid = true;
      if (event.type?.startsWith('item.') && !['agent_message', 'reasoning'].includes(event.item?.type))
        invalid = true;
    } catch {
      invalid = true;
    }
  }
  const status: Run['status'] | 'invalid_response' =
    result.status !== 'ok'
      ? result.status
      : invalid || !completed || !content.trim() || content.length > 65536
        ? 'invalid_response'
        : 'ok';
  return { status, content, input, output };
}

export function registerCodex(
  app: FastifyInstance,
  projectId: string,
  db: DatabaseSync,
  {
    root = process.cwd(),
    timeoutMs = 120000,
    selectedModel,
  }: {
    root?: string;
    timeoutMs?: number;
    selectedModel?: (model: string) => string | undefined | null;
  } = {},
) {
  // The shared usage ledger is initialized by registerAgents.
  const log = db.prepare(
    'INSERT INTO studio_usage(project,agent,model,input,output,at,status) VALUES(?,?,?,?,?,?,?)',
  );
  const recent = db.prepare(
    "SELECT COUNT(*) AS used FROM studio_usage WHERE project=? AND agent=? AND model GLOB 'codex/*' AND at>?",
  );
  let active: AbortController | undefined;
  app.addHook('preClose', async () => active?.abort());
  async function run(reply: FastifyReply, job?: z.infer<typeof task>) {
    if (active) return reply.code(429).send({ error: 'Дождитесь завершения запроса Codex.' });
    if (job) {
      // Count all launched attempts, including failed completions. A failure
      // does not imply a provider refunded the user's allowance.
      const since = new Date(Date.now() - 86400000).toISOString();
      const used = Number(recent.get(projectId, job.agentId, since)?.used);
      if (used >= job.requestLimit) {
        return reply
          .code(429)
          .send({ error: 'Достигнут предел запросов Codex для этого агента за 24 часа.' });
      }
    }
    const controller = (active = new AbortController());
    const cancel = () => controller.abort();
    reply.raw.once('close', cancel);
    let cwd: string | undefined;
    try {
      if (reply.raw.destroyed) cancel();
      const cli = await findAgentBinary(root, 'codex');
      if (!cli)
        return job ? reply.code(503).send({ error: unavailable }) : { ready: false, message: unavailable };
      cwd = await mkdtemp(join(tmpdir(), 'trace-codex-'));
      const options = { ...cli, cwd, signal: controller.signal };
      const status = await check(options);
      if (!job) return status;
      if (!status.ready) {
        reply.code(403);
        return { error: status.message };
      }
      // A catalog entry may not support 'low'. Leave the setting to the
      // provider if there is no supported inexpensive effort to request.
      const effort = selectedModel ? selectedModel(job.model) : 'low';
      if (effort === null) {
        reply.code(400);
        return { error: 'Обновите список моделей Codex и выберите доступную модель.' };
      }
      const args = [
        'exec',
        ...flags,
        ...(effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(effort)] : []),
        ...(job.model === 'default' ? [] : ['-m', job.model]),
        '-',
      ];
      const {
        content,
        input,
        output,
        status: outcome,
      } = parse(await invoke(options, args, timeoutMs, job.prompt));
      log.run(
        projectId,
        job.agentId,
        'codex/' + job.model,
        input,
        output,
        new Date().toISOString(),
        outcome,
      );
      if (outcome === 'ok') return { content, input, output };
      reply.code(outcome === 'timeout' ? 504 : outcome === 'cancelled' ? 499 : 502);
      return { error: failures[outcome] };
    } catch {
      if (!job) return { ready: false, message: unavailable };
      reply.code(503);
      return { error: failures.error };
    } finally {
      reply.raw.off('close', cancel);
      if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      active = undefined;
    }
  }
  app.get('/api/studio/codex', async (_, reply) => run(reply));
  app.post('/api/studio/codex', async (req, reply) => {
    const body = task.safeParse(req.body);
    if (!body.success || body.data.projectId !== projectId)
      return reply
        .code(400)
        .send({ error: 'Проверьте проект, агента, модель и запрос до 12 000 символов.' });
    return run(reply, body.data);
  });
}
