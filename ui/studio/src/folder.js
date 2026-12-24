import { selectFolder } from './folder-files';

// Vite emits the compiler in its own worker bundle. Until a folder is selected,
// loading Studio does not download or initialize the TypeScript compiler.
export async function scanFolder(files, signal) {
  const cancelled = () => new DOMException('Анализ отменён.', 'AbortError');
  if (signal?.aborted) throw cancelled();
  const selection = selectFolder(files);
  let worker;
  try {
    worker = new Worker(new URL('./folder.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    throw Error('Браузер не разрешил запустить анализатор. Откройте TRACE по HTTPS или на localhost.');
  }
  let abort;
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(cancelled());
      signal?.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(
        () => reject(Error('Анализ занял слишком много времени. Выберите меньшую папку.')),
        60_000,
      );
      worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data));
      worker.onmessageerror = worker.onerror = () =>
        reject(Error('Не удалось запустить анализатор в браузере.'));
      worker.postMessage(selection);
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timeout);
    worker.terminate();
  }
}
