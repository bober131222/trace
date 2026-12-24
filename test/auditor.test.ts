import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { server, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { Run } from '../src/history.js';

// Make a concurrent edit deterministic, without relying on a slow filesystem
// or sleeping. Actual contents and metadata still come from the real project.
const scan = vi.hoisted(() => ({ beforeOpen: undefined as ((file: string) => Promise<void>) | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof fs.open = async (...args) => {
    if (scan.beforeOpen) await scan.beforeOpen(String(args[0]));
    return fs.open(...args);
  };
  return { ...fs, open };
});

async function fixture(home: string) {
  const project = await createDemo(home);
  const database = join(home, 'history.sqlite');
  const app = await server({ project, database });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const get = async (endpoint: string) => {
    const response = await app.inject({ url: '/api/' + endpoint, headers });
    expect(response.statusCode).toBe(200);
    return response;
  };
  const post = (action: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + action, payload, headers });
  const state = async () => (await get('state')).json<State>();
  const { id, draft: plan } = (await state()).task!;
  expect((await post('trust', {})).statusCode).toBe(200);
  const approve = async () => expect((await post('approve', { id, plan })).statusCode).toBe(200);
  const run = async () => {
    const response = await post('run', { id, version: 1 });
    expect(response.statusCode).toBe(200);
    return response.json<Run>();
  };
  const accept = (runId: string) => post('accept', { id, version: 1, runId });
  const files = async (runId: string) => (await get('files?id=' + id + '&runId=' + runId)).body;
  return { app, project, database, state, approve, run, accept, files };
}

test.each(['generated', 'src/.trace'])(
  'ignored %s dependency affects freshness without appearing in source diffs',
  async (dir) => {
    const home = await mkdtemp(join(tmpdir(), 'trace-ignored-'));
    const { app, project, state, approve, run, accept, files } = await fixture(home);
    try {
      await appendFile(join(project, '.gitignore'), 'generated/\n');
      await mkdir(join(project, dir), { recursive: true });
      const rule = join(project, dir, 'pricing.ts');
      const payment = join(project, 'payment.ts');
      await writeFile(rule, 'export const limit = 1000;');
      await writeFile(
        payment,
        `import { limit } from './${dir}/pricing.js';\n` +
          (await readFile(payment, 'utf8')).replace('amount < 1000', 'amount < limit'),
      );
      await approve();
      const before = await run();
      expect(before.report.status, before.report.issues.join(' ')).toBe('matched');
      expect(await files(before.id)).not.toContain('export const limit =');
      await writeFile(rule, 'export const limit = 1001;');
      expect.soft((await state()).stale).toBe(true);
      expect.soft((await accept(before.id)).statusCode).toBeGreaterThanOrEqual(400);
      const after = await run();
      expect(after.report.status).toBe('mismatch');
      expect(after.fingerprint).not.toBe(before.fingerprint);
    } finally {
      await app.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  30_000,
);

test('direct acceptance rejects a private dependency changed after it was read in the same scan', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trace-accept-race-'));
  const { app, project, state, approve, run, accept } = await fixture(home);
  try {
    const rule = join(project, 'tokens.ts');
    const next = join(project, 'zzz.ts');
    const payment = join(project, 'payment.ts');
    await writeFile(rule, 'export const limit = 1000;');
    await writeFile(next, 'export {};');
    await writeFile(
      payment,
      "import { limit } from './tokens.js';\n" +
        (await readFile(payment, 'utf8')).replace('amount < 1000', 'amount < limit'),
    );
    await approve();
    const before = await run();
    expect(before.report.status).toBe('matched');
    let edited = false;
    scan.beforeOpen = async (file) => {
      if (file !== next || edited) return;
      await writeFile(rule, 'export const limit = 1001;');
      edited = true;
    };
    const response = await accept(before.id);
    expect(edited).toBe(true);
    expect.soft(response.statusCode).toBeGreaterThanOrEqual(400);
    const current = await state();
    expect(current.stale).toBe(true);
    expect(current.task!.runs[0].accepted).toBeUndefined();
  } finally {
    scan.beforeOpen = undefined;
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

test.each(['failed import', 'unverified observation'])(
  '%s must not persist private source or errors',
  async (mode) => {
    const home = await mkdtemp(join(tmpdir(), 'trace-no-excerpts-'));
    const { app, project, database, state, approve, run, files } = await fixture(home);
    const marker = randomUUID();
    try {
      const rule = join(project, 'tokens.ts');
      const payment = join(project, 'payment.ts');
      if (mode === 'failed import') {
        // The marker is only in a comment adjacent to the error.
        await writeFile(rule, 'throw Error("broken fixture"); // ' + marker);
        await appendFile(payment, "\nimport './tokens.js';\n");
      } else {
        // Vitest completes successfully, but the observer catches a private exception.
        await writeFile(rule, `export const cause = new Error('${marker}');`);
        await writeFile(
          payment,
          "import { cause } from './tokens.js';\n" +
            (await readFile(payment, 'utf8')).replace('return cashback.credit(amount);', 'throw cause;'),
        );
        const spec = join(project, 'payment.test.ts');
        await writeFile(
          spec,
          (await readFile(spec, 'utf8')).replace("expect(observation.status).toBe('observed');", ''),
        );
      }
      await approve();
      const failed = await run();
      expect(failed.report.status).toBe('unverified');
      if (mode === 'failed import') {
        expect(failed.failure).toBe('vitest_failed');
      } else {
        expect(failed.failure).toBeUndefined();
        expect(failed.observations.some((row) => row.status === 'unverified' && row.attached)).toBe(true);
      }
      const entries = {
        run: JSON.stringify(failed),
        state: JSON.stringify(await state()),
        files: await files(failed.id),
        export: await readFile(join(project, '.trace/report.json'), 'utf8'),
        database: await readFile(database),
      };
      for (const [channel, data] of Object.entries(entries)) {
        expect.soft(data.includes(marker), channel).toBe(false);
      }
    } finally {
      await app.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  30_000,
);

test('a transient change to a private dependency blocks acceptance after it is reverted', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trace-revert-'));
  const { app, project, approve, run, accept } = await fixture(home);
  try {
    const rules = join(project, 'tokens.ts');
    const original = 'export const limit = 1001;';
    await writeFile(rules, original);
    const payment = join(project, 'payment.ts');
    await writeFile(
      payment,
      "import { limit } from './tokens.js';\n" +
        (await readFile(payment, 'utf8')).replace('amount < 1000', 'amount < limit'),
    );
    const spec = join(project, 'payment.test.ts');
    // Simulate a concurrent edit and restore around module loading. The endpoints
    // both specify 1001 but the code exercised by Vitest receives 1000.
    const originalTest = await readFile(spec, 'utf8');
    await writeFile(
      spec,
      originalTest.replace(
        "import { CashbackService, pay } from './payment.js';",
        `
      import { writeFileSync, readFileSync } from 'node:fs';
      const original = readFileSync('tokens.ts', 'utf8');
      writeFileSync('tokens.ts', original.replace('1001', '1000'));
      const { CashbackService, pay } = await import('./payment.js');
      writeFileSync('tokens.ts', original);
    `,
      ),
    );
    await approve();
    const result = await run();
    expect(await readFile(rules, 'utf8')).toBe(original);
    expect.soft(result.report.status).toBe('unverified');
    expect.soft((await accept(result.id)).statusCode).toBeGreaterThanOrEqual(400);
  } finally {
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);
