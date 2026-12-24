import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readIncoming } from './integration.js';
import { compareCriteria, type Evidence } from './criteria.js';
import { replay, type Replay } from './replay.js';
import type { Plan } from './plan.js';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve, relative, sep } from 'node:path';
import type { History } from './history.js';
import { gitHeadSnapshot, inspectProject, snapshotProject } from './project.js';
import { RunnerError, runNativeTests, type Suite } from './runner.js';
import { WatchError, watchSources } from './watch.js';

export const taskName = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,119}$/);
export type NativeRun = {
  projectId: string;
  taskId: string;
  title?: string;
  revision: number;
  acceptedId?: string;
  previousId?: string;
  plan?: Plan;
  head?: string;
  gitBase?: string;
  gitBaseUnavailable?: boolean;
  setup?: string[];
  criteria?: ReturnType<typeof compareCriteria>;
  replay?: Replay & { baseId?: string; implementation: string; beforeId: string; afterId: string };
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
  options: {
    taskId?: string;
    expectedFingerprint?: string;
    onFinish?: () => void;
    onStart?: (run: NativeRun) => void;
    scope?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
) {
  const taskId = taskName.parse(options.taskId ?? 'default');
  const scope =
    options.scope === undefined ? db.nativeScope(taskId) : await validateScope(project.root, options.scope);
  const run: NativeRun = {
    id: randomUUID(),
    projectId: db.projectId(),
    taskId,
    title: db.channel().state(taskId).title,
    revision: 0,
    created: Date.now(),
    duration: 0,
    scope,
    status: 'unverified',
    tests: [],
    issues: ['running'],
  };
  db.beginNative(run);
  options.onStart?.(run);
  const snapshot = () => snapshotProject(project.root, null, db.snapshotKey());
  let before: Awaited<ReturnType<typeof snapshot>> | undefined;
  let watcher: ReturnType<typeof watchSources> | undefined;
  let phase = 'scope_unavailable';
  try {
    if (options.scope === undefined) await validateScope(project.root, scope);
    phase = 'snapshot_failed';
    before = await snapshot();
    if (options.expectedFingerprint && before.fingerprint !== options.expectedFingerprint)
      throw Error('Снимок изменился до старта');
    run.fingerprint = before.fingerprint;
    run.head = before.head;
    run.plan = await readTaskPlan(project.root, taskId);
    // A task explicitly started before editing already has an origin. Only
    // implicit first captures need a read-only Git comparison.
    const origin = !run.acceptedId && !db.nativeRecord(taskId) && before.head !== 'unborn';
    const gitBase = origin
      ? await gitHeadSnapshot(project.root, before.head, db.snapshotKey()).catch(() => undefined)
      : undefined;
    if (origin && !gitBase) run.gitBaseUnavailable = true;
    if (gitBase) run.gitBase = gitBase.fingerprint;
    db.captureNative(run, before, gitBase);
    watcher = watchSources(project.root, before.watched, before.directories);
    phase = 'vitest_failed';
    const result = await runNativeTests(project, scope, options);
    run.tests = result.tests;
    run.setup = result.setup;
    run.issues = [...result.issues];
    const record = db.nativeRecord(taskId, run.acceptedId);
    const current: Evidence = {
      scope: run.scope,
      files: before.files,
      tests: run.tests,
      plan: run.plan,
      paths: before.paths,
      setup: run.setup,
    };
    const baseline = record && record.run.id !== run.id ? evidence(record) : { ...current };
    if (!run.acceptedId && record?.run.gitBase) {
      // Only compare sources. The Git commit has never supplied a measured
      // inventory, a trusted runner configuration or a replay candidate.
      baseline.files = db.files(record.run.gitBase);
      baseline.paths = undefined;
    }
    // An initial snapshot is not a measurement. A concurrent worker may
    // have reserved it before Vitest has discovered any test cases.
    if (!run.acceptedId && record && record.run.status === 'unverified' && !record.run.tests.length) {
      baseline.tests = current.tests;
      baseline.setup = current.setup;
    }
    run.criteria = compareCriteria(baseline, current);
    const { beforeId, afterId, changed } = run.criteria;
    const outcome: Replay = !run.acceptedId
      ? { status: 'unavailable', reason: 'no_accepted_baseline', issues: [], tests: [] }
      : run.criteria.incomplete
        ? {
            status: 'unavailable',
            reason: 'incomplete_criteria',
            tests: [],
            issues: ['incomplete_criteria'],
          }
        : !changed
          ? { status: 'unchanged', issues: [], tests: [] }
          : await replay(project, baseline, current, options);
    run.replay = {
      ...outcome,
      baseId: run.acceptedId,
      implementation: before.fingerprint,
      beforeId,
      afterId,
    };

    phase = 'snapshot_failed';
    const after = await snapshot();
    if (
      watcher.changed() ||
      before.fingerprint !== after.fingerprint ||
      !isDeepStrictEqual(run.plan, await readTaskPlan(project.root, taskId))
    )
      run.issues.push('changed');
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
  db.finishNative(run);
  options.onFinish?.();
  return run;
}

export async function readTaskPlan(root: string, taskId: string) {
  const incoming = await readIncoming(root);
  return incoming && (incoming.taskId ?? 'default') === taskId ? incoming.plan : undefined;
}

function evidence(record: NonNullable<ReturnType<History['nativeRecord']>>): Evidence {
  const { run, files, paths } = record;
  return { files, paths, scope: run.scope, tests: run.tests, plan: run.plan, setup: run.setup };
}

export async function nativeReview(
  root: string,
  db: History,
  taskId: string,
  base: 'accepted' | 'previous' = 'accepted',
  runId?: string,
) {
  const latest = db.latestNative(taskId);
  if (!latest) throw Error('Для этой задачи ещё нет проверок');
  const current = db.nativeRecord(taskId, runId ?? latest.id);
  if (!current) throw Error('Запуск этой задачи не найден');
  const { run, accepted, criteriaApproved } = current;
  const previous = base === 'previous' && !!run.previousId;
  const pivot = previous ? run.previousId : run.acceptedId;
  const prior = db.nativeRecord(taskId, pivot);
  const gitBase = !pivot ? prior?.run.gitBase : undefined;
  let stale = true;
  if (
    run.id === latest.id &&
    run.fingerprint &&
    run.projectId === db.projectId() &&
    !run.issues.includes('running') &&
    !run.issues.includes('changed')
  ) {
    try {
      const fresh = await snapshotProject(root, null, db.snapshotKey());
      stale =
        fresh.fingerprint !== run.fingerprint ||
        !isDeepStrictEqual(run.plan, await readTaskPlan(root, taskId)) ||
        db.latestNative(taskId)?.id !== run.id;
    } catch {
      stale = true;
    }
  }
  return {
    projectId: db.projectId(),
    taskId,
    current: run,
    noBaseline: !pivot && !gitBase && prior?.run.id === run.id,
    criteriaBase: run.acceptedId
      ? 'accepted'
      : (previous ? db.nativeRecord(taskId) : prior)?.run.gitBase
        ? 'head'
        : 'initial',
    accepted: accepted ?? undefined,
    criteriaApproved: criteriaApproved ?? undefined,
    baseline: {
      kind: previous ? 'previous' : run.acceptedId ? 'accepted' : gitBase ? 'head' : 'initial',
      head: gitBase ? prior?.run.head : undefined,
      runId: pivot,
      fingerprint: gitBase ?? prior?.run.fingerprint,
      accepted: !previous && run.acceptedId ? prior?.accepted : undefined,
    },
    before: gitBase ? db.files(gitBase) : (prior?.files ?? {}),
    after: current.files,
    stale,
    history: db.nativeHistory(taskId),
  };
}
