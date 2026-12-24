import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { server, type Sources, type State } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { Run } from '../src/history.js';

const cases = [
  { id: 'threshold', amount: 1000, approved: true },
  { id: 'above', amount: 1200, approved: true },
  { id: 'below', amount: 900, approved: true },
  { id: 'declined', amount: 1200, approved: false },
];

test.each([
  { variant: 'boundary', calls: [0, 1, 0, 0], returns: [0, 60, 0, 0] },
  { variant: 'double', calls: [2, 2, 0, 0], returns: [50, 60, 0, 0] },
  { variant: 'correct', calls: [1, 1, 0, 0], returns: [50, 60, 0, 0] },
])(
  'browser and installed Vitest adapter agree on all four inputs for $variant',
  async ({ variant, calls, returns }) => {
    // Import a fresh browser session. Its singleton task must not inherit previous test decisions.
    vi.resetModules();
    const { showcase } = await import('../ui/showcase.js');
    const home = await mkdtemp(join(tmpdir(), 'trace-showcase-parity-'));
    let app: Awaited<ReturnType<typeof server>> | undefined;
    try {
      const project = await createDemo(home);
      app = await server({ project, database: ':memory:', demo: true });
      const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-trace': 'review' };
      async function local<T>(path: string, payload?: object): Promise<T> {
        const response = await app!.inject({
          url: '/api/' + path,
          headers,
          method: payload ? 'POST' : 'GET',
          payload,
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<T>();
      }

      const browser = (await showcase<State>('state')).task!;
      const installed = (await local<State>('state')).task!;
      expect(browser.draft).toEqual(installed.draft);
      expect(browser.runs).toEqual([]);
      await local('trust', {});
      await local('approve', { id: installed.id, plan: installed.draft, baseRevision: installed.revision });
      await showcase('approve', { id: browser.id, plan: browser.draft });
      await local('example', { variant });
      await showcase('example', { variant });

      const real = await local<Run>('run', { id: installed.id, version: 1 });
      const preview = await showcase<Run>('run', { id: browser.id, version: 1 });
      const expected = cases.map(({ id, amount, approved }, i) => ({
        id,
        input: { amount, approved },
        point: 'CashbackService.credit',
        attached: true,
        status: 'observed',
        calls: Array.from({ length: calls[i] }, () => [amount]),
        result: returns[i],
      }));
      // Local event files can be read in any order. Keep the order of calls inside each event.
      for (const result of [real, preview]) {
        expect(result.invalidated).toBe(false);
        expect(result.observations).toHaveLength(expected.length);
        expect(result.observations).toEqual(expect.arrayContaining(expected));
        expect(result.report.status).toBe(variant === 'correct' ? 'matched' : 'mismatch');
        expect(result.report.scenarios.map((s) => s.status)).toEqual(
          calls.map((n, i) => (n === (i < 2 ? 1 : 0) ? 'matched' : 'mismatch')),
        );
      }
      expect(preview.report).toEqual(real.report);

      const localCode = await local<Sources>(`files?id=${installed.id}&runId=${real.id}`);
      const browserCode = await showcase<Sources>(`files?id=${browser.id}&runId=${preview.id}`);
      for (const side of ['before', 'after'] as const) {
        expect(browserCode[side]['payment.ts']).toBe(localCode[side]['payment.ts']);
      }
    } finally {
      await app?.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  35_000,
);
