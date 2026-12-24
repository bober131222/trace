import { lstatSync, watch } from 'node:fs';
import { join, dirname, basename } from 'node:path';

// macOS can deliver events from before subscription. Compare inode timestamps
// so a delayed notification cannot invalidate the next run. Endpoint content
// snapshots also detect files added/deleted outside the watched directories.
export function watchSources(root: string, files: string[]) {
  let dirty = false;
  const folders = new Map<string, Map<string, bigint>>();
  for (const file of files) {
    const folder = join(root, dirname(file));
    if (!folders.has(folder)) folders.set(folder, new Map());
    folders.get(folder)!.set(basename(file), lstatSync(join(root, file), { bigint: true }).ctimeNs);
  }
  const watchers: ReturnType<typeof watch>[] = [];
  const close = () => watchers.forEach((w) => w.close());
  function check(dir: string, name: string, before: bigint) {
    try {
      if (lstatSync(join(dir, name), { bigint: true }).ctimeNs !== before) dirty = true;
    } catch {
      dirty = true;
    }
  }
  try {
    for (const [dir, names] of folders) {
      const watcher = watch(dir, { persistent: false }, (_, name) => {
        if (!name) dirty = true;
        else if (names.has(name)) check(dir, name, names.get(name)!);
      });
      watcher.on('error', () => {
        dirty = true;
      });
      watchers.push(watcher);
    }
  } catch (e) {
    close();
    throw e;
  }
  return {
    changed() {
      for (const [dir, names] of folders) for (const [name, time] of names) check(dir, name, time);
      return dirty;
    },
    close,
  };
}
