import { expect, test } from 'vitest';
import { mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { server } from '../src/api.js';
import type { NativeRun } from '../src/native.js';

test('initial snapshot, accepted A, failed B/C, weakened D and honest E after restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trace-review-'));
  const project = await mkdtemp(join(home, 'shop-'));
  const options = { project, database: join(home, 'local.sqlite') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project });
  git('init', '-q', '--template=');
  await symlink(resolve('node_modules'), join(project, 'node_modules'), 'junction');
  await writeFile(join(project, 'package.json'), '{"name":"shop","type":"module"}');
  const source = (n: number) =>
    writeFile(join(project, 'pay.ts'), 'export const pay=(n:number)=>n >= ' + n + ' ? 50 : 0;');
  const spec = (n: number) =>
    writeFile(
      join(project, 'pay.test.ts'),
      "import {test,expect} from 'vitest';import {pay} from './pay';test('threshold',()=>expect(pay(1000)).toBe(" +
        n +
        '));',
    );
  await source(1000);
  await spec(50);
  git('add', '--', 'pay.ts', 'pay.test.ts', 'package.json');
  const index = await readFile(join(project, '.git/index'));
  let app = await server(options);
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const post = (route: string, payload: object = {}) =>
    app.inject({ method: 'POST', url: '/api/' + route, payload, headers });
  const run = async () => {
    const r = await post('check');
    expect(r.statusCode, r.body).toBe(200);
    return r.json<NativeRun>();
  };
  const review = async (params = '') => (await app.inject({ url: '/api/review' + params, headers })).json();
  const choice = (r: NativeRun) => ({ taskId: r.taskId, runId: r.id, revision: r.revision });
  const accept = async (r: NativeRun) => (await post('accept-check', choice(r))).statusCode;
  try {
    expect((await post('check')).statusCode).toBeGreaterThanOrEqual(400);
    await post('trust');
    const a = await run();
    expect(a.status, a.issues.join()).toBe('passed');
    expect((await review()).baseline).toEqual({ kind: 'initial', fingerprint: a.fingerprint });
    expect(await accept(a)).toBe(200);
    await source(1001);
    const b = await run();
    await source(1002);
    const c = await run();
    expect([b.status, c.status]).toEqual(['failed', 'failed']);
    expect(await accept(c)).toBeGreaterThanOrEqual(400);
    await app.close();
    app = await server(options);
    const ac = await review(),
      bc = await review('?base=previous');
    expect(ac.baseline).toMatchObject({ kind: 'accepted', runId: a.id });
    expect(bc.baseline).toMatchObject({ kind: 'previous', runId: b.id });
    expect(ac.before['pay.ts']).toContain('1000');
    expect(bc.before['pay.ts']).toContain('1001');
    expect(ac.after['pay.ts']).toContain('1002');
    await post('trust');
    await source(1001);
    await spec(0);
    const d = await run();
    expect(d.status).toBe('passed');
    expect(d.criteria?.changed).toBe(true);
    expect(d.replay).toMatchObject({ status: 'failed', baseId: a.id });
    expect(await accept(d)).toBeGreaterThanOrEqual(400);
    const repeat = await run();
    expect(repeat.criteria?.changed).toBe(true);
    expect(await accept(repeat)).toBeGreaterThanOrEqual(400);
    await spec(50);
    await source(1000);
    const e = await run();
    expect(e.criteria?.changed).toBe(false);
    expect(e.replay?.status).toBe('unchanged');
    expect(await accept(e)).toBe(200);
    expect((await review('?runId=' + d.id)).current.replay.status).toBe('failed');
    expect(await readFile(join(project, '.git/index'))).toEqual(index);
  } finally {
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
}, 90000);
