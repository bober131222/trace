import { afterEach, expect, test, vi } from 'vitest';
import type { State, Sources } from '../src/api.js';
import type { Run } from '../src/history.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('the public example runs real methods, keeps the exact diff and accepts only a current match', async () => {
  const { CashbackService } = await import('../examples/cashback/payment.js');
  const credit = vi.spyOn(CashbackService.prototype, 'credit');
  const { showcase } = await import('../ui/showcase.js');
  const fetch = vi.fn(() => { throw Error('Unexpected request'); });
  vi.stubGlobal('fetch', fetch);

  const state = () => showcase<State>('state?id=');
  const initial = await state();
  const { id, draft } = initial.task!;
  const scope = { id, version: 1 };
  const approve = () => showcase('approve', { id, plan: draft });
  const choose = (variant: string) => showcase('example', { variant });
  const run = () => showcase<Run>('run', scope);
  const accept = (runId: string) => showcase('accept', { ...scope, runId });
  const files = (runId: string) => showcase<Sources>('files?id=' + id + '&runId=' + runId);
  expect(initial).toMatchObject({ trusted: true, demo: true, task: { runs: [], versions: [] } });
  await expect(run()).rejects.toThrow();
  await expect(choose('boundary')).rejects.toThrow();
  await expect(showcase('approve', { id, plan: { ...draft, testFile: 'foreign.ts' } })).rejects.toThrow();
  await approve();
  await expect(approve()).rejects.toThrow();
  await expect(choose('constructor')).rejects.toThrow();
  await expect(showcase('save', { ...scope, plan: draft })).rejects.toThrow();

  await choose('boundary');
  const first = await run();
  expect(first.report.scenarios.map(row => row.status)).toEqual(['mismatch', 'matched', 'matched', 'matched']);
  expect(credit.mock.calls).toEqual([[1200]]);
  await expect(accept(first.id)).rejects.toThrow();
  await choose('double');
  const second = await run();
  expect(second.report.scenarios[0]).toMatchObject({
    status: 'mismatch', differences: [{ path: 'calls.length', expected: 1, actual: 2 }],
  });
  expect(second.observations[0]).toMatchObject({ calls: [[1000], [1000]], result: 50 });

  await choose('correct');
  expect((await state()).stale).toBe(true);
  const last = await run();
  expect(last.report.status).toBe('matched');
  expect(credit).toHaveBeenCalledTimes(7);
  const { before, after } = await files(first.id);
  expect(before['payment.ts']).toContain('amount < 1000');
  expect(after['payment.ts']).toBe(before['payment.ts'].replace('amount < 1000', 'amount <= 1000'));
  expect(after[draft.testFile]).toContain('calls.push(args)');
  expect((await files(second.id)).after['payment.ts']).toBe(
    before['payment.ts'].replace('return cashback.credit(amount);', 'await cashback.credit(amount);\n  return cashback.credit(amount);'),
  );
  expect((await files(last.id)).after).toEqual(before);
  await expect(files('unknown')).rejects.toThrow();
  await choose('double');
  await expect(accept(last.id)).rejects.toThrow();
  await choose('correct');
  await accept(last.id);
  expect((await state()).task!.runs[0].accepted).toBeDefined();
  expect(initial.task!.versions).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});

test('a new page starts from scratch and real execution errors cannot produce matches', async () => {
  const { CashbackService } = await import('../examples/cashback/payment.js');
  vi.spyOn(CashbackService.prototype, 'credit').mockRejectedValue(new Error('Unavailable service'));
  const { showcase } = await import('../ui/showcase.js');
  const { id, draft, runs } = (await showcase<State>('state')).task!;
  expect(runs).toHaveLength(0);
  await showcase('approve', { id, plan: draft });
  const result = await showcase<Run>('run', { id, version: 1 });
  expect(result.report.status).toBe('unverified');
  expect(result.observations[0]).toMatchObject({ status: 'unverified', error: 'Error: Unavailable service' });
  await expect(showcase('accept', { id, version: 1, runId: result.id })).rejects.toThrow();
});

test('reload restores the approved browser plan, accepted run and selected implementation in this tab', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('window', {});
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const { showcase } = await import('../ui/showcase.js');
  const { id, draft } = (await showcase<State>('state')).task!;
  await showcase('approve', { id, plan: draft });
  const result = await showcase<Run>('run', { id, version: 1 });
  await showcase('accept', { id, version: 1, runId: result.id });
  await showcase('example', { variant: 'double' });
  vi.resetModules();
  const restored = await import('../ui/showcase.js');
  const state = await restored.showcase<State>('state');
  expect(state.stale).toBe(true);
  expect(state.task!.runs[0]).toMatchObject({ ...result, accepted: expect.any(Number) });
  expect((await restored.showcase<Run>('run', { id, version: 1 })).report.status).toBe('mismatch');
  values.set([...values.keys()][0], '{"runs": [false]}');
  vi.resetModules();
  const fresh = await import('../ui/showcase.js');
  expect(await fresh.showcase<State>('state')).toMatchObject({
    warning: expect.stringContaining('восстановить'), task: { runs: [], versions: [] },
  });
});
