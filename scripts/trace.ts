import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { History } from '../src/history.js';
import { checkProject } from '../src/native.js';
import { server } from '../src/api.js';
import { installAdapter } from '../src/integration.js';
import { inspectProject } from '../src/project.js';
import { createDemo } from '../src/demo.js';

const home = process.env.TRACE_HOME || join(homedir(), '.trace-review');

async function check(args: string[]) {
  const [path, trust, flag, scope, ...extra] = args;
  if (
    !path ||
    path.startsWith('-') ||
    trust !== '--trust' ||
    extra.length ||
    (flag !== undefined && (flag !== '--scope' || !scope))
  )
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
    const run = await checkProject(project, db, { scope, signal: controller.signal });
    console.log(JSON.stringify(run, null, 2));
    if (run.status !== 'passed') process.exitCode = run.status === 'failed' ? 1 : 2;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    db.close();
  }
}

async function main() {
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
