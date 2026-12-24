import { launch, launcherError } from './launcher.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length) {
    const [option, port] = args;
    if (args.length !== 2 || option !== '--port' || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)
      throw Error('Укажите порт от 1 до 65535, например node scripts/connect.mjs --port 4318.');
    process.env.TRACE_PORT = port;
  }
  await launch({ connector: true });
} catch (error) {
  launcherError(error);
}
