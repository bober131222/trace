import { watch } from 'node:fs';
import { sep } from 'node:path';
import { selected } from './project.js';

// Snapshots compare endpoints. Keep a sticky flag for an edit that is undone
// between them. An OS watcher error leaves this run unverifiable as well.
export function watchSources(root: string) {
  let dirty = false;
  const watcher = watch(root, { recursive: true, persistent: false }, (_, file) => {
    if (!file || selected(file.split(sep).join('/'))) dirty = true;
  });
  watcher.on('error', () => { dirty = true; });
  return {
    changed: () => dirty,
    close: () => { watcher.close(); },
  };
}
