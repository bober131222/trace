import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { NativeRun } from '../src/native.js';

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-protocol-'));
  const project = await createDemo(home);
  const options = { project, database: join(home, 'history.sqlite') };
  let app = await server(options);
  const restart = async () => {
    await app.close();
    app = await server(options);
  };
  onTestFinished(async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const get = (name: string, taskId: string) =>
    app.inject({ url: '/api/' + name, query: { taskId }, headers });
  const post = (name: string, payload: object = {}) =>
    app.inject({ method: 'POST', url: '/api/' + name, headers, payload });
  const status = async (id: string) => {
    const response = await get('status', id);
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  const { projectId } = await status('one');
  expect(projectId).toBeTruthy();
  const proposal = (taskId: string) => ({ projectId, taskId, revision: 0, title: 'Порог оплаты' });
  return { home, project, projectId, proposal, status, post, get, restart };
}

test('v2 proposals, reports and feedback stay on their addressed task and expire after a source edit', async () => {
  const { home, project, projectId, proposal, status, post, get, restart } = await fixture();
  const source = join(project, 'payment.ts');
  const original = await readFile(source, 'utf8');
  const event = { projectId, taskId: 'one', revision: 0, eventId: randomUUID() };
  const wrong = randomUUID();
  const forbidden = [
    { command: 'vitest run' },
    { shell: 'npm test' },
    { trust: true },
    { approve: true },
    { accept: true },
  ];
  for (const extra of [...forbidden, { projectId: wrong }, { revision: 1 }]) {
    expect((await post('propose', { ...proposal('one'), ...extra })).statusCode).toBeGreaterThanOrEqual(400);
  }
  for (const id of ['one', 'two']) {
    const saved = await post('propose', proposal(id));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await status(id)).toMatchObject({ version: 2, ...proposal(id), ready: false });
    expect((await get('channel', id)).statusCode).toBe(400);
  }
  for (const extra of [...forbidden, { projectId: wrong }, { taskId: 'missing' }, { runId: wrong }]) {
    expect((await post('ready', { ...event, ...extra })).statusCode).toBeGreaterThanOrEqual(400);
  }
  expect((await status('one')).ready).toBe(false);
  expect((await post('ready', event)).json()).toMatchObject({ queued: true });
  expect((await post('ready', event)).json()).toMatchObject({ queued: false });
  expect((await status('two')).ready).toBe(false);
  expect((await post('check', { taskId: 'one' })).statusCode).toBeGreaterThanOrEqual(400);
  expect((await post('trust')).statusCode).toBe(200);

  const changed = original + '\nexport const minimum = 1000;\n';
  await writeFile(source, changed);
  async function check(taskId: string) {
    const result = await post('check', { taskId });
    expect(result.statusCode, result.body).toBe(200);
    const run = result.json<NativeRun>();
    expect(run, run.issues?.join(' ')).toMatchObject({ projectId, taskId, status: 'passed' });
    return { projectId, taskId, revision: run.revision, runId: run.id };
  }
  const one = await check('one');
  const two = await check('two');
  expect(one.runId).not.toBe(two.runId);
  for (const address of [one, two]) {
    expect(address.revision).toBe(1);
    expect(await status(address.taskId)).toMatchObject({ ...address, publication: 'published' });
    const envelope = await get('channel', address.taskId);
    expect(envelope.statusCode, envelope.body).toBe(200);
    expect(envelope.json()).toMatchObject({
      version: 2,
      ...address,
      report: {
        projectId,
        taskId: address.taskId,
        run: { id: address.runId, revision: address.revision, stale: false },
        testRun: { status: 'passed' },
      },
    });
    const review = (await get('review', address.taskId)).json();
    expect(review.before['payment.ts']).toBe(original);
    expect(review.after['payment.ts']).toBe(changed);
  }

  const accepted = await post('accept-check', {
    taskId: two.taskId,
    runId: two.runId,
    revision: two.revision,
  });
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect((await get('channel', 'two')).json().report.run.accepted).toBeGreaterThan(0);
  expect((await get('channel', 'one')).json().report.run.accepted).toBeUndefined();
  const feedback = { ...one, text: 'Проверь граничный случай' };
  for (const extra of [
    ...forbidden,
    { taskId: 'two' },
    { revision: 2 },
    { projectId: wrong },
    { runId: two.runId },
  ]) {
    expect((await post('feedback', { ...feedback, ...extra })).statusCode).toBeGreaterThanOrEqual(400);
  }
  expect((await status('one')).feedback).toBeUndefined();
  expect((await post('feedback', feedback)).statusCode).toBe(200);
  expect((await status('one')).feedback).toBe(feedback.text);
  expect((await status('two')).feedback).toBeUndefined();
  expect((await post('ready', { ...event, eventId: randomUUID() })).statusCode).toBeGreaterThanOrEqual(400);
  expect(
    (await post('ready', { ...one, runId: two.runId, eventId: randomUUID() })).statusCode,
  ).toBeGreaterThanOrEqual(400);

  await writeFile(source, original);
  expect((await get('channel', 'one')).statusCode).toBe(400);
  await restart();
  expect(await status('one')).toMatchObject({ ...one, feedback: feedback.text });
  for (const id of ['one', 'two']) expect((await get('channel', id)).statusCode).toBe(400);
  expect((await post('check', { taskId: 'one' })).statusCode).toBeGreaterThanOrEqual(400);
  await post('trust');
  const fresh = await check('one');
  expect(fresh.revision).toBe(2);
  expect((await get('channel', 'one')).json()).toMatchObject(fresh);
  expect((await status('one')).feedback).toBeUndefined();
  expect((await post('feedback', feedback)).statusCode).toBeGreaterThanOrEqual(400);
  expect((await get('channel', 'two')).statusCode).toBe(400);

  // Keep the code identical. Only the export is broken, so simply comparing
  // fingerprints would incorrectly authorize the previous report on restart.
  const dir = join(project, '.trace/v2');
  const backup = join(home, 'export-backup');
  await rename(dir, backup);
  await writeFile(dir, 'unavailable');
  const unexported = await check('one');
  await unlink(dir);
  await rename(backup, dir);
  await restart();
  expect(await status('one')).toMatchObject({ ...unexported, publication: 'failed' });
  expect((await get('channel', 'one')).statusCode).toBe(400);
  expect((await get('review', 'one')).json().current.id).toBe(unexported.runId);
}, 60_000);

test('only the exact active run can be cancelled, and its report cannot be read while pending', async () => {
  const { home, project, proposal, status, post, get } = await fixture();
  const marker = join(home, 'started');
  const probe = join(home, 'probe');
  const alive = join(home, 'alive');
  const testFile = join(project, 'payment.test.ts');
  await writeFile(
    testFile,
    `
    import { existsSync, writeFileSync } from 'node:fs';
    import { setTimeout as wait } from 'node:timers/promises';
    import { test } from 'vitest';
    test('slow payment', async () => {
      writeFileSync(${JSON.stringify(marker)}, '');
      while (!existsSync(${JSON.stringify(probe)})) await wait(20);
      writeFileSync(${JSON.stringify(alive)}, '');
      await wait(20000);
    }, 25000);
  `,
  );
  expect((await post('propose', proposal('one'))).statusCode).toBe(200);
  await post('trust');
  async function cancel() {
    await expect.poll(() => existsSync(marker), { timeout: 15000 }).toBe(true);
    const { runId } = await status('one');
    const pending = await get('channel', 'one');
    const wrong = await post('cancel', { runId: randomUUID() });
    const missing = await post('cancel');
    // A rejected request alone does not prove that the worker survived.
    await writeFile(probe, '');
    await expect.poll(() => existsSync(alive), { timeout: 5000 }).toBe(true);
    const correct = await post('cancel', { runId });
    return { pending, wrong, missing, correct, runId };
  }
  const [result, calls] = await Promise.all([post('check', { taskId: 'one' }), cancel()]);
  expect(calls.pending.statusCode).toBe(400);
  expect(calls.wrong.statusCode).toBeGreaterThanOrEqual(400);
  expect(calls.missing.statusCode).toBeGreaterThanOrEqual(400);
  expect(calls.correct.statusCode).toBe(200);
  expect(result.json()).toMatchObject({ id: calls.runId, status: 'unverified', issues: ['cancelled'] });
  expect((await post('cancel', { runId: calls.runId })).statusCode).toBeGreaterThanOrEqual(400);
}, 45_000);
