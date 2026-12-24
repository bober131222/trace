import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';

type Check = {
  id: string;
  taskId: string;
  revision: number;
  status: string;
  issues: string[];
  scope: string | null;
  criteria?: { changed: boolean; beforeId: string; afterId: string };
  replay?: { status: string; reason?: string };
};
type Review = {
  current: Check;
  baseline: { kind: string; runId?: string };
  accepted?: number;
  criteriaApproved?: number;
  stale: boolean;
};

const spec = `
  import { expect, test } from 'vitest';
  import { sign } from './sign';
  test('negative', () => expect(sign(-3)).toBe(-1));
`;

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-review-audit-'));
  const database = join(home, 'history.sqlite');
  const apps: Awaited<ReturnType<typeof server>>[] = [];
  async function project(name: string) {
    const root = await createDemo(join(home, name));
    // Keep only the generated repository and dependency link. No adapter is needed.
    for (const file of ['payment.test.ts', 'payment.ts', 'cases.ts', 'trace-adapter', '.trace/plan.json']) {
      await rm(join(root, file), { recursive: true, force: true });
    }
    await writeFile(join(root, 'sign.ts'), 'export const sign = Math.sign;');
    await writeFile(join(root, 'sign.test.ts'), spec);
    return root;
  }
  async function client(root: string) {
    const app = await server({ project: root, database });
    apps.push(app);
    const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
    const post = (action: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/' + action, payload, headers });
    expect((await post('trust', {})).statusCode).toBe(200);
    async function check(taskId = 'default', scope?: string) {
      const response = await post('check', { taskId, scope });
      expect(response.statusCode, response.body).toBe(200);
      const run = response.json<Check>();
      expect(run.taskId).toBe(taskId);
      expect(run.revision).toBeGreaterThan(0);
      expect(run.status, run.issues.join(' ')).toBe('passed');
      return run;
    }
    async function review(taskId = 'default', previous = false) {
      const url = '/api/review?taskId=' + encodeURIComponent(taskId) + (previous ? '&base=previous' : '');
      const res = await app.inject({ headers, url });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<Review>();
    }
    const choice = ({ id, taskId, revision }: Check) => ({ runId: id, taskId, revision });
    const accept = (run: Check, extras: object = {}) => post('accept-check', { ...choice(run), ...extras });
    const approve = (run: Check, afterId = run.criteria!.afterId) =>
      post('approve-criteria', { ...choice(run), afterId });
    return { check, review, approve, accept };
  }
  const close = async () => {
    for (const app of apps) await app.close();
    await rm(home, { recursive: true, force: true });
  };
  return { home, project, client, close };
}

function denied(response: { statusCode: number }) {
  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  expect(response.statusCode).toBeLessThan(500);
}

test('identical files and revisions in two roots or tasks do not share decisions', async () => {
  const { project, client, close } = await fixture();
  try {
    const a = await client(await project('a'));
    const b = await client(await project('b'));
    const first = await a.check();
    const other = await b.check();
    const separate = await a.check('sign-2');
    denied(await b.accept(first));
    denied(await a.accept(other));
    denied(await a.accept(first, { taskId: separate.taskId }));
    denied(await a.accept(first, { revision: first.revision + 1 }));
    expect((await a.accept(first)).statusCode).toBe(200);
    expect((await a.review()).accepted).toBeDefined();
    for (const [view, run] of [
      [await b.review(), other],
      [await a.review('sign-2'), separate],
    ] as const) {
      expect(view.current.id).toBe(run.id);
      expect(view.baseline.kind).toBe('initial');
      expect(view.accepted).toBeUndefined();
    }
  } finally {
    await close();
  }
}, 60_000);

test('a late completion cannot replace or authorize a newer attempt from another client', async () => {
  const { home, project, client, close } = await fixture();
  const release = join(home, 'release');
  const ready = join(home, 'ready');
  try {
    const root = await project('race');
    await writeFile(
      join(root, 'sign.test.ts'),
      spec +
        `
      import { existsSync, writeFileSync } from 'node:fs';
      test('wait in the first process only', async () => {
        const ready = ${JSON.stringify(ready)};
        if (existsSync(ready)) return;
        writeFileSync(ready, 'yes', {flag:'wx'});
        while (!existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 25));
      }, 25000);
    `,
    );
    const one = await client(root);
    const two = await client(root);
    const slow = one.check();
    const race = async () => {
      try {
        await expect.poll(() => existsSync(ready), { timeout: 15_000 }).toBe(true);
        return await two.check();
      } finally {
        await writeFile(release, 'yes');
      }
    };
    const [older, newer] = await Promise.all([slow, race()]);
    expect(newer.revision).toBeGreaterThan(older.revision);
    expect(newer.criteria?.changed).toBe(false);
    const review = await one.review('default', true);
    expect(review.current.id).toBe(newer.id);
    expect(review.baseline).toMatchObject({ kind: 'previous', runId: older.id });
    denied(await one.accept(older));
    denied(await one.accept(older, { revision: newer.revision }));
    expect((await one.accept(newer)).statusCode).toBe(200);
    expect((await two.review()).accepted).toBeDefined();
  } finally {
    await close();
  }
}, 60_000);

test('changed assertions require a separate current decision tied to the exact criterion', async () => {
  const { project, client, close } = await fixture();
  try {
    const root = await project('criteria');
    const one = await client(root);
    const two = await client(root);
    const first = await one.check();
    expect((await one.accept(first)).statusCode).toBe(200);
    const testFile = join(root, 'sign.test.ts');
    const stricter = spec + "\ntest('positive', () => expect(sign(3)).toBe(1));";
    await writeFile(testFile, stricter);
    const next = await two.check();
    expect(next.criteria?.changed).toBe(true);
    expect(next.criteria!.beforeId).not.toBe(next.criteria!.afterId);
    denied(await one.approve(next, next.criteria!.beforeId));
    denied(await two.accept(next, { criteriaApproved: Date.now(), afterId: next.criteria!.afterId }));
    await writeFile(testFile, spec);
    expect((await two.review()).stale).toBe(true);
    denied(await one.approve(next));
    await writeFile(testFile, stricter);
    const repeated = await one.check();
    expect(repeated.criteria?.changed).toBe(true);
    denied(await two.approve(next));
    denied(await one.accept(repeated));
    expect((await two.approve(repeated)).statusCode).toBe(200);
    const approved = await one.review();
    expect(approved.criteriaApproved).toBeDefined();
    expect(approved.accepted).toBeUndefined();
    expect((await one.accept(repeated)).statusCode).toBe(200);
  } finally {
    await close();
  }
}, 80_000);

test('narrowing a passing scope stays visible on repeat without changing another task', async () => {
  const { project, client, close } = await fixture();
  try {
    const root = await project('scope');
    await writeFile(
      join(root, 'zero.test.ts'),
      spec.replaceAll('negative', 'zero').replace('sign(-3)).toBe(-1)', 'sign(0)).toBe(0)'),
    );
    const one = await client(root);
    const full = await one.check();
    expect((await one.accept(full)).statusCode).toBe(200);
    const narrow = await one.check('default', 'sign.test.ts');
    expect(narrow.criteria?.changed).toBe(true);
    denied(await one.accept(narrow));
    const repeat = await one.check();
    expect(repeat.scope).toBe('sign.test.ts');
    expect(repeat.criteria?.changed).toBe(true);
    denied(await one.accept(repeat));
    expect((await one.check('separate')).scope).toBeNull();
  } finally {
    await close();
  }
}, 80_000);

test('the default task rejects a plan edited after the run, including through the direct API', async () => {
  const { project, client, close } = await fixture();
  try {
    const root = await project('plan');
    const file = join(root, '.trace/plan.json');
    const plan = {
      version: 1,
      task: 'Знак числа',
      testFile: 'sign.test.ts',
      point: 'Math.sign',
      scenarios: [-3, 0, 3].map((n) => ({
        id: 'value ' + n,
        input: n,
        expected: { result: Math.sign(n), calls: [[n]] },
      })),
    };
    await writeFile(file, JSON.stringify(plan));
    const app = await client(root);
    const run = await app.check();
    await writeFile(file, JSON.stringify({ ...plan, scenarios: plan.scenarios.slice(0, 2) }));
    expect((await app.review()).stale).toBe(true);
    denied(await app.accept(run));
    await writeFile(file, JSON.stringify(Object.fromEntries(Object.entries(plan).reverse()), null, 2));
    expect((await app.review()).stale).toBe(false);
    expect((await app.accept(run)).statusCode).toBe(200);
  } finally {
    await close();
  }
}, 45_000);

test('external Vitest snapshots are criteria and the previous snapshot is replayed with the new implementation', async () => {
  const { project, client, close } = await fixture();
  try {
    const root = await project('snapshots');
    const snapshotFile = join(root, '__snapshots__/sign.test.ts.snap');
    const snapshot = (n: number) =>
      '// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\nexports[`negative 1`] = `' +
      n +
      '`;\n';
    await mkdir(join(root, '__snapshots__'));
    await writeFile(join(root, 'sign.test.ts'), spec.replace('toBe(-1)', 'toMatchSnapshot()'));
    await writeFile(snapshotFile, snapshot(-1));
    const app = await client(root);
    const first = await app.check();
    expect((await app.accept(first)).statusCode).toBe(200);
    await writeFile(snapshotFile, snapshot(0));
    expect((await app.review()).stale).toBe(true);
    await writeFile(join(root, 'sign.ts'), 'export const sign = () => 0;');
    const next = await app.check();
    expect(next.criteria?.changed).toBe(true);
    expect(next.replay?.status, next.replay?.reason).toBe('failed');
    denied(await app.accept(next));
    expect(await readFile(snapshotFile, 'utf8')).toBe(snapshot(0));
  } finally {
    await close();
  }
}, 60_000);

test('a configured Vitest setup file cannot quietly replace the expected value', async () => {
  const { project, client, close } = await fixture();
  try {
    const root = await project('setup');
    const setup = join(root, 'support.ts');
    await writeFile(
      join(root, 'vitest.config.ts'),
      "export default { test: { setupFiles: ['./support.ts'] } };",
    );
    await writeFile(join(root, 'sign.test.ts'), spec.replace('toBe(-1)', 'toBe(globalThis.expected)'));
    await writeFile(setup, 'globalThis.expected = -1;');
    const app = await client(root);
    const first = await app.check();
    expect((await app.accept(first)).statusCode).toBe(200);
    await writeFile(join(root, 'sign.ts'), 'export const sign = () => 0;');
    await writeFile(setup, 'globalThis.expected = 0;');
    const next = await app.check();
    expect.soft(next.criteria?.changed).toBe(true);
    expect.soft(next.replay?.status, next.replay?.reason).toBe('failed');
    denied(await app.accept(next));
  } finally {
    await close();
  }
}, 60_000);
