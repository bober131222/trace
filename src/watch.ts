import { lstatSync, watch } from 'node:fs';
import { join, dirname, basename } from 'node:path';

export class WatchError extends Error {
  constructor(cause: unknown) {
    const code = (cause as NodeJS.ErrnoException)?.code;
    const hint =
      code === 'EMFILE' || code === 'ENFILE'
        ? '(' + code + ') Достигнут лимит открытых файлов. Закройте лишние процессы и повторите проверку.'
        : 'Проверьте доступ к каталогам проекта и повторите проверку.';
    super('Сбой наблюдения за файлами. ' + hint, { cause });
  }
}

// Check inode timestamps too. macOS can deliver events from before subscription
// or after the final snapshot. A directory timestamp covers transient new files.
export function watchSources(root: string, files: string[], directories: string[] = [], subscribe = watch) {
  let dirty = false;
  let failure: WatchError | undefined;
  const folders = new Map<string, Map<string, bigint>>();
  const watchers: ReturnType<typeof watch>[] = [];
  const close = () => watchers.splice(0).forEach((w) => w.close());
  function track(dir: string, name: string) {
    if (!folders.has(dir)) folders.set(dir, new Map());
    folders.get(dir)!.set(name, lstatSync(join(dir, name), { bigint: true }).ctimeNs);
  }
  function check(dir: string, name: string, before: bigint) {
    try {
      if (lstatSync(join(dir, name), { bigint: true }).ctimeNs !== before) dirty = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') dirty = true;
      else failure ??= new WatchError(e);
    }
  }
  try {
    for (const dir of directories) track(join(root, dir), '.');
    for (const file of files) track(join(root, dirname(file)), basename(file));
    for (const [dir, names] of folders) {
      const watcher = subscribe(dir, { persistent: false }, (_, name) => {
        if (name && names.has(name)) check(dir, name, names.get(name)!);
        if (names.has('.')) check(dir, '.', names.get('.')!);
      });
      watcher.on('error', (e) => {
        failure ??= new WatchError(e);
      });
      watchers.push(watcher);
    }
  } catch (e) {
    close();
    throw new WatchError(e);
  }
  return {
    changed() {
      for (const [dir, names] of folders) for (const [name, time] of names) check(dir, name, time);
      if (failure) throw failure;
      return dirty;
    },
    close,
  };
}
