import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { server, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { Run } from '../src/history.js';
import { watchSources } from '../src/watch.js';

const failures = ['snapshot_failed', 'watch_failed', 'changed', 'timeout', 'cancelled', 'vitest_failed'];

test.each(failures)('%s supersedes a matching run even after recovery and restart', async failure => {
  const home = await mkdtemp(join(tmpdir(), 'trace-attempt-'));
  const project = await createDemo(home);
  let rejectWatch = false;
  let openWatchers = 0;
  const watch: typeof watchSources = (...args) => {
    if (rejectWatch) throw Object.assign(new Error('PRIVATE_WATCH_DETAIL'), { code: 'EMFILE' });
    const watcher = watchSources(...args);
    openWatchers++;
    return {
      ...watcher,
      close() {
        watcher.close();
        openWatchers--;
      },
    };
  };
  const options = { project, database: join(home, 'history.sqlite'), watch };
  let app = await server(options);
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const state = async () => (await app.inject({ url: '/api/state', headers })).json<State>();
  const post = (action: string, payload: object = {}) =>
    app.inject({ method: 'POST', url: '/api/' + action, headers, payload });
  const restart = async (timeoutMs?: number) => {
    await app.close();
    app = await server({ ...options, timeoutMs });
    expect((await post('trust')).statusCode).toBe(200);
  };
  try {
    const { id, draft: plan } = (await state()).task!;
    const scope = { id, version: 1 };
    const accept = async (runId: string) => (await post('accept', { ...scope, runId })).statusCode;
    const run = async () => {
      const response = await post('run', scope);
      expect(response.statusCode, response.body).toBe(200);
      expect(openWatchers).toBe(0);
      return response.json<Run>();
    };
    expect((await post('approve', { id, plan })).statusCode).toBe(200);
    expect((await post('trust')).statusCode).toBe(200);
    const good = await run();
    expect(good.report.status, good.report.issues.join(' ')).toBe('matched');

    const file = join(project, plan.testFile);
    const before = await readFile(file, 'utf8');
    const saved = join(home, 'saved.ts');
    if (failure === 'snapshot_failed') await rename(file, saved);
    if (failure === 'watch_failed') rejectWatch = true;
    if (failure === 'timeout') await restart(10);
    if (failure === 'vitest_failed') await writeFile(file, before + "\nthrow Error('PRIVATE_WORKER_DETAIL');");
    if (failure === 'changed') {
      // Both endpoint snapshots agree. Only the watcher can detect this edit.
      const edit = `
        import { readFileSync, writeFileSync } from 'node:fs';
        const original = readFileSync('payment.ts');
        writeFileSync('payment.ts', '// temporary edit');
        writeFileSync('payment.ts', original);
      `;
      await writeFile(file, before + edit);
    }
    if (failure === 'cancelled') {
      const wait = `
        import { writeFileSync } from 'node:fs';
        writeFileSync('.trace/ready', '');
        await new Promise(resolve => setTimeout(resolve, 20000));
      `;
      await writeFile(file, before + wait);
    }
    async function cancelWhenStarted() {
      if (failure !== 'cancelled') return;
      try {
        // Wait for Vitest itself, so this also exercises worker termination.
        await expect.poll(() => existsSync(join(project, '.trace/ready')), { timeout: 10000 }).toBe(true);
        return (await state()).task!.runs[0];
      } finally {
        await post('cancel',{runId:(await state()).task!.runs[0].id});
      }
    }
    const [failed, current] = await Promise.all([run(), cancelWhenStarted()]);
    if (failure === 'cancelled') expect(current).toMatchObject({ id: failed.id, failure: 'running' });
    expect(failed.id).not.toBe(good.id);
    expect(failed.duration).toBeGreaterThanOrEqual(0);
    expect(failed.failure).toBe(failure);
    expect(failed.report.status).toBe('unverified');
    expect(failed.report.issues.length).toBeGreaterThan(0);
    if (failure === 'watch_failed') expect(failed.report.issues.join(' ')).toContain('EMFILE');
    const report = await readFile(join(project, '.trace/report.json'), 'utf8');
    expect(report).not.toContain('PRIVATE_');
    expect(JSON.parse(report)).toMatchObject({ id: failed.id, failure, report: failed.report });
    expect((await state()).task!.runs).toEqual([failed, good]);

    // Restore every byte before attempting acceptance. A rejection caused by
    // missing/changed files alone would conceal an obsolete latest-run pointer.
    if (failure === 'snapshot_failed') await rename(saved, file);
    else await writeFile(file, before);
    rejectWatch = false;
    expect(await accept(good.id)).toBe(400);
    expect(await accept(failed.id)).toBe(400);
    await restart();
    expect((await state()).task!.runs).toEqual([failed, good]);
    expect(await accept(good.id)).toBe(400);
    expect(await accept(failed.id)).toBe(400);
    const retry = await run();
    expect(retry.fingerprint).toBe(good.fingerprint);
    expect(retry.report.status, retry.report.issues.join(' ')).toBe('matched');
    expect(await accept(retry.id)).toBe(200);
  } finally {
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
}, 45_000);
