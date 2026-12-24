import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { server, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';

test('loopback trust, exact approvals, persisted evidence, cancellation, stale reviews and restarts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'TRACE тест '));
  const project = await createDemo(home);
  const options = { project, demo: true, database: join(home, 'trace.sqlite') };
  let app = await server(options);
  let base = await app.listen({ host: '127.0.0.1', port: 0 });
  const read = async (): Promise<State> => (await fetch(base + '/api/state')).json();
  const post = async (action: string, body: unknown = {}, origin = base) =>
    fetch(base + '/api/' + action, {
      method: 'POST',
      headers: { origin, 'x-trace': 'review', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const act = async (action: string, body?: unknown) => {
    const res = await post(action, body);
    const data = await res.json();
    if (!res.ok) throw Error(data.error);
    return data;
  };
  try {
    const { id, draft } = (await read()).task!;
    const scope = { id, version: 1 };
    const plan = structuredClone(draft);
    plan.scenarios.push({ ...plan.scenarios[0], id: 'extra' });
    await act('save', { id, plan, baseDraft: draft });
    await act('approve', { id, plan, baseRevision: 2 });
    expect(JSON.parse(await readFile(join(project, '.trace/approved.json'), 'utf8'))).toEqual(plan);
    expect((await post('trust', {}, 'https://example.test')).status).toBe(403);
    await expect(act('run', scope)).rejects.toThrow(/доверие/);
    await act('trust');
    await act('example', { variant: 'boundary' });
    const bad = await act('run', scope);
    expect(bad.report.status, JSON.stringify(bad.report.issues)).toBe('mismatch');
    expect(bad.observations).toHaveLength(5);
    await expect(act('accept', { ...scope, runId: bad.id })).rejects.toThrow();
    const pending = act('run', scope);
    await expect.poll(async () => (await read()).busy).toBe(true);
    await expect(act('run', scope)).rejects.toThrow(/завершения/);
    const current=(await read()).task!.runs[0];
    expect((await post('cancel',{runId:bad.id})).status).toBe(400);
    expect((await post('cancel')).status).toBe(400);
    await act('cancel',{runId:current.id});
    expect((await pending).report.status).toBe('unverified');
    await act('example', { variant: 'correct' });
    const good = await act('run', scope);
    expect(good.report.status).toBe('matched');
    await act('accept', { ...scope, runId: good.id });
    await app.close();
    app = await server(options);
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    const state = await read();
    expect(state.trusted).toBe(false);
    expect(state.task!.runs).toHaveLength(3);
    expect(state.task!.runs[0].accepted).toBeTruthy();
    expect(state.stale).toBe(false);
    await writeFile(join(project, 'trace-adapter/observe.ts'), '// changed');
    expect((await read()).stale).toBe(true);
    await expect(act('accept', { ...scope, runId: good.id })).rejects.toThrow();
    await writeFile(join(project, '.trace/plan.json'), JSON.stringify({ ...draft, point: 'Other.method' }));
    await expect(act('save', { id, plan, baseDraft: plan })).rejects.toThrow(/Черновик/);
    expect((await read()).task!.versions[0].plan).toEqual(plan);
  } finally {
    await app.close();
    await rm(home, { recursive: true, force: true });
  }
}, 45000);
