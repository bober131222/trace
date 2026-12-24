import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch, launcherError } from './launcher.mjs';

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

try {
  await launch({ args: argumentsForTrace(process.argv.slice(2)) });
} catch (error) {
  launcherError(error);
}
