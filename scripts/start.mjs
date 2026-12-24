import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const usage = 'node scripts/start.mjs [--project <путь к проекту> | --reset]';

function argumentsForTrace(args) {
  if (!args.length || (args.length === 1 && args[0] === '--reset')) return args;
  if (args.length === 2 && args[0] === '--project' && args[1].trim() && !args[1].startsWith('-')) {
    const path = resolve(args[1]);
    if (!existsSync(path)) throw Error('Проверьте путь к проекту. Папка не найдена ' + path);
    return ['--project', path];
  }
  throw Error('Команда запуска — ' + usage);
}

function checkTools() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw Error(`Установите Node.js 22.13 или новее. Текущая версия ${process.version}.`);
  }
  if (spawnSync('git', ['--version'], { stdio: 'ignore' }).status !== 0) {
    throw Error('Установите Git и добавьте его в PATH. Проверьте командой git --version.');
  }
  if (spawnSync('npm', ['--version'], { shell: windows, stdio: 'ignore' }).status !== 0) {
    throw Error('Установите npm вместе с Node.js. Проверьте командой npm --version.');
  }
}

function openBrowser(url) {
  const [command, ...args] = process.platform === 'darwin' ? ['open', url]
    : windows ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  const browser = spawn(command, args, { stdio: 'ignore', detached: true });
  const manual = () => console.warn('Откройте ссылку в браузере вручную — ' + url);
  browser.once('error', manual);
  browser.once('exit', code => { if (code !== 0) manual(); });
  browser.unref();
}

function run(command, args, hint) {
  return new Promise((done, fail) => {
    const server = command === process.execPath;
    // Windows npm.cmd needs a shell. Only fixed npm arguments take this path.
    const child = spawn(command, args, {
      cwd: root,
      shell: windows && !server,
      stdio: server ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    });
    let opened = false;
    if (server) {
      createInterface({ input: child.stdout }).on('line', line => {
        console.log(line);
        const ready = /^TRACE (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
        if (!opened && ready && process.env.TRACE_NO_OPEN !== '1') {
          opened = true;
          openBrowser(ready[1]);
        }
      });
    }
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', terminate);
    child.once('error', error => fail(Error(hint + ' ' + error.message)));
    child.once('close', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      if (code === 0) done();
      else if (signal) fail(Error('Процесс остановлен по сигналу ' + signal));
      else fail(Error(hint));
    });
  });
}

async function start() {
  const args = argumentsForTrace(process.argv.slice(2));
  checkTools();
  if (process.env.TRACE_HOME) process.env.TRACE_HOME = resolve(process.env.TRACE_HOME);
  const port = process.env.TRACE_PORT;
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) > 65535)) {
    throw Error('Выберите TRACE_PORT от 1 до 65535 или задайте 0 для свободного порта.');
  }
  const lock = join(root, 'package-lock.json');
  if (!existsSync(lock)) throw Error('Нет package-lock.json. Скачайте полный архив TRACE и распакуйте его.');
  const digest = createHash('sha256').update(await readFile(lock)).digest('hex');
  const marker = join(root, '.trace', 'installed.sha256');
  const previous = await readFile(marker, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const installed = ['.package-lock.json', 'vite/package.json', 'tsx/package.json', 'vitest/package.json']
    .every(path => existsSync(join(root, 'node_modules', path)));
  if (digest !== previous || !installed) {
    console.log('Устанавливаю зависимости TRACE…');
    await mkdir(join(root, '.trace'), { recursive: true });
    await run('npm', ['ci', '--include=dev', '--cache', '.trace/npm-cache', '--no-fund', '--no-audit'],
      'Проверьте доступ к реестру npm и наличие места на диске. Повторите запуск.');
    await writeFile(marker, digest);
  }
  console.log('Собираю интерфейс TRACE…');
  await run('npm', ['run', 'build'],
    'Сборка не удалась. Проверьте сообщение выше. Для переустановки удалите .trace/installed.sha256 и повторите запуск.');
  await run(process.execPath, ['--import', 'tsx', 'scripts/trace.ts', ...args],
    args[0] === '--project'
      ? 'Проверьте корень Git-проекта, локальные TypeScript и Vitest 4.x. Подробнее в docs/install.md.'
      : 'Проверьте порт и права на папку данных TRACE_HOME. Подробнее в docs/install.md.');
}

start().catch(error => {
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    console.error('Нет доступа к файлам установки. Перенесите TRACE в доступную для записи папку.');
  }
  console.error(error.message);
  process.exitCode = 1;
});
