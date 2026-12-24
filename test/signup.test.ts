import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { server } from '../src/api.js';
import type { Run } from '../src/history.js';
import { installAdapter } from '../src/integration.js';

const execute = promisify(execFile);
const cases = [
  { name: 'correct signup', remove: '', failure: '' },
  { name: 'registration skipped', remove: 'registered.add(email);', failure: 'registration-state' },
  { name: 'outbox empty', remove: 'this.outbox.push(email);', failure: 'outbox-state' },
  { name: 'send skipped', remove: 'await mailer.send(email);', failure: 'missing-send' },
];

test.each(cases)('signup effects in Vitest and TRACE — $name', async ({ remove, failure }) => {
  const project = await mkdtemp(join(tmpdir(), 'trace-signup-'));
  let app: Awaited<ReturnType<typeof server>> | undefined;
  try {
    await execute('git', ['init', '-q', '--template='], { cwd: project });
    await symlink(resolve('node_modules'), join(project, 'node_modules'), 'junction');
    await writeFile(join(project, '.gitignore'), 'node_modules/\n.trace/\n');
    await writeFile(join(project, 'package.json'), '{"private":true,"type":"module"}');
    await installAdapter(project);
    await copyFile('examples/signup/signup.test.ts', join(project, 'signup.test.ts'));
    const source = await readFile('examples/signup/signup.ts', 'utf8');
    const target = join(project, 'signup.ts');
    await writeFile(target, source);
    const plan = JSON.parse(await readFile('examples/signup/plan.json', 'utf8'));
    app = await server({ project, database: ':memory:' });
    const post = (action: string, payload: object) => app!.inject({
      method: 'POST', url: '/api/' + action, payload,
      headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' },
    });
    const { id } = (await post('save', { plan })).json();
    expect((await post('approve', { id, plan })).statusCode).toBe(200);
    expect((await post('trust', {})).statusCode).toBe(200);
    if (remove) {
      expect(source).toContain(remove);
      await writeFile(target, source.replace(remove, ''));
    }

    // The same implementation must pass or fail both with and without the adapter's run context.
    const vitest = execute(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'signup.test.ts'], {
      cwd: project, timeout: 20_000,
    });
    const marker = 'TRACE_ASSERT:' + failure;
    if (failure) {
      await expect(vitest).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(marker) });
    } else {
      await vitest;
    }

    const scope = { id, version: 1 };
    const result = await post('run', scope);
    expect(result.statusCode).toBe(200);
    const run = result.json<Run>();
    expect(run.report.scenarios.map(s => s.id)).toEqual(['first', 'repeat', 'extra']);
    const acceptance = await post('accept', { ...scope, runId: run.id });
    if (failure) {
      expect(run.report.status, run.report.issues.join(' ')).toBe('unverified');
      expect(run.report.issues.join('\n')).toContain(marker);
      expect(acceptance.statusCode).toBe(400);
    } else {
      expect(run.report.status, run.report.issues.join(' ')).toBe('matched');
      expect(acceptance.statusCode).toBe(200);
    }
  } finally {
    await app?.close();
    await rm(project, { recursive: true, force: true });
  }
}, 60_000);
