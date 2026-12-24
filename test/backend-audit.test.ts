import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { Channel } from '../src/channel.js';
import { createDemo } from '../src/demo.js';
import type { NativeRun } from '../src/native.js';
import type { makeReport } from '../src/report.js';

type Report = Awaited<ReturnType<typeof makeReport>>;
type Ref = { id: string; revision: number };
type View = {
  current: NativeRun;
  accepted?: number;
  criteriaApproved?: number;
  stale: boolean;
  baseline: { kind: string; runId?: string };
  history: Ref[];
  before: Record<string, string>;
  after: Record<string, string>;
};
const examples = [
  {
    task: 'payment',
    auto: true,
    entry: 'charge',
    operation: 'cashback',
    fallback: 'decline',
    input: 1000,
    correct: '50',
    incorrect: '0',
    rules: 'export function cashback(n: number) { return n >= 1000 ? n * 0.05 : 0; }',
    fix: 'if (n < 1000) return decline();',
  },
  {
    task: 'admission',
    auto: false,
    entry: 'grade',
    operation: 'classify',
    fallback: 'reject',
    input: 60,
    correct: "'pass'",
    incorrect: "'fail'",
    rules: "export function classify(n: number) { return n >= 60 ? 'pass' : 'fail'; }",
    fix: 'if (n < 60) return reject();',
  },
];

test.each(examples)(
  'CLI audit on a clean Vitest project: $task',
  async (example) => {
    const { task, auto, entry, operation, fallback, input, correct, incorrect, rules, fix } = example;
    const home = await mkdtemp(join(tmpdir(), 'trace-backend-audit-'));
    const storage = join(home, 'history');
    const env = { ...process.env, TRACE_HOME: storage };
    let watcher: ChildProcess | undefined;
    let closed: Promise<number | null> | undefined;
    let db: DatabaseSync | undefined;
    let channel: Channel | undefined;
    let diagnostic = '';
    try {
      const project = await createDemo(join(home, task));
      // Only the disposable project skeleton and its installed dependencies are reused.
      for (const file of ['payment.test.ts', 'payment.ts', 'cases.ts', 'trace-adapter', '.trace']) {
        await rm(join(project, file), { recursive: true, force: true });
      }
      const source = (branch: string) =>
        [
          `import { ${operation}, ${fallback} } from './rules';`,
          `export function ${entry}(n: number) {`,
          '  ' + branch,
          `  return ${operation}(n);`,
          '}',
        ].join('\n');
      const spec = (expected: string) =>
        [
          "import { test, expect } from 'vitest';",
          `import { ${entry} } from './entry';`,
          `test('inclusive boundary', () => expect(${entry}(${input})).toBe(${expected}));`,
        ].join('\n');
      const original = source('');
      const broken = source(`if (n === ${input}) return ${fallback}();`);
      const fixed = source(fix);
      const implementation = join(project, 'entry.ts');
      const testFile = join(project, 'entry.test.ts');
      await writeFile(
        join(project, 'rules.ts'),
        rules + `\nexport function ${fallback}() { return ${incorrect}; }`,
      );
      await writeFile(implementation, original);
      await writeFile(testFile, spec(correct));

      const args = (cmd: string, ...flags: string[]) => [
        '--import',
        'tsx',
        'scripts/trace.ts',
        cmd,
        project,
        '--task',
        task,
        ...flags,
      ];
      const commands: { command: string; code: number; elapsedMs: number }[] = [];
      const publications: { revision: number; scans: number; elapsedMs: number; commands: number }[] = [];
      async function invoke(cmd: string, flags: string[] = [], code = 0) {
        const start = Date.now();
        const result = await new Promise<{ code: number; stdout: string; stderr: string }>(
          (resolve, reject) => {
            execFile(
              process.execPath,
              args(cmd, ...flags),
              { env, timeout: 45_000 },
              (error, stdout, stderr) => {
                if (error && (error.killed || typeof error.code !== 'number')) return reject(error);
                resolve({ code: Number(error?.code ?? 0), stdout, stderr });
              },
            );
          },
        );
        commands.push({ command: cmd, code: result.code, elapsedMs: Date.now() - start });
        expect(result.code, cmd + ' ' + result.stderr).toBe(code);
        return result;
      }
      async function cli<T>(cmd: string, flags: string[] = [], code = 0): Promise<T> {
        return JSON.parse((await invoke(cmd, flags, code)).stdout);
      }
      const identity = (run: Ref) => ['--run', run.id, '--revision', String(run.revision)];
      const decide = (run: Ref) => cli<{ accepted: number }>('accept-check', identity(run));
      const started = Date.now();
      const a = await cli<NativeRun>('check', ['--trust']);
      expect(a).toMatchObject({ taskId: task, status: 'passed', revision: 1 });
      expect((await decide(a)).accepted).toBeGreaterThan(0);
      const projectId = a.projectId;
      async function idle(revision: number) {
        const deadline = Date.now() + 55_000;
        do {
          const state = channel!.state(task);
          if (
            state.active &&
            state.state === 'idle' &&
            state.scans >= 1 &&
            (revision === a.revision || state.publication === 'published') &&
            state.revision >= revision
          ) {
            expect(state.revision).toBe(revision);
            return state;
          }
          if (
            watcher?.exitCode != null ||
            watcher?.signalCode ||
            state.publication === 'failed' ||
            state.error
          )
            throw Error('Watch failed: ' + JSON.stringify(state) + diagnostic);
          await pause(100);
        } while (Date.now() < deadline);
        throw Error('No current publication: ' + JSON.stringify(channel!.state(task)) + diagnostic);
      }
      if (auto) {
        db = new DatabaseSync(join(storage, 'history.sqlite'));
        db.exec('PRAGMA busy_timeout=5000');
        channel = new Channel(db, projectId, project);
        watcher = spawn(process.execPath, args('watch', '--trust', '--delay', '300'), {
          env,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        watcher.stderr!.on('data', (data) => {
          diagnostic = (diagnostic + data).slice(-2000);
        });
        closed = new Promise((resolve) => watcher!.once('close', resolve));
        await idle(a.revision);
      }

      // In watch mode no CLI request occurs between each edit and its finished publication.
      async function result(revision: number, status: 'passed' | 'failed') {
        let report: Report;
        if (auto) {
          const commandCount = commands.length;
          const edit = Date.now();
          const state = await idle(revision);
          publications.push({
            revision,
            scans: state.scans,
            elapsedMs: Date.now() - edit,
            commands: commands.length - commandCount,
          });
          const message = await cli<{ runId: string; report: Report }>('read');
          expect(message).toMatchObject({
            version: 2,
            taskId: task,
            projectId,
            revision,
            runId: state.runId,
          });
          report = message.report;
          expect(report.run.id).toBe(state.runId);
        } else {
          const check = await cli<NativeRun>('check', ['--trust'], status === 'passed' ? 0 : 1);
          report = await cli<Report>('report');
          expect(report.run.id).toBe(check.id);
        }
        expect(report).toMatchObject({
          projectId,
          taskId: task,
          mode: 'native',
          requirement: null,
          observations: [],
          run: { revision, stale: false },
          baseline: { kind: 'accepted', runId: a.id },
          testRun: { source: 'vitest', status },
          graph: { source: 'static', execution: 'unknown' },
        });
        expect(report.testRun.tests).toMatchObject([{ file: 'entry.test.ts', status }]);
        expect(report.limitations).toContain('no_observer');
        return report;
      }

      for (let i = 1; i < 20; i++) writeFileSync(implementation, broken + '\n// edit ' + i);
      writeFileSync(implementation, broken);
      const b = await result(2, 'failed');
      const from = b.graph.nodes.find((node) => node.file === 'entry.ts' && node.name === entry);
      const to = b.graph.nodes.find((node) => node.file === 'rules.ts' && node.name === fallback);
      expect(from).toBeDefined();
      expect(to).toBeDefined();
      expect(b.graph.edges).toContainEqual(
        expect.objectContaining({
          kind: 'call',
          from: from!.id,
          to: to!.id,
          state: 'added',
          file: 'entry.ts',
          line: 3,
        }),
      );

      await writeFile(testFile, spec(incorrect));
      const c = await result(3, 'passed');
      expect(c.criteria?.changed).toBe(true);
      expect(c.replay?.status, c.replay?.reason).toBe('failed');
      expect(c.changedFiles.map((row) => row.file)).toEqual(
        expect.arrayContaining(['entry.ts', 'entry.test.ts']),
      );
      const denied = await invoke('accept-check', identity(c.run), 1);
      expect(denied.stderr).toMatch(/критери/i);
      const previous = await cli<View>('review', ['--base', 'previous']);
      expect(previous.baseline).toMatchObject({ kind: 'previous', runId: b.run.id });
      expect(previous.accepted).toBeUndefined();
      expect(previous.criteriaApproved).toBeUndefined();
      expect(previous.before['entry.ts']).toBe(broken);
      expect(previous.after['entry.ts']).toBe(broken);
      const diff = await cli<{ before: string; after: string; patch: string }>('diff', [
        '--file',
        'entry.ts',
      ]);
      expect(diff.before).toBe(original);
      expect(diff.after).toBe(broken);
      expect(diff.patch).toContain(`if (n === ${input})`);

      writeFileSync(testFile, spec(correct));
      writeFileSync(implementation, fixed);
      const d = await result(4, 'passed');
      expect(d.criteria?.changed).toBe(false);
      expect(d.criteria?.afterId).toBe(a.criteria?.afterId);
      expect(d.replay?.status).toBe('unchanged');
      expect(d.changedFiles.map((row) => row.file)).toEqual(['entry.ts']);
      if (auto) {
        const status = await cli('status');
        expect(status).toMatchObject({
          projectId,
          taskId: task,
          active: true,
          state: 'idle',
          publication: 'published',
          runId: d.run.id,
          revision: 4,
        });
        await invoke('stop');
        await expect.poll(() => watcher!.exitCode, { timeout: 15_000 }).toBe(0);
        expect(channel!.state(task).active).toBe(false);
      }
      const decision = await decide(d.run);
      const restored = await cli<View>('review');
      expect(restored.accepted).toBe(decision.accepted);
      expect(restored.current.id).toBe(d.run.id);
      expect(restored.history.map((run) => run.id)).toEqual([d.run.id, c.run.id, b.run.id, a.id]);
      expect(restored.stale).toBe(false);
      expect(existsSync(join(project, 'trace-adapter'))).toBe(false);
      expect(existsSync(join(project, '.trace/plan.json'))).toBe(false);
      if (process.env.TRACE_EVIDENCE_DIR) {
        const stale = await cli<Report>('report', ['--run', c.run.id]);
        expect(stale.run.stale).toBe(true);
        const output = join(process.env.TRACE_EVIDENCE_DIR, 'backend');
        await mkdir(output, { recursive: true });
        const evidence = JSON.stringify(
          {
            synthetic: true,
            task,
            auto,
            durationMs: Date.now() - started,
            commands,
            publications,
            initial: a,
            regression: b,
            changedCriterion: c,
            previous: previous.baseline,
            diff,
            rejected: c.run.id,
            fixed: d,
            accepted: decision,
            stale,
          },
          null,
          2,
        );
        expect(evidence.includes(home) || evidence.includes(process.cwd())).toBe(false);
        await writeFile(join(output, task + '.json'), evidence + '\n');
      }
    } finally {
      if (watcher && watcher.exitCode == null && !watcher.signalCode) {
        watcher.kill('SIGTERM');
        const timer = setTimeout(() => watcher?.kill('SIGKILL'), 5000);
        try {
          await closed;
        } finally {
          clearTimeout(timer);
        }
      }
      db?.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  180_000,
);
