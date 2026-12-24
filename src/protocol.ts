import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { startAuto } from './auto.js';
import type { History } from './history.js';
import { checkProject, nativeReview, readTaskPlan, taskName } from './native.js';
import { inspectProject, snapshotProject } from './project.js';
import { makeReport } from './report.js';

type Project = Awaited<ReturnType<typeof inspectProject>>;
export function status(db: History, taskId: string) {
  return { version: 2, projectId: db.projectId(), taskId, ...db.channel().state(taskId) };
}
export async function propose(project: Project, db: History, input: unknown) {
  const { taskId, title, revision } = z
    .strictObject({
      projectId: z.literal(db.projectId()),
      taskId: taskName,
      title: z.string().trim().min(1).max(4096),
      revision: z.number().int().nonnegative(),
    })
    .parse(input);
  const snapshot = await snapshotProject(project.root, null, db.snapshotKey());
  const plan = await readTaskPlan(project.root, taskId);
  snapshot.scan.verify();
  db.registerOrigin(taskId, title, revision, snapshot, plan);
  return status(db, taskId);
}
export function feedback(db: History, input: unknown) {
  const { taskId, runId, revision, text } = z
    .strictObject({
      projectId: z.literal(db.projectId()),
      taskId: taskName,
      runId: z.string().uuid(),
      revision: z.number().int().positive(),
      text: z.string().min(1),
    })
    .parse(input);
  db.channel().feedback(taskId, runId, revision, text);
  return { ok: true };
}
export async function readFresh(project: Project, db: History, taskId: string) {
  const before = db.channel().state(taskId);
  if (!before.runId || before.publication !== 'published') throw Error('Новый отчёт ещё не опубликован.');
  const result = await db.channel().read(taskId);
  const review = await nativeReview(project.root, db, taskId, 'accepted', before.runId);
  if (review.stale || db.channel().state(taskId).runId !== before.runId)
    throw Error('Отчёт устарел. Дождитесь актуальной проверки.');
  // The file is immutable. Decisions can arrive after it was published.
  const envelope = z
    .looseObject({
      report: z.looseObject({ run: z.looseObject({ id: z.literal(before.runId) }) }),
    })
    .parse(result);
  envelope.report.run.accepted = review.accepted;
  envelope.report.run.criteriaApproved = review.criteriaApproved;
  return envelope;
}
export async function runReview(
  project: Project,
  db: History,
  options: NonNullable<Parameters<typeof checkProject>[2]>,
) {
  const run = await checkProject(project, db, options);
  if (!run.title) return run;
  const channel = db.channel();
  try {
    const report = await makeReport(project.root, db, { taskId: run.taskId, runId: run.id });
    await channel.publish(run.taskId, run.id, run.revision, report);
  } catch {
    // An older finisher cannot invalidate a newer report. The authoritative
    // history remains available even when serialization or disk writes fail.
    const state = channel.state(run.taskId);
    if (state.runId === run.id && state.publication === 'pending') {
      channel.failPublication(run.taskId, run.id, run.revision);
    }
  }
  const state = channel.state(run.taskId);
  return { ...run, publication: state.runId === run.id ? state.publication : 'superseded' };
}
export async function supervise(
  project: Project,
  db: History,
  taskId: string,
  delayMs: number,
  signal: AbortSignal,
  notify: (message: unknown) => void,
) {
  const channel = db.channel();
  const previous = db.latestNative(taskId);
  if (!channel.state(taskId).title)
    await propose(project, db, {
      taskId,
      projectId: db.projectId(),
      title: taskId,
      revision: previous?.revision ?? 0,
    });
  const token = channel.acquire(taskId);
  const scope = previous?.scope ?? null;
  const trustPaths = [...(previous?.setup ?? [])];
  let terminal = false;
  let auto: Awaited<ReturnType<typeof startAuto>> | undefined;
  try {
    const options = {
      root: project.root,
      key: db.snapshotKey(),
      delayMs,
      signal,
      trustPaths,
      async run(fingerprint: string, cancel: AbortSignal) {
        if (scope !== db.nativeScope(taskId)) throw Error('Изменилась область тестов');
        const result = await runReview(project, db, {
          taskId,
          signal: cancel,
          expectedFingerprint: fingerprint,
        });
        if (result.setup) trustPaths.splice(0, trustPaths.length, ...result.setup);
      },
      notify(s: Parameters<Parameters<typeof startAuto>[0]['notify']>[0]) {
        channel.setStatus(token, s);
        if (['watch_failed', 'trust_required', 'stopped'].includes(s.state)) terminal = true;
        notify(status(db, taskId));
      },
    };
    auto = await startAuto(options);
    while (!terminal && !signal.aborted) {
      const state = channel.state(taskId);
      if (state.stop) break;
      if (state.ready && channel.consumeReady(token)) auto.ready();
      await delay(120);
    }
  } finally {
    try {
      await auto?.stop();
    } finally {
      channel.release(token);
    }
  }
  if (channel.state(taskId).error) throw Error(channel.state(taskId).error);
}
