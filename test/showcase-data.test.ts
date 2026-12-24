import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { showcaseData } from '../scripts/showcase-data.js';
import * as native from '../src/native.js';
import * as reporting from '../src/report.js';

test('showcase captures native reports for four independent projects, including previous-version diffs', async () => {
  const checks = vi.spyOn(native, 'checkProject');
  const reports = vi.spyOn(reporting, 'makeReport');
  const diffs = vi.spyOn(reporting, 'fileDiff');
  try {
    const steps = await showcaseData();
    expect(checks).toHaveBeenCalledTimes(12);
    expect(reports).toHaveBeenCalledTimes(20);
    expect(diffs).toHaveBeenCalledTimes(201);
    expect(steps.map((s) => [s.project, s.version])).toEqual([
      ['cashback-service', 1], ['cashback-service', 2], ['cashback-service', 3], ['cashback-service', 4],
      ['id-format', 1], ['id-format', 2],
      ['path-utils', 1], ['path-utils', 2],
      ['orders', 1], ['orders', 2], ['orders', 3], ['orders', 4],
    ]);
    const payment = steps.slice(0, 4);
    const [a, b, c, d] = payment.map((step) => step.report);
    expect(payment.map((s) => s.report.testRun.status)).toEqual(['passed', 'failed', 'passed', 'passed']);
    expect(payment.map((s) => s.report.criteria?.changed)).toEqual([false, false, true, false]);
    expect(payment.map((s) => s.report.replay?.status)).toEqual([
      'unavailable',
      'unchanged',
      'failed',
      'unchanged',
    ]);
    expect(c.criteria?.changes).toMatchObject([
      {
        file: 'entry.test.ts',
        beforeLine: 3,
        afterLine: 3,
        possibleWeakening: true,
        before: 'expect(charge(1000)).toBe(50)',
        after: 'expect(charge(1000)).toBe(0)',
      },
    ]);
    expect(c.replay?.tests).toMatchObject([{ name: 'inclusive boundary', status: 'failed' }]);
    for (const report of [b, c, d]) {
      expect(report.run.accepted).toBeUndefined();
      expect(report.baseline.runId).toBe(a.run.id);
      const decline = report.graph.nodes.find((n) => n.name === 'decline')!;
      expect(report.graph.edges).toContainEqual(
        expect.objectContaining({
          state: 'added',
          kind: 'call',
          file: 'entry.ts',
          line: 3,
          to: decline.id,
        }),
      );
    }
    for (const [index, step] of payment.entries()) {
      const charge = step.architecture.nodes.find((n) => n.name === 'charge')!;
      const calls = step.architecture.edges.filter((e) => e.from === charge.id && e.kind === 'call');
      expect(calls).toHaveLength(index === 0 ? 1 : 2);
    }
    const captured = await Promise.all(diffs.mock.results.map((row) => row.value));
    const rendered = await Promise.all(reports.mock.results.map((row) => row.value));
    expect(new Set(steps.map((step) => step.report.projectId)).size).toBe(4);
    for (const [index, step] of steps.entries()) {
      const { id } = await checks.mock.results[index].value;
      const first = steps[index + 1 - step.version].report;
      expect(step.report.run).toMatchObject({ id, revision: step.version, stale: false });
      expect(step.report.mode).toBe('native');
      expect(step.report.projectId).toBe(first.projectId);
      expect(step.report.testRun.source).toBe('vitest');
      if (step.version === 1) {
        expect(step.report.run.accepted).toBeGreaterThan(0);
        expect(step.previous).toBeUndefined();
      } else {
        expect(step.report.run.accepted).toBeUndefined();
        expect(step.report.baseline.runId).toBe(first.run.id);
        expect(step.previous?.report.baseline).toMatchObject({
          kind: 'previous', runId: steps[index - 1].report.run.id,
        });
        expect(step.previous?.report.replay).toEqual(step.report.replay);
      }
      for (const { report, files } of step.previous ? [step, step.previous] : [step]) {
        const matches = (entry: typeof report | typeof captured[number]) =>
          ('run' in entry ? entry.run.id : entry.runId) === id && entry.baseline.kind === report.baseline.kind;
        expect(report).toStrictEqual(rendered.find(matches));
        expect(files).toStrictEqual(Object.fromEntries(captured.filter(matches).map((diff) => [diff.file, diff])));
        for (const entity of [...report.graph.nodes, ...report.graph.edges]) {
          expect(files[entity.file]).toMatchObject({ file: entity.file, runId: id, baseline: report.baseline });
        }
      }
    }
    expect(steps[2].files['entry.test.ts'].patch).toContain('toBe(0)');
    expect(steps[3].files['entry.ts'].after).toContain('if (n < 1000) return decline();');
    expect(steps[3].files['entry.test.ts'].after).toBe(steps[0].files['entry.test.ts'].after);
    expect(steps[3].previous?.files['entry.test.ts'].before).toContain('toBe(0)');
    expect(steps[3].previous?.files['entry.test.ts'].after).toContain('toBe(50)');

    const identity = steps[5].report;
    expect(identity.criteria?.changes).toMatchObject([{
      file: 'format.test.ts', before: "expect(format(4)).toBe('ID-4')", after: null, possibleWeakening: true,
    }]);
    expect(identity.testRun.status).toBe('passed');
    expect(identity.replay).toMatchObject({ status: 'passed', tests: [{ name: 'ID prefix', status: 'passed' }] });

    const paths = steps[7].report;
    expect(paths.changedFiles).toMatchObject([{ file: 'path.ts' }]);
    expect(paths.criteria?.changed).toBe(false);
    expect(paths.replay?.status).toBe('unchanged');
    expect(paths.testRun.tests).toMatchObject([{ name: 'preserves trailing slash', status: 'failed' }]);
    expect(steps.slice(8).map(s => s.sample)).toEqual([2000,2250,2250,2000]);
    const delivery = steps[9].report;
    expect(delivery.changedFiles).toHaveLength(21);
    expect(delivery.testRun.tests).toHaveLength(8);
    expect(delivery.topics[0]).toMatchObject({kind: 'failed', focus: {file: 'shipping/rules.ts', line: 2}});
    expect(steps[10].report.replay?.status).toBe('failed');
    expect(steps[11].report.testRun.status).toBe('passed');
    const raw = JSON.stringify(steps);
    expect(raw).not.toContain(tmpdir());
    expect(raw).not.toContain(process.cwd());
    expect(raw).not.toContain('trace-showcase-');
    expect(raw).not.toContain('node_modules');
  } finally {
    checks.mockRestore();
    reports.mockRestore();
    diffs.mockRestore();
  }
}, 150000);
