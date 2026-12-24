import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createDemo } from '../src/demo.js';
import { server } from '../src/api.js';
import { connections, type makeReport } from '../src/report.js';
import { buildGraph } from '../src/graph.js';
import { parsePlan } from '../src/plan.js';

type Report = Awaited<ReturnType<typeof makeReport>>;
test('only specific file and symbol references can establish expected static relationships', async () => {
  const graph = buildGraph({
    'service.ts': 'export const charge=()=>1;export const cancel=()=>0;',
    'route.ts': "import {charge} from './service';\nexport function route(){return charge()}",
    'other.ts': 'export const charge=()=>5;',
  });
  const plan = parsePlan({
    ...JSON.parse(await readFile('examples/cashback/plan.json', 'utf8')),
    expectedEdges: ['charge', 'cancel', 'unknown'].map((symbol) => ({
      kind: 'call',
      from: { file: 'route.ts', symbol: 'route' },
      to: { file: 'service.ts', symbol },
    })),
  });
  const matches = connections(graph, plan);
  expect(matches.map((m) => m.status)).toEqual(['matched', 'different', 'unknown']);
  expect(matches[0]).toMatchObject({ source: 'plan', evidence: 'static', file: 'route.ts', line: 2 });
});
test('native review returns the selected changes, a bounded graph, and no fabricated runtime facts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'trace-native-report-'));
  const project = await createDemo(home);
  await rm(join(project, '.trace/plan.json'));
  await rm(join(project, 'trace-adapter'), { recursive: true });
  await writeFile(
    join(project, 'payment.test.ts'),
    "import {test,expect} from 'vitest';import {pay} from './payment';test('works',()=>expect(pay()).toBe(5));",
  );
  await writeFile(join(project, 'payment.ts'), 'export function pay(){ return 5; }');
  const api = await server({ project, database: join(home, 'history.sqlite') });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const post = async (path: string, payload: object = {}) => {
    const r = await api.inject({ method: 'POST', url: '/api/' + path, payload, headers });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  const get = (path: string) => api.inject({ url: '/api/' + path, headers });
  try {
    await post('trust');
    const a = await post('check');
    await post('accept-check', { taskId: a.taskId, runId: a.id, revision: a.revision });
    await writeFile(join(project, 'db.ts'), 'export function save(){return 4}');
    await writeFile(
      join(project, 'payment.ts'),
      "import {save} from './db';\nexport function pay(){\n  return save();\n}",
    );
    const b = await post('check');
    expect(b.status).toBe('failed');
    await writeFile(join(project, 'db.ts'), 'export function save(){return 5}');
    const c = await post('check');
    expect(c.status).toBe('passed');
    const res = await get('report');
    expect(res.statusCode, res.body).toBe(200);
    const report = res.json<Report>();
    expect(report.requirement).toBeNull();
    expect(report.testRun.status).toBe('passed');
    expect(report.observations).toEqual([]);
    expect(report.limitations).toContain('no_observer');
    expect(report.graph).toMatchObject({ source: 'static', execution: 'unknown', context: 'potential' });
    const call = report.graph.edges.find((e) => e.file === 'payment.ts' && e.kind === 'call')!;
    expect(call).toMatchObject({ state: 'added', line: 3, resolution: 'resolved' });
    const focus = (await get('report?focus=' + call.from + '&depth=0&limit=1')).json<Report>();
    expect(focus.graph.truncated).toBe(true);
    const diff = (await get('diff?file=payment.ts')).json();
    expect(diff.patch).toContain('+  return save();');
    expect(diff.baseline.runId).toBe(a.id);
    expect((await get('diff?file=../package.json')).statusCode).toBe(400);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['node_modules/tsx/dist/cli.mjs', 'scripts/trace.ts', 'report', project, '--base', 'previous'],
      { env: { ...process.env, TRACE_HOME: home } },
    );
    const other: Report = JSON.parse(stdout);
    expect(other.baseline.runId).toBe(b.id);
    expect(other.changedFiles.map((c) => c.file)).toEqual(['db.ts']);
    expect(other.graph.edges.some((e) => e.kind === 'call' && e.state === 'added')).toBe(false);
  } finally {
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
}, 60000);
