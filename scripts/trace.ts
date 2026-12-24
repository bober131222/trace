import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { server } from '../src/api.js';
import { installAdapter } from '../src/integration.js';
import { inspectProject } from '../src/project.js';
import { createDemo } from '../src/demo.js';

async function main() {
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
  const home = process.env.TRACE_HOME || join(homedir(), '.trace-review');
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
