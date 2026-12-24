import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildGraph, type Graph } from '../src/graph.js';
import { History } from '../src/history.js';
import { checkProject } from '../src/native.js';
import { inspectProject, snapshotProject } from '../src/project.js';
import { fileDiff, makeReport } from '../src/report.js';

export type ShowcaseStep = {
  architecture: Graph;
  report: Awaited<ReturnType<typeof makeReport>>;
  files: Record<string, Awaited<ReturnType<typeof fileDiff>>>;
};

const taskId = 'payment';
const files = ['entry.ts', 'entry.test.ts', 'rules.ts'];
const rules = `export function cashback(n: number) { return n >= 1000 ? n * 0.05 : 0; }
export function decline() { return 0; }`;
const source = (branch: string) => `import { cashback, decline } from './rules';
export function charge(n: number) {
  ${branch}
  return cashback(n);
}`;
const testSource = (expected: number) => `import { test, expect } from 'vitest';
import { charge } from './entry';
test('inclusive boundary', () => expect(charge(1000)).toBe(${expected}));`;

// Only synthetic files enter this temporary repository. Its in-memory database
// and generated sources are unrelated to the user's configured TRACE_HOME.
export async function showcaseData(): Promise<ShowcaseStep[]> {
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
    await writeFile(join(root, 'package.json'), '{"name":"cashback","private":true,"type":"module"}');
    await writeFile(join(root, 'rules.ts'), rules);
    const project = await inspectProject(root);
    db = new History(':memory:', root);
    db.channel().register(taskId, 'Кешбэк при покупке от 1 000 ₽');
    const data: ShowcaseStep[] = [];
    const broken = 'if (n === 1000) return decline();';
    const stages = [
      { branch: '', expected: 50, status: 'passed', replay: 'unavailable' },
      { branch: broken, expected: 50, status: 'failed', replay: 'unchanged' },
      { branch: broken, expected: 0, status: 'passed', replay: 'failed' },
      { branch: 'if (n < 1000) return decline();', expected: 50, status: 'passed', replay: 'unchanged' },
    ] as const;
    for (const [index, stage] of stages.entries()) {
      await writeFile(join(root, 'entry.ts'), source(stage.branch));
      await writeFile(join(root, 'entry.test.ts'), testSource(stage.expected));
      const run = await checkProject(project, db, { taskId });
      if (
        run.status !== stage.status ||
        run.replay?.status !== stage.replay ||
        run.tests.length !== 1 ||
        run.criteria?.changed !== (stage.expected === 0)
      )
        throw Error(
          `Unexpected showcase result at step ${index + 1}: ${run.status} ${run.issues.join(', ')}`,
        );
      const selection = { taskId, runId: run.id };
      if (index === 0) {
        const snapshot = await snapshotProject(root, null, db.snapshotKey());
        db.decideNative({ ...selection, revision: run.revision }, snapshot, undefined);
      }
      const report = await makeReport(root, db, selection);
      const diffs: ShowcaseStep['files'] = {};
      for (const file of files) diffs[file] = await fileDiff(root, db, { ...selection, file });
      // The review intentionally limits its graph to impacted symbols. A fresh
      // baseline still needs the full call graph when continued in Studio.
      const architecture = buildGraph(Object.fromEntries(files.map((file) => [file, diffs[file].after!])));
      data.push({ report, files: diffs, architecture });
    }
    return data;
  } finally {
    db?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function generate() {
  const directory = fileURLToPath(new URL('../.trace', import.meta.url));
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory()) throw Error('Expected a local .trace directory');
  const data = await showcaseData();
  const temp = join(directory, '.showcase-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, join(directory, 'showcase-data.json'));
  } finally {
    await rm(temp, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generate();
