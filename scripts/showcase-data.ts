import { releaseExample } from './release-example.js';
import { orders } from './orders.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildGraph, type Graph } from '../src/graph.js';
import { History } from '../src/history.js';
import { checkProject } from '../src/native.js';
import { inspectProject, snapshotProject } from '../src/project.js';
import { fileDiff, makeReport } from '../src/report.js';

type Comparison = {
  report: Awaited<ReturnType<typeof makeReport>>;
  files: Record<string, Awaited<ReturnType<typeof fileDiff>>>;
};

export type ShowcaseStep = Comparison & {
  project: string;
  sample?: number;
  version: number;
  architecture: Graph;
  previous?: Comparison;
};

type Stage = {
  files: Record<string, string>;
  status: 'passed' | 'failed';
  replay: 'unchanged' | 'failed' | 'passed';
};

// Use the very same modules for the interactive browser probe and the Vitest project.
const reviewSource = (name: string) =>
  readFile(new URL('../ui/showcase/review/' + name + '.ts', import.meta.url), 'utf8');
const testSource = (expected: number) => `import { test, expect } from 'vitest';
import { charge } from './entry';
test('inclusive boundary', () => expect(charge(1000)).toBe(${expected}));`;

// Keep the first four indices stable for existing links, notes and Studio boards.
export async function showcaseData(): Promise<ShowcaseStep[]> {
  const payment = await captureProject(
    'cashback-service',
    'payment',
    'Кешбэк при покупке от 1 000 ₽',
    {
      'rules.ts': await reviewSource('rules'),
      'entry.ts': await reviewSource('original'),
      'entry.test.ts': testSource(50),
    },
    [
      { files: { 'entry.ts': await reviewSource('broken') }, status: 'failed', replay: 'unchanged' },
      { files: { 'entry.test.ts': testSource(0) }, status: 'passed', replay: 'failed' },
      {
        files: { 'entry.ts': await reviewSource('fixed'), 'entry.test.ts': testSource(50) },
        status: 'passed',
        replay: 'unchanged',
      },
    ],
  );
  const identity = await captureProject(
    'id-format',
    'identity',
    'Формат идентификатора',
    {
      'format.ts': "export function format(id: number) { return 'ID-' + id; }",
      'format.test.ts': `import { test, expect } from 'vitest';
import { format } from './format';
test('ID prefix', () => {
  expect(format(4)).toBe('ID-4');
});`,
    },
    [
      {
        files: {
          'format.test.ts': `import { test } from 'vitest';
test('ID prefix', () => {});`,
        },
        status: 'passed',
        replay: 'passed',
      },
    ],
  );
  const paths = await captureProject(
    'path-utils',
    'paths',
    'Нормализация пути',
    {
      'path.ts': `export function normalizePath(path: string) {
  return path.trim();
}`,
      'path.test.ts': `import { test, expect } from 'vitest';
import { normalizePath } from './path';
test('preserves trailing slash', () => {
  expect(normalizePath(' /docs/ ')).toBe('/docs/');
});`,
    },
    [
      {
        files: {
          'path.ts': `export function normalizePath(path: string) {
  const value = path.trim();
  return value.endsWith('/') ? value.slice(0, -1) : value;
}`,
        },
        status: 'failed',
        replay: 'unchanged',
      },
    ],
  );
  const delivery = await captureProject(
    'orders', 'checkout', 'Бесплатная доставка от 2 000 ₽', orders.initial, orders.updates, 8,
  );
  return [...payment, ...identity, ...paths, ...delivery];
}

// Each project gets its own Git root and in-memory history. All comparisons
// use the same report API as local review, including the previous-version diff.
async function captureProject(
  name: string,
  taskId: string,
  title: string,
  initial: Record<string, string>,
  updates: readonly Stage[],
  expectedTests = 1,
): Promise<ShowcaseStep[]> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'trace-showcase-')));
  let db: History | undefined;
  try {
    await promisify(execFile)('git', ['init', '-q', '--template='], {
      cwd: root,
      env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    });
    await symlink(
      fileURLToPath(new URL('../node_modules', import.meta.url)),
      join(root, 'node_modules'),
      'junction',
    );
    await writeFile(join(root, '.gitignore'), 'node_modules\n');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name, private: true, type: 'module' }));
    const project = await inspectProject(root);
    db = new History(':memory:', root);
    db.channel().register(taskId, title);
    const data: ShowcaseStep[] = [];
    const sources: Record<string, string> = {};
    const stages = [{ files: initial, status: 'passed', replay: 'unavailable' }, ...updates];
    for (const [index, stage] of stages.entries()) {
      for (const [file, contents] of Object.entries(stage.files)) {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await writeFile(join(root, file), contents);
        sources[file] = contents;
      }
      const run = await checkProject(project, db, { taskId });
      if (
        run.status !== stage.status ||
        run.replay?.status !== stage.replay ||
        run.tests.length !== expectedTests ||
        run.criteria?.changed !== (stage.replay === 'passed' || stage.replay === 'failed')
      ) {
        throw Error(
          `Unexpected showcase result at ${name} step ${index + 1}: ${run.status}, ${run.replay?.status} ${run.issues.join(', ')}`,
        );
      }
      const selection = { taskId, runId: run.id };
      if (index === 0) {
        const snapshot = await snapshotProject(root, null, db.snapshotKey());
        db.decideNative({ ...selection, revision: run.revision }, snapshot, undefined);
      }
      const paths = Object.keys(sources);
      const { report, files } = await comparison(root, db, { ...selection, base: 'accepted' }, paths);
      // Studio needs the complete current graph, not just impacted symbols.
      const architecture = buildGraph({ ...sources });
      // Isolated, fixed demo probe. The snapshot is authored in scripts/orders.ts.
      // Never import a user's project or read arbitrary Vitest output here.
      let sample: number | undefined;
      if (initial === orders.initial) {
        const { stdout } = await promisify(execFile)(process.execPath, [
          '--import', 'tsx', '--input-type=module', '-e',
          "import {total} from './shipping/total.ts'; console.log(total(2000));",
        ], { cwd: root, timeout: 15000 });
        sample = Number(stdout.trim());
        if (!stdout.trim() || !Number.isSafeInteger(sample)) throw Error('Invalid shipping probe');
      }
      data.push({
        sample,
        project: name,
        version: run.revision,
        report,
        files,
        architecture,
        previous: index ? await comparison(root, db, { ...selection, base: 'previous' }, paths) : undefined,
      });
    }
    return data;
  } finally {
    db?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function comparison(
  root: string,
  db: History,
  query: { taskId: string; runId: string; base: 'accepted' | 'previous' },
  paths: string[],
): Promise<Comparison> {
  const report = await makeReport(root, db, query);
  const files: Comparison['files'] = {};
  for (const file of paths) files[file] = await fileDiff(root, db, { ...query, file });
  return { report, files };
}

async function generate() {
  const directory = fileURLToPath(new URL('../.trace', import.meta.url));
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory()) throw Error('Expected a local .trace directory');
  const data = await showcaseData();
  await writeFile(join(directory, 'release-review.json'), JSON.stringify(releaseExample()) + '\n');
  const temp = join(directory, '.showcase-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, join(directory, 'showcase-data.json'));
  } finally {
    await rm(temp, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generate();
