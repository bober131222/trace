import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import type { History } from '../src/history.js';

test.each(['keep', 'apply'] as const)(
  'two tabs and a background import preserve 4 → 5 → 3 through restart (%s)',
  async (decision) => {
    const home = await mkdtemp(join(tmpdir(), 'trace-draft-api-'));
    const project = await createDemo(home);
    const options = { project, demo: true, database: join(home, 'trace.sqlite') };
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let app = await server(options);
    const observer = new DatabaseSync(options.database, { readOnly: true });
    const dataVersion = () => observer.prepare('PRAGMA data_version').get()!.data_version;
    const client = () => {
      const host = '127.0.0.1:4317';
      const headers = { host, origin: 'http://' + host, 'x-trace': 'review' };
      return {
        async read() {
          const res = await app.inject({ method: 'GET', url: '/api/state', headers });
          expect(res.statusCode, res.body).toBe(200);
          return res.json<{ task: ReturnType<History['get']> }>().task;
        },
        async post(action: string, payload: object, status = 200) {
          const res = await app.inject({ method: 'POST', url: '/api/' + action, headers, payload });
          expect(res.statusCode, res.body).toBe(status);
          return res.json();
        },
      };
    };
    try {
      const first = client();
      const second = client();
      const { id, draft: four, revision } = await first.read();
      const old = await second.read();
      expect(four.scenarios).toHaveLength(4);
      const five = structuredClone(four);
      five.scenarios.push({ ...five.scenarios[0], id: 'extra' });
      const three = { ...four, scenarios: four.scenarios.slice(0, 3) };
      await first.post('approve', { id, plan: four, baseRevision: revision });
      await first.post('save', { id, plan: five, baseRevision: revision });
      await second.post('save', { id, plan: three, baseRevision: old.revision }, 409);
      await second.post('approve', { id, plan: old.draft, baseRevision: old.revision }, 409);

      const file = join(project, '.trace/plan.json');
      await writeFile(file, JSON.stringify({ taskId: id, baseRevision: revision, plan: three }));
      // A GET between the file write and the next tick must not initiate an import.
      const before = dataVersion();
      expect((await second.read()).proposals).toEqual([]);
      expect(dataVersion()).toBe(before);
      await vi.advanceTimersByTimeAsync(500);
      await expect.poll(dataVersion).not.toBe(before);
      const conflict = await first.read();
      expect(conflict.proposals).toHaveLength(1);
      expect(conflict.proposals[0].plan).toEqual(three);
      expect(conflict.draft).toEqual(five);
      await first.post('approve', { id, plan: five, baseRevision: conflict.revision }, 409);
      await app.close();
      app = await server(options);
      const restored = await second.read();
      expect(restored).toEqual(conflict);
      const resolve = { id, proposalId: restored.proposals[0].id, baseRevision: restored.revision, decision };
      await first.post('resolve', { ...resolve, baseRevision: old.revision }, 409);
      expect(await second.post('resolve', resolve)).toEqual({ revision: restored.revision + 1 });
      await first.post('resolve', resolve, 409);
      const current = await first.read();
      expect(current.proposals).toEqual([]);
      expect(current.draft).toEqual(decision === 'keep' ? five : three);
      expect(current.versions).toHaveLength(1);
      expect(current.versions[0].plan).toEqual(four);
      expect(JSON.parse(await readFile(join(project, '.trace/approved.json'), 'utf8'))).toEqual(four);
    } finally {
      observer.close();
      await app.close();
      vi.useRealTimers();
      await rm(home, { recursive: true, force: true });
    }
  },
);
