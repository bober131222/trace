import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { server, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { Run } from '../src/history.js';
import type { makeReport } from '../src/report.js';

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-report-audit-'));
  const project = await createDemo(home);
  const app = await server({ project, database: join(home, 'history.sqlite') });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const post = (action: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + action, payload, headers });
  const state = (await app.inject({ url: '/api/state', headers })).json<State>();
  const { id, draft: plan } = state.task!;
  expect((await post('trust', {})).statusCode).toBe(200);
  const scope = { id, version: 1 };
  async function approve() {
    expect((await post('approve', { id, plan, baseRevision: 1 })).statusCode).toBe(200);
  }
  async function run() {
    const response = await post('run', scope);
    expect(response.statusCode).toBe(200);
    return response.json<Run>();
  }
  const get = (mode: 'native' | 'adapter', runId?: string) =>
    app.inject({
      url: '/api/report?mode=' + mode + '&taskId=' + id + (runId ? '&runId=' + runId : ''),
      headers,
    });
  const report = async (runId?: string) => {
    const response = await get('adapter', runId);
    expect(response.statusCode, response.body).toBe(200);
    const result = response.json<Awaited<ReturnType<typeof makeReport>>>();
    expect(result).toMatchObject({ taskId: id, mode: 'adapter' });
    return result;
  };
  const close = async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  };
  return { home, project, id, scope, post, get, report, approve, run, close };
}

test('a correct scenario result and a real call cannot prove a ledger write', async () => {
  const { project, approve, run, report, close } = await fixture();
  try {
    await approve();
    const path = join(project, 'payment.ts');
    const source = (await readFile(path, 'utf8'))
      .replace('this.credits.push(reward);', '')
      .replace('return reward;', 'return 0;')
      .replace('return cashback.credit(amount);', 'await cashback.credit(amount); return amount * 0.05;');
    expect(source).not.toContain('credits.push');
    await writeFile(path, source);
    const executed = await run();
    const result = await report();
    expect(result.run).toMatchObject({ id: executed.id, stale: false });
    expect(result.testRun).toMatchObject({ source: 'vitest', status: 'passed' });
    expect(result.requirement?.source).toBe('plan');
    expect(result.comparison?.status).toBe('matched');
    expect(result.graph.execution).toBe('unknown');
    expect(result.observations.find((row) => row.scenario === 'threshold')).toMatchObject({
      source: 'adapter',
      point: 'CashbackService.credit',
      call: { status: 'observed', count: 1, arguments: [[1000]] },
      returned: { source: 'scenario', status: 'observed', value: 50 },
      effect: { status: 'unverified' },
    });
    expect(result.observations.find((row) => row.scenario === 'declined')).toMatchObject({
      call: { status: 'observed', count: 0, arguments: [] },
      returned: { status: 'observed', value: 0 },
      effect: { status: 'unverified' },
    });
  } finally {
    await close();
  }
}, 35_000);

test('a failed snapshot cannot borrow the previous accepted adapter evidence', async () => {
  const { home, project, scope, post, approve, run, report, close } = await fixture();
  try {
    await approve();
    const previous = await run();
    expect(previous.report.status).toBe('matched');
    expect((await post('accept', { ...scope, runId: previous.id })).statusCode).toBe(200);
    await rename(join(project, 'payment.test.ts'), join(home, 'saved.ts'));
    const failure = await run();
    expect(failure.failure).toBe('snapshot_failed');
    const current = await report();
    expect(current.run).toMatchObject({ id: failure.id, stale: true });
    expect(current.run.accepted).toBeUndefined();
    expect(current.baseline).toMatchObject({ kind: 'accepted', runId: previous.id });
    expect(current.testRun.status).not.toBe('passed');
    expect(current.comparison?.status).toBe('unverified');
    expect(current.observations).toEqual([]);
    expect(current.changedFiles).toEqual([]);
    expect(current.graph.incomplete).toBe(true);
    expect(current.limitations).toEqual(expect.arrayContaining(['missing_snapshot', 'no_observer']));
    const historical = await report(previous.id);
    expect(historical.run).toMatchObject({ id: previous.id, stale: true });
    expect(historical.comparison?.status).toBe('matched');
  } finally {
    await close();
  }
}, 35_000);

test('hidden dependency changes stale the evidence and can break the comparison despite passing Vitest', async () => {
  const { project, approve, run, report, close } = await fixture();
  try {
    const marker = randomUUID();
    const price = (n: number) =>
      writeFile(join(project, 'tokens.ts'), `export const limit = ${n}; // ${marker}`);
    const path = join(project, 'payment.ts');
    await price(1000);
    await writeFile(
      path,
      "import { limit } from './tokens';\n" +
        (await readFile(path, 'utf8')).replace('amount < 1000', 'amount < limit'),
    );
    await approve();
    const initial = await run();
    expect(initial.report.status).toBe('matched');
    await price(1001);
    expect((await report()).run).toMatchObject({ id: initial.id, stale: true });
    const updated = await run();
    const result = await report();
    expect(result.run).toMatchObject({ id: updated.id, stale: false });
    expect(result.testRun.status).toBe('passed');
    expect(result.comparison?.status).toBe('mismatch');
    expect(result.observations.find((row) => row.scenario === 'threshold')).toMatchObject({
      call: { status: 'observed', count: 0 },
      returned: { value: 0 },
      effect: { status: 'unverified' },
    });
    expect(result.graph.incomplete).toBe(true);
    expect(JSON.stringify(result).includes(marker)).toBe(false);
  } finally {
    await close();
  }
}, 45_000);

test.each(['all', 'threshold'])(
  'skipping %s cannot create passing tests or observed zeroes',
  async (skip) => {
    const { project, approve, run, report, close } = await fixture();
    try {
      await approve();
      const path = join(project, 'payment.test.ts');
      const registration = skip === 'all' ? 'test.skip(id,' : "test.skipIf(id === 'threshold')(id,";
      await writeFile(path, (await readFile(path, 'utf8')).replace('test(id,', registration));
      const skipped = await run();
      const result = await report();
      expect(result.run.id).toBe(skipped.id);
      if (skip === 'all') expect(result.observations).toEqual([]);
      expect(result.observations.some((row) => row.scenario === 'threshold')).toBe(false);
      expect(result.comparison?.status).toBe('unverified');
      expect(result.testRun.status).not.toBe('passed');
    } finally {
      await close();
    }
  },
  35_000,
);

test('a native check sharing a task ID cannot claim adapter observations or vice versa', async () => {
  const { id, post, get, approve, run, report, close } = await fixture();
  try {
    await approve();
    const adapted = await run();
    const checked = await post('check', { taskId: id });
    expect(checked.statusCode).toBe(200);
    const native = checked.json<{ id: string }>();
    expect(native.id).not.toBe(adapted.id);
    expect((await get('adapter', native.id)).statusCode).toBe(400);
    expect((await get('native', adapted.id)).statusCode).toBe(400);
    const result = await report();
    expect(result.run.id).toBe(adapted.id);
    expect(result.observations.length).toBe(4);
    const other = await get('native');
    expect(other.statusCode).toBe(200);
    expect(other.json()).toMatchObject({ mode: 'native', run: { id: native.id }, observations: [] });
  } finally {
    await close();
  }
}, 45_000);
