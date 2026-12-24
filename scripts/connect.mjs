import { launch, launcherError } from './launcher.mjs';

try {
  if (process.argv.length > 2) throw Error('Запустите node scripts/connect.mjs без аргументов.');
  await launch({ connector: true });
} catch (error) {
  launcherError(error);
}
