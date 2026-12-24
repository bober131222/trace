import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { server } from '../src/api.js';
import { compareCriteria, type Evidence } from '../src/criteria.js';
import { replay } from '../src/replay.js';
import { projectEnvironment } from '../src/project.js';

function evidence(imported: string, assertion: string, extra: Record<string, string> = {}): Evidence {
  const files = {
    'src/pay.test.ts':
      "import {expect, it, assert} from 'vitest'; import {pay} from './pay';\n" +
      imported +
      "\nit('price', () => { " +
      assertion +
      ' })',
    'src/pay.ts': 'export const pay = () => 50',
    'fixtures/expected.ts': 'export const limit = 50;',
    ...extra,
  };
  return {
    scope: null,
    tests: [{ file: 'src/pay.test.ts', name: 'price', status: 'passed' }],
    files,
    paths: Object.keys(files),
  };
}

test.each([
  ["import {limit} from '../fixtures/expected'", 'expect(pay() === limit).toBe(true)'],
  ["import {limit} from '../fixtures/expected'", 'expect(limit !== pay()).toBe(false)'],
  ["import {limit} from '../fixtures/expected'", 'const ok = pay() >= limit; expect(ok).toBeTruthy()'],
  ["import {limit as target} from '../fixtures/expected.js'", 'expect(pay()).toBe(target)'],
  [
    "import * as value from '../fixtures/expected'; const {limit} = value",
    'expect(pay()).not.toEqual(limit)',
  ],
  ["import {limit} from '../fixtures'; const getTarget = () => limit", 'assert.equal(pay(), getTarget())'],
  ["const {limit} = require('../fixtures/expected')", 'expect(pay()).toBe(limit)'],
  ["import {limit} from '../fixtures/expected'", 'it.each([limit])("price", n => expect(pay()).toBe(n))'],
  [
    "import {limit} from '../fixtures/expected'",
    'for (const {n, expected} of limit) expect(pay(n)).toBe(expected)',
  ],
  [
    "import {limit} from '../fixtures/expected'",
    'limit.forEach(({n, expected}) => expect(pay(n)).toBe(expected))',
  ],
  ["import {limit} from '@values/expected'", 'expect(pay()).toBe(limit)'],
])('traces an expectation through %s with %s', (imported, assertion) => {
  const base = evidence(imported, assertion, {
    'fixtures/index.ts': "export * from './expected'",
    'tsconfig.json': '{"compilerOptions":{"paths":{"@values/*":["./fixtures/*"]}}}',
  });
  const next = structuredClone(base);
  next.files['src/pay.ts'] = 'export const pay = () => 0';
  expect(compareCriteria(base, next)).toMatchObject({ changed: false, incomplete: false });
  next.files['fixtures/expected.ts'] = 'export const limit=0';
  expect(compareCriteria(base, next)).toMatchObject({
    changed: true,
    incomplete: false,
    changes: [
      {
        file: 'fixtures/expected.ts',
        kind: 'test',
        beforeLine: 1,
        afterLine: 1,
        possibleWeakening: true,
      },
    ],
  });
});

test('hidden and computed expectation inputs never count as a complete comparison', () => {
  for (const imported of ["import {limit} from '../private-key'", 'const {limit} = await import(mod)']) {
    const base = evidence(imported, 'expect(pay()).toBe(limit)');
    base.paths?.push('private-key.ts');
    const diff = compareCriteria(base, base);
    expect(diff.incomplete).toBe(true);
    expect(JSON.stringify(diff)).not.toContain('private-key');
  }
});

test('replay refuses to restore expected values shared with production or executable helpers', async () => {
  for (const [pay, target] of [
    [
      "import {limit} from '../fixtures/expected';export const pay = () => limit",
      'export const limit = 50;',
    ],
    ['export const pay = () => 50', 'export const limit = Number("50");'],
  ]) {
    const before = evidence("import {limit} from '../fixtures/expected'", 'expect(pay()).toBe(limit)', {
      'src/pay.ts': pay,
      'fixtures/expected.ts': target,
    });
    const after = structuredClone(before);
    after.files['fixtures/expected.ts'] = 'export const limit = 0';
    expect(await replay({ root: 'unused', vitest: 'unused' }, before, after)).toMatchObject({
      status: 'unavailable',
      reason: 'expected_dependency_conflict',
    });
  }
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-sources-'));
  const project = join(home, 'shop');
  const database = join(home, 'review.sqlite');
  await mkdir(project);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: project, encoding: 'utf8', env: projectEnvironment(true) });
  git('init', '-q', '--template=');
  const commit = () => {
    git('add', '--', '.');
    git(
      '-c',
      'user.name=TRACE Tests',
      '-c',
      'user.email=tests@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'example',
    );
    return git('rev-parse', 'HEAD').trim();
  };
  const write = (file: string, text: string) => writeFile(join(project, file), text);
  await symlink(resolve('node_modules'), join(project, 'node_modules'), 'junction');
  await write('.gitignore', 'node_modules/\n');
  await write('package.json', '{"name":"example","private":true,"type":"module"}');
  let app = await server({ project, database });
  onTestFinished(async () => {
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
  const call = async (path: string, payload?: object, ok = true) => {
    const response = await app.inject({
      url: '/api/' + path,
      headers,
      method: payload ? 'POST' : 'GET',
      payload,
    });
    if (ok) expect(response.statusCode, response.body).toBe(200);
    else expect(response.statusCode).toBeGreaterThanOrEqual(400);
    return response.json();
  };
  const restart = async () => {
    await app.close();
    app = await server({ project, database });
    await call('trust', {});
  };
  await call('trust', {});
  return { project, git, write, commit, call, restart };
}

test('first review reads visible files from pinned HEAD, never runs them or changes the index', async () => {
  const { project, git, write, commit, call, restart } = await fixture();
  const marker = join(project, 'executed');
  const spec = (n: number) =>
    "import {test, expect} from 'vitest';import {pay} from './pay';test('price',()=>expect(pay()).toBe(" +
    n +
    '));';
  await write(
    'pay.test.ts',
    spec(50) +
      "\nimport {writeFileSync} from 'node:fs'; writeFileSync(" +
      JSON.stringify(marker) +
      ",'bad');",
  );
  await write('pay.ts', 'export const pay = () => 50');
  await write('gone.ts', 'export const x = 1');
  await write('private-key.ts', 'export const key="omit secret"');
  await write('ignored.ts', 'export const key="omit ignored"');
  for (let i = 0; i < 30; i++) await write('a' + i + '.ts', 'export const a = 1;');
  const head = commit();
  await write('.gitignore', 'node_modules/\nignored.ts\n');
  for (let i = 0; i < 30; i++) await write('a' + i + '.ts', 'export const a = 2;');
  await write('pay.ts', 'export const pay = () => 0');
  git('add', '--', 'pay.ts');
  await write('pay.test.ts', spec(0));
  await rm(join(project, 'gone.ts'));
  await write('new.ts', 'export const y = 2');
  const index = await readFile(join(project, '.git/index'));
  const first = await call('check', {});
  expect(first).toMatchObject({
    status: 'passed',
    criteria: { changed: true },
    replay: { status: 'unavailable', reason: 'no_accepted_baseline' },
  });
  const report = await call('report');
  expect(report.baseline).toMatchObject({ kind: 'head', head });
  expect(report.run.acceptedId).toBeUndefined();
  expect(report.changedFiles).toHaveLength(34);
  expect(report.changedFiles[0]).toMatchObject({ file: 'pay.test.ts', kind: 'test' });
  const limited = await call('report?limit=4');
  expect(limited.graph.truncated).toBe(true);
  expect(limited.graph.nodes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: 'pay.test.ts' }),
      expect.objectContaining({ file: 'pay.ts' }),
    ]),
  );
  expect(report.changedFiles).toContainEqual({ file: 'gone.ts', state: 'removed', kind: 'implementation' });
  expect(report.changedFiles).toContainEqual({ file: 'new.ts', state: 'added', kind: 'implementation' });
  const data = await call('review');
  expect(JSON.stringify(data)).not.toMatch(/omit secret|omit ignored/);
  expect((await call('diff?file=pay.ts')).before).toContain('50');
  expect(await readFile(join(project, '.git/index'))).toEqual(index);
  expect(existsSync(marker)).toBe(false);
  await call('accept-check', { taskId: first.taskId, runId: first.id, revision: first.revision }, false);
  commit();
  await restart();
  const repeated = await call('check', {});
  expect(repeated.criteria.changed).toBe(true);
  expect((await call('report')).baseline).toEqual(report.baseline);
  expect((await call('report?base=previous')).baseline.kind).toBe('previous');
  expect((await call('diff?file=pay.ts&runId=' + first.id)).before).toContain('50');
  expect(existsSync(marker)).toBe(false);
}, 60_000);

test('a changed, re-exported fixture runs the accepted data on current code and prevents silent acceptance', async () => {
  const { project, write, call } = await fixture();
  await mkdir(join(project, 'fixtures'));
  await write('fixtures/index.ts', "export {limit} from './expected'");
  await write('fixtures/expected.ts', 'export const limit = 50;');
  await write('pay.ts', 'export const pay = () => 50');
  await write(
    'pay.test.ts',
    "import {it, expect} from 'vitest'; import {limit} from './fixtures'; import {pay} from './pay'; it('price',()=>expect(pay()).toBe(limit));",
  );
  const first = await call('check', {});
  expect((await call('report')).limitations).toContain('no_baseline');
  await call('accept-check', { taskId: first.taskId, runId: first.id, revision: first.revision });
  await write('pay.ts', 'export const pay = () => 0');
  await write('fixtures/expected.ts', 'export const limit = 0;');
  const next = await call('check', {});
  expect(next).toMatchObject({
    status: 'passed',
    criteria: { changed: true, incomplete: false },
    replay: { status: 'failed', baseId: first.id },
  });
  expect((await call('report')).changedFiles[0]).toMatchObject({
    file: 'fixtures/expected.ts',
    kind: 'test',
  });
  const choice = { taskId: next.taskId, runId: next.id, revision: next.revision };
  await call('accept-check', choice, false);
  await call('approve-criteria', { ...choice, afterId: next.criteria.afterId });
  await call('accept-check', choice);
  expect(await readFile(join(project, 'fixtures/expected.ts'), 'utf8')).toContain('0;');
}, 60_000);

test('an unreadable Git version is marked explicitly without exposing partial data', async () => {
  const { write, commit, call } = await fixture();
  await write('pay.ts', 'binary\0source');
  commit();
  await write('pay.ts', 'export const pay = 50;');
  await write(
    'pay.test.ts',
    "import {it, expect} from 'vitest';import {pay} from './pay';it('price',()=>expect(pay).toBe(50));",
  );
  const latest = await call('check', {});
  expect(latest).toMatchObject({
    status: 'passed',
    gitBaseUnavailable: true,
    replay: { reason: 'no_accepted_baseline' },
  });
  const report = await call('report');
  expect(report.limitations).toEqual(expect.arrayContaining(['no_baseline', 'git_unavailable']));
  expect(report.baseline.kind).toBe('initial');
  expect(report.changedFiles).toEqual([]);
  expect(JSON.stringify(await call('review'))).not.toContain('binary');
}, 60_000);

test('replay rejects shared filesystem or raw JSON inputs before starting a worker', async () => {
  const project = { root: 'unused', vitest: 'unused' };
  const shared = evidence("import data from '../rates.json'", 'expect(pay()).toBe(data.rate)', {
    'src/pay.ts': "import {readFileSync} from 'node:fs';export function pay(){return JSON.parse(readFileSync('rates.json','utf8')).rate}",
    'rates.json': '{"rate":50}',
  });
  const changed = structuredClone(shared);
  changed.files['rates.json'] = '{"rate":0}';
  expect((await replay(project, shared, changed)).reason).toBe('expected_dependency_conflict');
  const manifest = evidence('', 'expect(pay()).toBe(50)', {
    'src/pay.ts': "import raw from '../package.json?raw';export function pay(){return JSON.parse(raw).rate}",
    'package.json': '{"rate":50}',
  });
  const next = structuredClone(manifest);
  next.files['package.json'] = '{"rate":0}';
  next.files['src/pay.test.ts'] = next.files['src/pay.test.ts'].replace('toBe(50)', 'toBe(0)');
  expect((await replay(project, manifest, next)).reason).toBe('config_dependency_conflict');
});
