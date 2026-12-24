import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { server, type Workspace } from '../src/api.js';
import { compareCriteria } from '../src/criteria.js';
import { createDemo } from '../src/demo.js';
import { History } from '../src/history.js';
import * as integration from '../src/integration.js';
import type { NativeRun } from '../src/native.js';
import * as source from '../src/project.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, watch: vi.fn(fs.watch) };
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-workspace-'));
  const root = await createDemo(home);
  await mkdir(join(root, 'src', 'deep'), { recursive: true });
  const database = join(home, 'history.sqlite');
  // Freeze the legacy adapter's independent import timer during polling.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const app = await server({ project: root, database, demo: true });
  const writer = new History(database, root);
  const other = new History(database, home);
  let closed = false;
  const close = async () => {
    if (!closed) await app.close();
    closed = true;
  };
  onTestFinished(async () => {
    await close();
    writer.close();
    other.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const post = (name: string, payload: object, origin = headers.origin) =>
    app.inject({ method: 'POST', url: '/api/' + name, headers: { ...headers, origin }, payload });
  async function workspace() {
    const response = await app.inject({ url: '/api/workspace', headers });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain(root);
    return response.json<Workspace>();
  }
  function begin(taskId: string, created: number) {
    const run: NativeRun = {
      projectId: writer.projectId(), taskId, title: writer.channel().state(taskId).title,
      revision: 0, id: randomUUID(), created, duration: 0, scope: null,
      status: 'unverified', tests: [], issues: ['running'],
    };
    writer.beginNative(run);
    return run;
  }
  return { root, writer, other, app, headers, post, workspace, begin, close };
}

test('polling the workspace reads summaries only, including running transitions and decisions from another connection', async () => {
  const { root, writer, other, post, workspace, begin } = await fixture();
  const snapshot = await source.snapshotProject(root, null, writer.snapshotKey());
  const scan = vi.spyOn(source, 'snapshotProject');
  const incoming = vi.spyOn(integration, 'readIncoming');
  const imported = vi.spyOn(History.prototype, 'import');
  const files = vi.spyOn(History.prototype, 'files');
  other.channel().register('foreign', 'Другой проект');
  expect(await workspace()).toEqual({
    project: basename(root), projectId: writer.projectId(), demo: true, trusted: false,
    busy: false, tasks: [], conflicts: 0, generation: expect.any(Number), generationAvailable: expect.any(Boolean),
  });

  const previous = begin('old', 100);
  expect((await workspace()).tasks[0].history[0]).toMatchObject({ status: 'unverified', running: true });
  writer.finishNative({ ...previous, issues: ['timeout'] });
  expect((await workspace()).tasks[0].history[0]).toMatchObject({ status: 'unverified', running: false });
  writer.channel().register('new', 'Платёж');
  const run = begin('new', 200);
  run.fingerprint = snapshot.fingerprint;
  writer.captureNative(run, snapshot);
  const base = { scope: null, tests: [], files: {} };
  const criteria = compareCriteria(base, { ...base, files: { 'case.test.ts': 'test("hidden-detail")' } });
  const tests = [{ file: 'case.test.ts', name: 'hidden-detail', duration: 1, status: 'passed' as const }];
  writer.finishNative({ ...run, tests, status: 'passed', issues: [], criteria });
  const choice = { taskId: run.taskId, runId: run.id, revision: run.revision };
  writer.decideNative({ ...choice, afterId: criteria.afterId }, snapshot, undefined);
  writer.decideNative(choice, snapshot, undefined);
  writer.channel().feedback('new', run.id, run.revision, 'Проверь сумму в ' + root + '/payment.ts');
  const current = await workspace();
  expect(current.tasks.map(t => t.taskId)).toEqual(['new', 'old']);
  expect(current.tasks[0]).toMatchObject({
    ...choice, title: 'Платёж', feedback: 'Проверь сумму в [project]/payment.ts', publication: 'pending',
    history: [{ id: run.id, created: 200, revision: 1, status: 'passed', running: false,
      criteriaApproved: expect.any(Number), accepted: expect.any(Number) }],
  });
  expect(JSON.stringify(current)).not.toContain('hidden-detail');
  await post('trust', {});
  for (let i = 0; i < 10; i++) expect(await workspace()).toEqual({ ...current, trusted: true });
  const next = begin('old', 300);
  const refreshed = await workspace();
  expect(refreshed.tasks.map(t => t.taskId)).toEqual(['old', 'new']);
  expect(refreshed.tasks[0].history.map(h => h.id)).toEqual([next.id, previous.id]);
  for (const spy of [scan, incoming, imported]) expect(spy).not.toHaveBeenCalled();
  // Only the explicit decisions on the writer connection may load snapshots.
  expect(files.mock.contexts.every(connection => connection === writer)).toBe(true);
});

test('existing and newly created nested sources invalidate an open report without running a check', async () => {
  const watchers = vi.mocked(watch);
  watchers.mockClear();
  const { root, workspace, close } = await fixture();
  const initial = await workspace();
  expect(initial.generationAvailable).toBe(true);
  const scan = vi.spyOn(source, 'snapshotProject');
  const changed = async (previous: number) => {
    await expect.poll(async () => (await workspace()).generation, { timeout: 5000 }).toBeGreaterThan(previous);
    return (await workspace()).generation;
  };
  await writeFile(join(root, 'src/deep/module.ts'), 'export const x = 1');
  const original = await changed(initial.generation);
  const created = join(root, 'src/deep/new');
  await mkdir(created);
  const added = await changed(original);
  await writeFile(join(created, 'index.ts'), 'export const x = 2');
  await changed(added);
  expect(await workspace()).toMatchObject({ generationAvailable: true, trusted: false, tasks: [] });
  expect(scan).not.toHaveBeenCalled();
  const closes = watchers.mock.results.map(result => vi.spyOn(result.value as FSWatcher, 'close'));
  expect(closes.length).toBeGreaterThan(0);
  await close();
  for (const handle of closes) expect(handle).toHaveBeenCalled();
}, 20_000);

test('watcher startup errors leave the workspace readable and explicitly disable live hints', async () => {
  vi.mocked(watch).mockImplementationOnce(() => {
    throw Object.assign(Error('private watcher detail'), { code: 'EMFILE' });
  });
  const { workspace } = await fixture();
  const view = await workspace();
  expect(view).toMatchObject({ generationAvailable: false, trusted: false, tasks: [] });
  expect(JSON.stringify(view)).not.toContain('private watcher detail');
});

test('a later watcher failure advances the hint once and closes all subscriptions', async () => {
  const watchers = vi.mocked(watch);
  watchers.mockClear();
  const { workspace } = await fixture();
  const initial = await workspace();
  const handles = watchers.mock.results.map(result => result.value as FSWatcher);
  const closes = handles.map(handle => vi.spyOn(handle, 'close'));
  handles[0].emit('error', Error('watch failed'));
  expect(await workspace()).toMatchObject({ generationAvailable: false, generation: initial.generation + 1 });
  for (const handle of closes) expect(handle).toHaveBeenCalled();
});

test('watching is visible before a first run and can only be stopped by its own task ID', async () => {
  const { writer, workspace, post, begin } = await fixture();
  const channel = writer.channel();
  channel.register('watch', 'Оплата');
  const token = channel.acquire('watch');
  channel.setStatus(token, { state: 'waiting', scans: 2 });
  begin('other', 1000);
  const view = await workspace();
  expect(view.tasks[0]).toEqual({
    taskId: 'watch', title: 'Оплата', state: 'waiting', active: true, revision: 0, history: [],
  });
  expect(JSON.stringify(view)).not.toContain(token);
  for (const body of [{}, { taskId: 'other' }, { taskId: 'watch', trust: true }])
    expect((await post('stop', body)).statusCode).toBe(400);
  expect((await post('stop', { taskId: 'watch' }, 'https://example.test')).statusCode).toBe(403);
  expect(channel.state('watch').stop).toBe(false);
  expect((await post('stop', { taskId: 'watch' })).statusCode).toBe(200);
  expect(channel.state('watch').stop).toBe(true);
  channel.release(token);
  const stopped = await workspace();
  expect(stopped.trusted).toBe(false);
  expect(stopped.tasks.map(t => t.taskId)).toEqual(['other', 'watch']);
  expect(stopped.tasks[1].active).toBe(false);
  expect((await post('stop', { taskId: 'watch' })).statusCode).toBe(400);
});

test('conflicts count unresolved proposals in this project and link to the legacy adapter task', async () => {
  const { writer, other, workspace, app, headers, post } = await fixture();
  const { id } = writer.list()[0];
  const { draft } = writer.get(id);
  const remote = other.save(draft);
  other.import({ ...draft, point: 'Foreign.call' }, { taskId: remote, baseRevision: 1 });
  expect((await workspace()).conflicts).toBe(0);
  writer.import({ ...draft, point: 'One.call' });
  writer.import({ ...draft, point: 'Two.call' });
  expect(await workspace()).toMatchObject({ conflictTask: id, conflicts: 2 });
  for (const left of [1, 0]) {
    const task = (await app.inject({ url: '/api/state', query: { id }, headers })).json().task;
    const result = await post('resolve', {
      id, proposalId: task.proposals[0].id, decision: 'keep', baseRevision: task.revision,
    });
    expect(result.statusCode).toBe(200);
    const summary = await workspace();
    expect(summary.conflicts).toBe(left);
    expect(summary.conflictTask).toBe(left ? id : undefined);
  }
});
