import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { showcaseData } from '../scripts/showcase-data.js';
import * as native from '../src/native.js';
import * as reporting from '../src/report.js';

test('showcase captures four native checks and exact report/diff payloads, with only the first accepted', async () => {
  const checks = vi.spyOn(native, 'checkProject');
  const reports = vi.spyOn(reporting, 'makeReport');
  const diffs = vi.spyOn(reporting, 'fileDiff');
  try {
    const steps = await showcaseData();
    expect(checks).toHaveBeenCalledTimes(4);
    expect(reports).toHaveBeenCalledTimes(4);
    expect(diffs).toHaveBeenCalledTimes(12);
    const [a, b, c, d] = steps.map((step) => step.report);
    expect(a.run.accepted).toBeGreaterThan(0);
    expect(steps.map((s) => s.report.testRun.status)).toEqual(['passed', 'failed', 'passed', 'passed']);
    expect(steps.map((s) => s.report.criteria?.changed)).toEqual([false, false, true, false]);
    expect(steps.map((s) => s.report.replay?.status)).toEqual([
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
    const captured = await Promise.all(diffs.mock.results.map((row) => row.value));
    for (const [index, step] of steps.entries()) {
      const charge = step.architecture.nodes.find((n) => n.name === 'charge')!;
      const calls = step.architecture.edges.filter((e) => e.from === charge.id && e.kind === 'call');
      expect(calls).toHaveLength(index === 0 ? 1 : 2);
      const { id } = await checks.mock.results[index].value;
      expect(step.report).toStrictEqual(await reports.mock.results[index].value);
      expect(step.report.run).toMatchObject({ id, revision: index + 1, stale: false });
      expect(step.report.mode).toBe('native');
      expect(step.report.projectId).toBe(a.projectId);
      expect(step.report.testRun.source).toBe('vitest');
      const files = captured.filter((diff) => diff.runId === id);
      expect(step.files).toStrictEqual(Object.fromEntries(files.map((diff) => [diff.file, diff])));
      for (const entity of [...step.report.graph.nodes, ...step.report.graph.edges]) {
        expect(step.files[entity.file]).toMatchObject({
          file: entity.file,
          runId: id,
          baseline: step.report.baseline,
        });
      }
    }
    expect(steps[2].files['entry.test.ts'].patch).toContain('toBe(0)');
    expect(steps[3].files['entry.ts'].after).toContain('if (n < 1000) return decline();');
    expect(steps[3].files['entry.test.ts'].after).toBe(steps[0].files['entry.test.ts'].after);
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
}, 90000);
