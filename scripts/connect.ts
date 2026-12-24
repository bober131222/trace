import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connector } from '../src/studio-service.js';

async function main() {
  const home = process.env.TRACE_HOME || join(homedir(), '.trace-review');
  await mkdir(home, { recursive: true, mode: 0o700 });
  const app = await connector({
    database: join(home, 'connector.sqlite'),
    ui: fileURLToPath(new URL('../dist/', import.meta.url)),
  });
  const address = await app.listen({ host: '127.0.0.1', port: Number(process.env.TRACE_PORT ?? 4317) });
  console.log('TRACE ' + address);
  console.log(
    `Подключение агентов готово. В Studio укажите порт ${new URL(address).port} и оставьте терминал открытым. Для остановки нажмите Ctrl+C.`,
  );
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      void app.close();
    });
  }
}

main().catch((error) => {
  const next = Number(process.env.TRACE_PORT) === 4318 ? 4317 : 4318;
  console.error(
    error.code === 'EADDRINUSE'
      ? `Порт занят. Запустите node scripts/connect.mjs --port ${next} и выберите порт ${next} в Studio.`
      : 'Не удалось запустить подключение агентов. Проверьте порт и права на папку данных TRACE_HOME.',
  );
  process.exitCode = 1;
});
