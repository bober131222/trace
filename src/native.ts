import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve, relative, sep } from 'node:path';
import type { History } from './history.js';
import { inspectProject, snapshotProject } from './project.js';
import { RunnerError, runNativeTests, type Suite } from './runner.js';
import { WatchError, watchSources } from './watch.js';

export type NativeRun = {
  id: string;
  created: number;
  duration: number;
  scope: string | null;
  fingerprint?: string;
  status: 'passed' | 'failed' | 'unverified';
  tests: Suite['tests'];
  issues: string[];
};

async function validateScope(root: string, requested: string | null) {
  if (requested === null || requested === '.') return null;
  const invalid = () => new Error('Область проверки должна указывать на файл или каталог внутри проекта.');
  if (
    !requested.trim() ||
    requested.startsWith('-') ||
    isAbsolute(requested) ||
    /[\x00-\x1f]/.test(requested) ||
    requested.split(/[\\/]/).some((part) => ['..', '.git', '.trace', 'node_modules'].includes(part))
  )
    throw invalid();
  const target = resolve(root, requested);
  if ((await realpath(target).catch(() => null)) !== target) throw invalid();
  const info = await stat(target);
  if (!info.isFile() && !info.isDirectory()) throw invalid();
  return relative(root, target).split(sep).join('/') || null;
}

// The CLI checks explicit trust before opening the project. A passing test
// suite is evidence about this scope, never a human acceptance decision.
export async function checkProject(
  project: Awaited<ReturnType<typeof inspectProject>>,
  db: History,
  options: { scope?: string; signal?: AbortSignal; timeoutMs?: number } = {},
) {
  const scope =
    options.scope === undefined ? db.nativeScope() : await validateScope(project.root, options.scope);
  const run: NativeRun = {
    id: randomUUID(),
    created: Date.now(),
    duration: 0,
    scope,
    status: 'unverified',
    tests: [],
    issues: ['running'],
  };
  db.beginNative(run);
  const snapshot = () => snapshotProject(project.root, null, db.snapshotKey());
  let before: Awaited<ReturnType<typeof snapshot>> | undefined;
  let watcher: ReturnType<typeof watchSources> | undefined;
  let phase = 'scope_unavailable';
  try {
    if (options.scope === undefined) await validateScope(project.root, scope);
    phase = 'snapshot_failed';
    before = await snapshot();
    run.fingerprint = before.fingerprint;
    watcher = watchSources(project.root, before.paths, before.directories);
    phase = 'vitest_failed';
    const result = await runNativeTests(project, scope, options);
    run.tests = result.tests;
    run.issues = result.issues;
    phase = 'snapshot_failed';
    const after = await snapshot();
    if (watcher.changed() || before.fingerprint !== after.fingerprint) run.issues.push('changed');
    else if (run.tests.some((t) => t.status === 'failed')) run.status = 'failed';
    else if (!run.issues.length && run.tests.length && run.tests.every((t) => t.status === 'passed'))
      run.status = 'passed';
  } catch (error) {
    run.issues = [
      error instanceof WatchError ? 'watch_failed' : error instanceof RunnerError ? error.code : phase,
    ];
  } finally {
    watcher?.close();
  }
  if (options.signal?.aborted) {
    run.status = 'unverified';
    run.issues = ['cancelled'];
  }
  run.duration = Date.now() - run.created;
  db.finishNative(run, before);
  return run;
}
