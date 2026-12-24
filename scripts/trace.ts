import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { makeReport, fileDiff } from '../src/report.js';
import { History } from '../src/history.js';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { checkProject, nativeReview, readTaskPlan, taskName } from '../src/native.js';
import { server } from '../src/api.js';
import { installAdapter } from '../src/integration.js';
import { inspectProject, snapshotProject } from '../src/project.js';
import { createDemo } from '../src/demo.js';

const home = process.env.TRACE_HOME || join(homedir(), '.trace-review');

async function check(args: string[]) {
  const [path, ...flags] = args;
  const { values } = parseArgs({
    args: flags,
    options: { trust: { type: 'boolean' }, scope: { type: 'string' }, task: { type: 'string' } },
  });
  const { trust, scope, task } = values;
  if (!path || path.startsWith('-') || !trust || scope === '' || scope?.startsWith('-'))
    throw Error(
      'Для доверенного проекта выполните npm run trace -- check <project> --trust [--scope <file-or-directory>]',
    );
  const project = await inspectProject(path);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const db = new History(join(home, 'history.sqlite'), project.root);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const run = await checkProject(project, db, { scope, taskId: task, signal: controller.signal });
    console.log(JSON.stringify(run, null, 2));
    if (run.status !== 'passed') process.exitCode = run.status === 'failed' ? 1 : 2;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    db.close();
  }
}

async function review(cmd: string, args: string[]) {
  const [path, ...flags] = args;
  if (!path || path.startsWith('-')) throw Error('Укажите корень проекта');
  const { values } = parseArgs({
    args: flags,
    options: {
      task: { type: 'string' },
      base: { type: 'string' },
      run: { type: 'string' },
      revision: { type: 'string' },
      criteria: { type: 'string' },
      mode: { type: 'string' },
      focus: { type: 'string' },
      depth: { type: 'string' },
      limit: { type: 'string' },
      file: { type: 'string' },
    },
  });
  const taskId = taskName.parse(values.task ?? 'default');
  const { root } = await inspectProject(path);
  const db = new History(join(home, 'history.sqlite'), root);
  try {
    if (cmd === 'report' || cmd === 'diff') {
      const { task, run: runId, ...args } = values;
      const result = await (cmd === 'diff' ? fileDiff : makeReport)(root, db, { ...args, taskId, runId });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (cmd === 'review') {
      const base = z.enum(['accepted', 'previous']).default('accepted').parse(values.base);
      const view = await nativeReview(root, db, taskId, base, z.string().uuid().optional().parse(values.run));
      console.log(JSON.stringify(view, null, 2));
      return;
    }
    const input = {
      taskId,
      runId: z.string().uuid().parse(values.run),
      revision: z.coerce.number().int().positive().parse(values.revision),
      afterId: cmd === 'approve-criteria' ? z.string().min(1).parse(values.criteria) : undefined,
    };
    if (values.base || (cmd === 'accept-check' && values.criteria !== undefined))
      throw Error('Проверьте параметры решения');
    const current = await snapshotProject(root, null, db.snapshotKey());
    const result = db.decideNative(input, current, await readTaskPlan(root, taskId));
    console.log(JSON.stringify(result));
  } finally {
    db.close();
  }
}

async function main() {
  if (['report', 'diff', 'review', 'accept-check', 'approve-criteria'].includes(process.argv[2]))
    return review(process.argv[2], process.argv.slice(3));
  if (process.argv[2] === 'check') return check(process.argv.slice(3));
  const [cmd, arg, extra] = process.argv.slice(2);
  if (
    extra ||
    (cmd && cmd !== '--reset' && !(['init', '--project'].includes(cmd) && arg)) ||
    (cmd === '--reset' && arg)
  )
    throw Error('npm run trace -- [init <project> | --project <project> | --reset]');
  if (cmd === 'init') {
    const { root } = await inspectProject(arg);
    const paths = await installAdapter(root);
    console.log(paths.length ? paths.map((p) => '+ ' + p).join('\n') : 'Адаптер уже установлен');
    console.log('В Codex начните запрос со слов «Прочитай .trace/CODEX.md»');
    return;
  }
  await mkdir(home, { recursive: true, mode: 0o700 });
  const project = arg || (await createDemo(home, cmd === '--reset'));
  const ui = fileURLToPath(new URL('../dist/', import.meta.url));
  const app = await server({
    project,
    database: join(home, 'history.sqlite'),
    demo: !arg,
    ui: existsSync(join(ui, 'index.html')) ? ui : undefined,
  });
  const address = await app.listen({ host: '127.0.0.1', port: Number(process.env.TRACE_PORT ?? 4317) });
  console.log('TRACE ' + address + '\n' + project);
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      void app.close();
    });
}
main().catch((e) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? 'Порт занят. Выберите другой, например TRACE_PORT=4318 npm run trace'
      : e.code === 'ERR_SQLITE_ERROR' || e.code === 'EACCES'
        ? 'Проверьте права на каталог данных или задайте TRACE_HOME. ' + e.message
        : e.code === 'ENOENT' && e.path === 'git'
          ? 'Установите Git и добавьте его в PATH'
          : e.message,
  );
  process.exitCode = 1;
});
