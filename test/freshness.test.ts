import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { server, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { Run } from '../src/history.js';

test('a change in tokens.ts blocks direct acceptance across restarts without exporting its text', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trace-threshold-'));
  const root = await createDemo(home);
  const options = { project: root, database: join(root, '.trace', 'history.sqlite') };
  let api = await server(options);
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const get = async () => (await api.inject({ url: '/api/state', headers })).json<State>();
  const post = (action: string, payload: object) =>
    api.inject({ method: 'POST', url: '/api/' + action, headers, payload });
  try {
    const { id, draft: plan } = (await get()).task!;
    const file = join(root, 'payment.ts');
    const hidden = join(root, 'tokens.ts');
    await writeFile(
      file,
      "import { limit } from './tokens.js';\n" +
        (await readFile(file, 'utf8')).replace('amount < 1000', 'amount < limit'),
    );
    const rule = (limit: number) =>
      writeFile(hidden, '// MARKER_PRIVATE_925\nexport const limit = ' + limit + ';');
    await rule(1000);
    expect((await post('approve', { id, plan })).statusCode).toBe(200);
    await post('trust', {});
    const scope = { id, version: 1 };
    const run = async () => (await post('run', scope)).json<Run>();
    const pass = await run();
    expect(pass.report.status).toBe('matched');
    await api.close();
    api = await server(options);
    expect((await get()).stale).toBe(false);
    await rule(1001);
    expect.soft((await get()).stale).toBe(true);
    expect.soft((await post('accept', { ...scope, runId: pass.id })).statusCode).toBeGreaterThanOrEqual(400);
    await post('trust', {});
    const fail = await run();
    expect(fail.report.scenarios.filter((s) => s.status === 'matched')).toHaveLength(3);
    expect.soft(fail.fingerprint).not.toEqual(pass.fingerprint);
    await rule(1000);
    const fixed = await run();
    expect(fixed.report.status).toBe('matched');
    expect((await post('accept', { ...scope, runId: fixed.id })).statusCode).toBe(200);
    expect((await get()).task!.runs[1].accepted).toBeUndefined();
    expect((await readFile(options.database)).includes('MARKER_PRIVATE_925')).toBe(false);
    expect(await readFile(join(root, '.trace/report.json'), 'utf8')).not.toContain('MARKER_PRIVATE_925');
  } finally {
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
