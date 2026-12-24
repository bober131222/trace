import { registerCodex } from './studio-codex.js';
import { registerStudio } from './studio.js';
import { registerAgents } from './studio-agents.js';
import { feedback, propose, runReview, readFresh, status } from './protocol.js';
import { makeReport, fileDiff } from './report.js';
import Fastify from 'fastify';
import serve from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, watch, type FSWatcher } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { DraftConflict, History, type Run, type Task } from './history.js';
import { inspectProject, snapshotProject } from './project.js';
import { readIncoming, writeExchange } from './integration.js';
import { compareCriteria } from './criteria.js';
import { compare } from './compare.js';
import { parsePlan } from './plan.js';
import { RunnerError, runTests } from './runner.js';
import { WatchError, watchSources } from './watch.js';
import { nativeReview, readTaskPlan, taskName } from './native.js';
import { setExample } from './demo.js';

export type State = {
  project: string;
  root: string;
  demo: boolean;
  trusted: boolean;
  busy: boolean;
  tasks: { id: string; title: string }[];
  task?: ReturnType<History['get']>;
  stale: boolean;
  warning?: string;
};
export type Sources = { before: Record<string, string>; after: Record<string, string> };
export type Workspace = ReturnType<History['workspace']> & {
  project: string;
  projectId: string;
  demo: boolean;
  trusted: boolean;
  busy: boolean;
  generation: number;
  generationAvailable: boolean;
};
type Options = {
  project: string;
  database: string;
  demo?: boolean;
  ui?: string;
  timeoutMs?: number;
  watch?: typeof watchSources;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const revision = z.number().int().positive();
const idSchema = z.string().uuid();
const variant = z.enum(['boundary', 'double', 'correct']);

// A hint to refresh an open report, never a proof of freshness. Do not start
// tests, read file contents or depend on a working watcher to serve the API.
function workspaceEvents(root: string) {
  const recursive = process.platform === 'darwin' || process.platform === 'win32';
  const handles = new Map<string, FSWatcher>();
  const state = { generation: 0, generationAvailable: true };
  const ignored = /(^|\/)(?:\.git|node_modules)(?:\/|$)|^\.trace\/(?:approved\.json|report\.json|v2\/(?:[a-f0-9]{64}\.json|\.[\w-]+\.tmp))$/;
  function close() {
    state.generationAvailable = false;
    for (const handle of handles.values()) handle.close();
    handles.clear();
  }
  function failed() {
    if (!state.generationAvailable) return;
    state.generation++;
    close();
  }
  function subscribe(dir: string) {
    if (handles.size >= 10000) throw Error('Too many directories');
    const handle = watch(dir, { recursive, persistent: false }, (event, name) => {
      if (!state.generationAvailable || handles.get(dir) !== handle) return;
      if (!name) {
        if (recursive) state.generation++;
        else failed(); // A renamed directory may now be missing a subscription.
        return;
      }
      const path = join(dir, name);
      const file = relative(root, path).split(sep).join('/');
      if (ignored.test(file)) return;
      state.generation++;
      if (recursive || event !== 'rename') return;
      try {
        if (handles.has(path)) {
          for (const [location, old] of handles) {
            if (location === path || location.startsWith(path + sep)) {
              handles.delete(location);
              old.close();
            }
          }
        }
        if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) subscribe(path);
      } catch {
        failed();
      }
    });
    handles.set(dir, handle);
    handle.on('error', failed);
    // On Linux subscribe explicitly, avoiding traversal into dependencies
    // and links. Only a newly created subtree is walked after startup.
    if (!recursive) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !ignored.test(entry.name)) subscribe(join(dir, entry.name));
      }
    }
  }
  try {
    subscribe(root);
  } catch {
    failed();
  }
  return { state, close };
}

export async function server(options: Options) {
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  const project = await inspectProject(options.project);
  const { root } = project;
  const db = new History(options.database, root);
  const channel = db.channel();
  const projectId = db.projectId();
  const key = db.snapshotKey();
  const snapshot = (testFile: string) => snapshotProject(root, testFile, key);
  let trusted = false;
  let active: AbortController | undefined;
  let activeId: string | undefined;
  let locked = false;
  let warning: string | undefined;
  let importWarning: string | undefined;
  let queue = Promise.resolve();
  function syncDraft() {
    queue = queue.then(async () => {
      try {
        const incoming = await readIncoming(root);
        if (incoming) db.import(incoming.plan, incoming);
        importWarning = undefined;
      } catch (e) {
        importWarning = message(e);
      }
    });
    return queue;
  }
  await syncDraft();
  const events = workspaceEvents(root);
  let ticking = false;
  const timer = setInterval(() => {
    if (locked || ticking) return;
    ticking = true;
    void syncDraft().finally(() => {
      ticking = false;
    });
  }, 500);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    events.close();
    await queue;
    active?.abort();
    db.close();
  });
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      );
    const { host, origin } = req.headers;
    if (
      !host ||
      !/^127\.0\.0\.1(:\d+)?$/.test(host) ||
      (origin && origin !== 'http://' + host) ||
      (req.method === 'POST' &&
        (!origin ||
          req.headers['x-trace'] !== 'review' ||
          !req.headers['content-type']?.startsWith('application/json')))
    ) {
      return reply.code(403).send({ error: 'Откройте TRACE по локальной ссылке из терминала' });
    }
  });
  app.setErrorHandler((e, req, reply) =>
    reply.code(e instanceof DraftConflict ? 409 : 400).send({ error: message(e) }),
  );
  registerStudio(app, projectId, options.database, root, key);
  const usage = registerAgents(app, projectId, options.database);
  registerCodex(app, projectId, usage, { root });
  if (options.ui) await app.register(serve, { root: options.ui, dotfiles: 'deny' });

  app.get('/api/workspace', async (): Promise<Workspace> => ({
    project: project.name,
    projectId,
    demo: !!options.demo,
    trusted,
    busy: locked,
    ...events.state,
    ...db.workspace(),
  }));

  app.get<{ Querystring: { id?: string } }>('/api/state', async (req) => {
    let notice = importWarning ?? warning;
    const tasks = db.list();
    const id = req.query.id || tasks[0]?.id;
    const task = id ? db.get(id) : undefined;
    const last = task?.runs[0];
    const version = task?.versions[0];
    let stale = !!last;
    if (last && version && !last.invalidated && last.version === version.number) {
      try {
        stale = (await snapshot(version.plan.testFile)).fingerprint !== last.fingerprint;
      } catch (e) {
        notice = message(e);
      }
    }
    return {
      project: project.name,
      root,
      demo: !!options.demo,
      trusted,
      busy: locked,
      tasks,
      task,
      stale,
      warning: notice,
    } satisfies State;
  });
  app.get<{ Querystring: { id: string; runId: string } }>('/api/files', async (req) => {
    const task = db.get(req.query.id);
    const run = task.runs.find((r) => r.id === req.query.runId);
    if (!run) throw Error('Запуск не найден');
    if (!run.fingerprint) throw Error('Для этой попытки нет снимка кода');
    const version = task.versions.find((v) => v.number === run.version)!;
    return { before: db.files(version.fingerprint), after: db.files(run.fingerprint) } satisfies Sources;
  });

  const taskQuery = z.strictObject({ taskId: taskName.default('default') });
  app.get('/api/status', async (req) => status(db, taskQuery.parse(req.query).taskId));
  app.get('/api/channel', async (req) => readFresh(project, db, taskQuery.parse(req.query).taskId));
  app.get('/api/report', async (req) => makeReport(root, db, req.query));
  app.get('/api/diff', async (req) => fileDiff(root, db, req.query));
  app.get('/api/review', async (req) => {
    const { taskId, base, runId } = z
      .strictObject({
        taskId: taskName.default('default'),
        base: z.enum(['accepted', 'previous']).default('accepted'),
        runId: idSchema.optional(),
      })
      .parse(req.query);
    return nativeReview(root, db, taskId, base, runId);
  });

  async function execute(task: Task, signal: AbortSignal) {
    const { plan, number } = task.versions[0];
    const run: Run = {
      id: randomUUID(),
      created: Date.now(),
      duration: 0,
      version: number,
      fingerprint: '',
      observations: [],
      report: compare(plan, []),
      invalidated: true,
      failure: 'running',
    };
    run.report.issues.unshift('Нет завершённого результата проверки.');
    // Reserve chronological order even if another server finishes first.
    db.begin(task.id, run);
    activeId = run.id;
    let initial: Awaited<ReturnType<typeof snapshot>> | undefined;
    let watcher: ReturnType<typeof watchSources> | undefined;
    let phase: 'snapshot_failed' | 'watch_failed' | 'vitest_failed' = 'snapshot_failed';
    let reason = '';
    let incomplete = false;
    try {
      initial = await snapshot(plan.testFile);
      run.fingerprint = initial.fingerprint;
      phase = 'watch_failed';
      const criteria = { scope: plan.testFile, tests: [], plan };
      run.criteria = compareCriteria(
        { ...criteria, files: db.files(task.versions[0].fingerprint) },
        { ...criteria, files: initial.files, paths: initial.paths },
      );
      watcher = (options.watch ?? watchSources)(root, initial.paths, initial.directories);
      phase = 'vitest_failed';
      run.observations = await runTests(project, plan, {
        signal,
        timeoutMs: options.timeoutMs,
        onIncomplete() {
          incomplete = true;
        },
      });
      phase = 'snapshot_failed';
      const end = await snapshot(plan.testFile);
      phase = 'watch_failed';
      if (watcher.changed() || initial.fingerprint !== end.fingerprint) {
        run.failure = 'changed';
        reason = 'Исходники изменились во время проверки. Запустите ещё раз.';
      } else {
        delete run.failure;
      }
    } catch (e) {
      if (e instanceof RunnerError) {
        run.failure = e.code;
        reason = e.message;
      } else if (phase === 'watch_failed' || e instanceof WatchError) {
        run.failure = 'watch_failed';
        reason = (e instanceof WatchError ? e : new WatchError(e)).message;
      } else {
        run.failure = phase;
        reason =
          phase === 'snapshot_failed'
            ? 'Не удалось получить полный снимок проекта. Проверьте файлы и доступ к ним.'
            : 'Не удалось выполнить Vitest или прочитать наблюдения.';
      }
    } finally {
      watcher?.close();
    }
    if (signal.aborted) {
      run.failure = 'cancelled';
      reason = 'Проверка отменена';
    }
    run.duration = Date.now() - run.created;
    run.invalidated = !!run.failure;
    if (run.failure) {
      run.observations = [];
      // A changed line can contain the very exception text that the runner
      // suppresses. Keep source excerpts out of failed adapter reports.
      if (run.criteria)
        run.criteria.changes = run.criteria.changes.map((change) => ({
          ...change,
          before: null,
          after: null,
        }));
    }
    run.report = compare(plan, run.observations);
    if (incomplete) {
      run.report.status = 'unverified';
      run.report.issues.unshift('Vitest пропустил часть проверок. Проверьте выбор тестов.');
    }
    if (reason) run.report.issues.unshift(reason);
    activeId = undefined;
    if (db.finish(task.id, run, initial)) await publish('report', { ...run, plan });
    return run;
  }
  async function publish(name: 'approved' | 'report', value: unknown) {
    warning = undefined;
    try {
      await writeExchange(root, name, value);
    } catch (e) {
      warning = 'Сохранено в SQLite, не удалось обновить файл Codex. ' + message(e);
    }
  }
  app.post<{ Body: Record<string, unknown> }>('/api/:action', async (req) => {
    const { action } = req.params as { action: string };
    const body = req.body;
    if (action === 'cancel') {
      const { runId } = z.strictObject({ runId: idSchema }).parse(body);
      if (!active || activeId !== runId) throw Error('Этот запуск не выполняется');
      active.abort();
      return { ok: true };
    }
    if (action === 'ready')
      return { queued: db.channel().ready(body as Parameters<ReturnType<History['channel']>['ready']>[0]) };
    if (action === 'feedback') return feedback(db, body);
    if (action === 'stop') {
      const { taskId } = z.strictObject({ taskId: taskName }).parse(body);
      channel.stop(taskId);
      return { ok: true };
    }
    if (locked) throw Error('Дождитесь завершения текущей операции');
    locked = true;
    try {
      if (action === 'trust') {
        z.strictObject({}).parse(body);
        trusted = true;
        return { ok: true };
      }
      if (action === 'propose') return await propose(project, db, body);
      if (action === 'check') {
        if (!trusted) throw Error('Сначала подтвердите доверие проекту');
        const checkOptions = z
          .strictObject({ taskId: taskName.optional(), scope: z.string().optional() })
          .parse(body);
        active = new AbortController();
        return await runReview(project, db, {
          onFinish: () => {
            activeId = undefined;
          },
          onStart: (r) => {
            activeId = r.id;
          },
          ...checkOptions,
          signal: active.signal,
          timeoutMs: options.timeoutMs,
        });
      }
      if (action === 'approve-criteria' || action === 'accept-check') {
        const identity = z.strictObject({ taskId: taskName, runId: idSchema, revision });
        const input = (
          action === 'approve-criteria' ? identity.extend({ afterId: z.string().min(1) }) : identity
        ).parse(body);
        const snapshot = await snapshotProject(root, null, key);
        return db.decideNative(input, snapshot, await readTaskPlan(root, input.taskId));
      }
      if (action === 'save') {
        await syncDraft();
        const id = body.id === undefined ? undefined : idSchema.parse(body.id);
        const saved = db.save(parsePlan(body.plan), id, {
          baseRevision: revision.optional().parse(body.baseRevision),
          baseDraft: body.baseDraft === undefined ? undefined : parsePlan(body.baseDraft),
        });
        return { id: saved, revision: db.get(saved).revision };
      }
      if (action === 'resolve') {
        await syncDraft();
        return {
          revision: db.resolve(
            idSchema.parse(body.id),
            idSchema.parse(body.proposalId),
            z.enum(['keep', 'apply']).parse(body.decision),
            revision.parse(body.baseRevision),
          ),
        };
      }
      if (action === 'example' && options.demo) {
        await setExample(root, variant.parse(body.variant));
        return { ok: true };
      }
      const id = idSchema.parse(body.id);
      if (action === 'approve') {
        await syncDraft();
        const plan = parsePlan(body.plan);
        const baseline = await snapshot(plan.testFile);
        const result = db.approve(id, plan, baseline, revision.optional().parse(body.baseRevision));
        await publish('approved', plan);
        return result;
      }
      const task = db.get(id);
      const version = task.versions[0];
      if (!version || body.version !== version.number) throw Error('Проверьте утверждённую версию плана');
      if (action === 'run') {
        if (!trusted) throw Error('Сначала подтвердите доверие проекту');
        active = new AbortController();
        return await execute(task, active.signal);
      }
      if (action === 'accept') {
        const current = await snapshot(version.plan.testFile);
        db.accept(id, idSchema.parse(body.runId), current);
        return { ok: true };
      }
      throw Error('Неизвестная операция');
    } finally {
      locked = false;
      active = undefined;
      activeId = undefined;
    }
  });
  return app;
}
