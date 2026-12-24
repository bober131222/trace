import Fastify from 'fastify';
import serve from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { History, type Run, type Task } from './history.js';
import { inspectProject, snapshotProject } from './project.js';
import { readDraft, writeExchange } from './integration.js';
import { compare } from './compare.js';
import { parsePlan } from './plan.js';
import { runTests } from './runner.js';
import { watchSources } from './watch.js';
import { setExample } from './demo.js';

export type State = {
  project: string;
  root: string;
  demo: boolean;
  trusted: boolean;
  busy: boolean;
  tasks: { id: string; title: string }[];
  task?: Task;
  stale: boolean;
  warning?: string;
};
export type Sources = { before: Record<string, string>; after: Record<string, string> };
type Options = { project: string; database: string; demo?: boolean; ui?: string; timeoutMs?: number };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const idSchema = z.string().uuid();
const variant = z.enum(['boundary', 'double', 'correct']);

export async function server(options: Options) {
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  const project = await inspectProject(options.project);
  const { root } = project;
  const db = new History(options.database, root);
  let trusted = false;
  let active: AbortController | undefined;
  let locked = false;
  let warning: string | undefined;
  app.addHook('onClose', async () => {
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
  app.setErrorHandler((e, req, reply) => reply.code(400).send({ error: message(e) }));
  if (options.ui) await app.register(serve, { root: options.ui, dotfiles: 'deny' });

  async function syncDraft() {
    const plan = await readDraft(root);
    if (plan) return db.import(plan);
  }
  app.get<{ Querystring: { id?: string } }>('/api/state', async (req) => {
    let notice = warning;
    try {
      await syncDraft();
    } catch (e) {
      notice = message(e);
    }
    const tasks = db.list();
    const id = req.query.id || tasks[0]?.id;
    const task = id ? db.get(id) : undefined;
    const last = task?.runs[0];
    const version = task?.versions[0];
    let stale = !!last;
    if (last && version && !last.invalidated && last.version === version.number) {
      try {
        stale = (await snapshotProject(root, version.plan.testFile)).fingerprint !== last.fingerprint;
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
    const version = task.versions.find((v) => v.number === run.version)!;
    return { before: db.files(version.fingerprint), after: db.files(run.fingerprint) } satisfies Sources;
  });

  async function execute(task: Task, signal: AbortSignal) {
    const { plan, number } = task.versions[0];
    const start = Date.now();
    const initial = await snapshotProject(root, plan.testFile);
    const watch = watchSources(root, Object.keys(initial.files));
    try {
      let observations: Run['observations'] = [];
      let error = '';
      let invalidated = false;
      try {
        observations = await runTests(project, plan, { signal, timeoutMs: options.timeoutMs });
        const end = await snapshotProject(root, plan.testFile);
        invalidated = watch.changed() || initial.fingerprint !== end.fingerprint;
        if (invalidated) error = 'Исходники изменились во время проверки. Запустите ещё раз.';
      } catch (e) {
        error = message(e);
      }
      if (signal.aborted) error = 'Проверка отменена';
      const report = compare(plan, error ? [] : observations);
      if (error) report.issues.unshift(error);
      const run: Run = {
        id: randomUUID(),
        created: start,
        duration: Date.now() - start,
        version: number,
        fingerprint: initial.fingerprint,
        invalidated,
        observations,
        report,
      };
      db.record(task.id, run, initial);
      await publish('report', { ...run, plan });
      return run;
    } finally {
      watch.close();
    }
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
      active?.abort();
      return { ok: true };
    }
    if (locked) throw Error('Дождитесь завершения текущей операции');
    locked = true;
    try {
      if (action === 'trust') {
        trusted = true;
        return { ok: true };
      }
      if (action === 'save') {
        await syncDraft();
        const key = body.id ? idSchema.parse(body.id) : undefined;
        if (key && JSON.stringify(db.get(key).draft) !== JSON.stringify(body.baseDraft))
          throw Error('Черновик изменился. Откройте свежую версию перед сохранением');
        return { id: db.save(parsePlan(body.plan), key) };
      }
      if (action === 'example' && options.demo) {
        await setExample(root, variant.parse(body.variant));
        return { ok: true };
      }
      const id = idSchema.parse(body.id);
      if (action === 'approve') {
        await syncDraft();
        const plan = parsePlan(body.plan);
        const snapshot = await snapshotProject(root, plan.testFile);
        const result = db.approve(id, plan, snapshot);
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
        const snapshot = await snapshotProject(root, version.plan.testFile);
        db.accept(id, idSchema.parse(body.runId), snapshot.fingerprint);
        return { ok: true };
      }
      throw Error('Неизвестная операция');
    } finally {
      locked = false;
      active = undefined;
    }
  });
  return app;
}
