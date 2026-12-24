import { lstatSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { snapshotProject } from './project.js';

export type AutoStatus = {
  state: 'starting' | 'idle' | 'waiting' | 'running' | 'stopped' | 'watch_failed' | 'trust_required';
  scans: number;
  error?: string;
};
type Options = {
  root: string;
  key: Uint8Array;
  delayMs: number;
  signal: AbortSignal;
  trustPaths?: string[];
  run: (fingerprint: string, signal: AbortSignal) => Promise<void>;
  notify: (status: AutoStatus) => void;
};

const ignored =
  /(^|\/)(?:\.git|\.trace|node_modules|coverage|build|dist|out|\.next|\.turbo|\.cache|\.vite)(?:\/|$)/;
const recursive = process.platform === 'darwin';
const source = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|lock|snap)$/i;
const config =
  /^(?:(?:vite|vitest)(?:\.[\w-]+)*\.(?:config|workspace|setup)(?:\.[\w-]+)*\.[cm]?[jt]sx?|setupTests\.[cm]?[jt]sx?|(?:ts|js)config(?:\.[\w-]+)*\.jsonc?|package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|\.env(?:\..*)?|\.npmrc|\.yarnrc(?:\.yml)?)$/i;
type Snapshot = Awaited<ReturnType<typeof snapshotProject>>;

function stamp(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return;
  const id = stat.dev + ':' + stat.ino;
  return stat.isDirectory() ? id : id + ':' + stat.ctimeNs;
}

// A changed manifest or replaced installation needs fresh consent. Never
// recurse into node_modules: cache writes are normal during a Vitest run.
function boundary(root: string) {
  return JSON.stringify([
    realpathSync(root),
    ...[
      '.',
      '.git',
      '.npmrc',
      '.yarnrc',
      'node_modules',
      'node_modules/.package-lock.json',
      'node_modules/.modules.yaml',
      'node_modules/vitest/package.json',
      'node_modules/vitest/vitest.mjs',
      'node_modules/typescript/package.json',
    ].map((path) => stamp(join(root, path))),
  ]);
}

export async function startAuto({ root, key, signal, notify, run, delayMs, trustPaths = [] }: Options) {
  const watchers = new Map<string, { handle: FSWatcher; id: string }>();
  let scans = 0;
  let closed = false;
  let starting = true;
  let retried = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let last: string | undefined;
  let trusted: string;
  let trustFiles: string | undefined;
  let known = new Map<string, string>();
  let referenced = new Set<string>();
  const report = (state: AutoStatus['state'], error?: string) =>
    notify({ state, scans, ...(error ? { error } : {}) });
  function close(state: 'stopped' | 'watch_failed' | 'trust_required', error?: string) {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', cancel);
    clearTimeout(timer);
    controller?.abort();
    for (const { handle } of watchers.values()) handle.close();
    watchers.clear();
    report(state, error);
  }
  function cancel() {
    close('stopped');
  }
  function distrust() {
    close('trust_required', 'Изменились условия запуска. Подтвердите доверие проекту заново.');
  }
  function failed() {
    close('watch_failed', 'Наблюдение остановлено. Проверьте проект и повторите запуск вручную.');
  }
  function valid() {
    if (closed) return false;
    try {
      // The first successful discovery can add arbitrary setup files. Check
      // against their pre-run metadata, even if an event was missed.
      const unchanged =
        starting ||
        trustPaths.every((path) => known.has(path) && stamp(join(root, path)) === known.get(path));
      if (unchanged && boundary(root) === trusted) return true;
    } catch {
      /* Missing or replaced root. */
    }
    distrust();
    return false;
  }

  function schedule(edit: boolean) {
    if (closed) return;
    if (edit) {
      generation++;
      controller?.abort();
    }
    const first = !pending;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      pump();
    }, delayMs);
    if (first) report('waiting');
  }

  function event(folder: string, name: string | null) {
    if (closed || starting) return;
    try {
      if (folder === '..') {
        if (!name || name === basename(root)) valid();
        return;
      }
      if (!name) {
        schedule(false);
        return;
      }
      const path = join(folder, name).split('\\').join('/');
      if (ignored.test(path)) {
        if (
          path === 'node_modules' ||
          path === '.git' ||
          /^node_modules\/(?:\.package-lock\.json|\.modules\.yaml|(?:vitest|typescript)\/(?:package\.json|vitest\.mjs))$/.test(
            path,
          )
        )
          valid();
        return;
      }
      const next = stamp(join(root, path));
      if (path === '.npmrc' || path === '.yarnrc') {
        valid();
        return;
      }
      if (next === known.get(path)) return;
      if (trustPaths.includes(path) || config.test(basename(path))) return distrust();
      // Optional resources (e.g. existsSync('fixture.txt')) have no stamp
      // until their first creation. Unrelated generated files stay ignored.
      if (
        known.has(path) || referenced.has(path) || source.test(path) ||
        (next && lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory())
      ) schedule(true);
    } catch {
      failed();
    }
  }

  // macOS has a native subtree event stream. On Linux recursion would also
  // traverse node_modules and symlinks, so watch source directories only.
  function listen(dir: string, location: string, id: string) {
    if (recursive && dir !== '' && dir !== '..') return;
    const old = watchers.get(dir);
    if (old?.id === id) return;
    old?.handle.close();
    const handle = watch(location, { recursive: recursive && dir === '' }, (_, name) => event(dir, name));
    handle.on('error', failed);
    watchers.set(dir, { id, handle });
  }
  function subscribe(snapshot: Snapshot) {
    const folders = new Set(
      snapshot.directories
        .map((d) => (d === '.' ? '' : d.replace(/\/$/, '')))
        .filter((d) => !ignored.test(d)),
    );
    folders.add('..');
    const next = new Map<string, string>();
    for (const dir of folders) {
      const location = dir === '..' ? dirname(root) : join(root, dir);
      const id = stamp(location);
      if (!id) throw Error('missing directory');
      next.set(dir, id);
      listen(dir, location, id);
    }
    for (const [dir, watcher] of watchers) {
      if (folders.has(dir)) continue;
      watcher.handle.close();
      watchers.delete(dir);
    }
    for (const file of snapshot.watched) {
      if (ignored.test(file)) continue;
      const id = stamp(join(root, file));
      if (id) next.set(file, id);
    }
    snapshot.scan.verify();
    const settings = JSON.stringify([...next].filter(([path]) => config.test(basename(path))));
    if (trustFiles !== undefined && settings !== trustFiles) return distrust();
    trustFiles = settings;
    known = next;
    referenced = snapshot.referenced;
  }

  async function check() {
    const start = generation;
    if (!valid()) return;
    scans++;
    let snapshot: Snapshot;
    try {
      snapshot = await snapshotProject(root, null, key);
      if (!valid() || start !== generation) return;
      subscribe(snapshot);
      retried = false;
    } catch {
      // Editors can replace a file before the kernel delivers its event.
      if (valid() && start === generation) {
        if (retried) failed();
        else {
          retried = true;
          schedule(false);
        }
      }
      return;
    }
    if (!valid() || snapshot.fingerprint === last) return;
    // Once a newer attempt begins, an older success cannot suppress a
    // fresh result when that attempt is cancelled and the edit is reverted.
    last = undefined;
    controller = new AbortController();
    report('running');
    try {
      if (closed) return;
      await run(snapshot.fingerprint, controller.signal);
      if (valid() && !controller.signal.aborted) last = snapshot.fingerprint;
    } catch {
      if (!controller.signal.aborted) failed();
    } finally {
      controller = undefined;
    }
  }

  function pump() {
    if (closed || running || !pending || timer) return;
    pending = false;
    running = check().finally(() => {
      running = undefined;
      if (closed) return;
      if (pending) pump();
      else report('idle');
    });
  }

  const auto = {
    ready: () => schedule(false),
    async stop() {
      cancel();
      await running;
    },
  };
  if (signal.aborted) cancel();
  else {
    signal.addEventListener('abort', cancel, { once: true });
    report('starting');
    if (closed) return auto;
    try {
      trusted = boundary(root);
      listen('', root, stamp(root)!);
      listen('..', dirname(root), stamp(dirname(root))!);
      scans++;
      const initial = await snapshotProject(root, null, key);
      if (valid()) subscribe(initial);
      starting = false;
      if (valid()) report('idle');
    } catch {
      failed();
    }
  }
  return auto;
}
