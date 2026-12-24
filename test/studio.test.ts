import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import Fastify, { type FastifyInstance } from 'fastify';
import { expect, test } from 'vitest';
import { registerStudio } from '../src/studio.js';
import { server } from '../src/api.js';
import { createDemo } from '../src/demo.js';
import { type Graph } from '../src/graph.js';

const projectId = 'accounts';
const board = '/api/studio/board';
const graphUrl = '/api/studio/graph';
const history = '/api/studio/history';
const initial = {
  source: 'accounts',
  title: 'Пользователи',
  sample: false,
  partial: false,
  nodes: [
    { id: 'a', name: 'signup', file: 'auth.ts', kind: 'function', x: 30, y: 0, line: 3, end: 5 },
    { id: 'b', name: 'issue', file: '', kind: 'service', x: -20, y: 0, code: '// proposed' },
  ],
  edges: [{ from: 'a', to: 'b' }],
  notes: [{ id: 'todo', text: 'Убрать прямой вызов', x: 0, y: 50 }],
};

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), 'trace-studio-'));
  const root = join(temp, 'local');
  await mkdir(root);
  const clients: FastifyInstance[] = [];
  return {
    root,
    temp,
    client(id = projectId) {
      const app = Fastify();
      clients.push(app);
      app.setErrorHandler((err, _request, reply) => reply.code(400).send({ error: String(err) }));
      registerStudio(app, id, join(temp, 'db.sqlite'), root, new Uint8Array(32));
      return app;
    },
    async dispose() {
      await Promise.all(clients.map((a) => a.close()));
      await rm(temp, { recursive: true, force: true });
    },
  };
}

function save(app: FastifyInstance, revision: number, plan: object = initial, id = projectId) {
  return app.inject({ method: 'POST', url: board, payload: { projectId: id, revision, plan } });
}

test('two clients synchronize by revision, reject a competing save and recover after restart', async () => {
  const f = await fixture();
  try {
    const a = f.client(),
      b = f.client();
    expect((await a.inject(board)).json()).toEqual({ projectId, revision: 0, plan: null });
    expect((await b.inject(board + '?revision=0')).json()).toEqual({ projectId, revision: 0 });
    const rival = { ...initial, title: 'Другой план' };
    const results = await Promise.all([save(a, 0), save(b, 0, rival)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = results[0].statusCode === 200 ? initial : rival;
    const saved = { projectId, revision: 1, plan: winner };
    expect(results.find((r) => r.statusCode === 200)?.json()).toEqual(saved);
    expect(results.find((r) => r.statusCode === 409)?.json()).toMatchObject({ projectId, revision: 1 });
    expect((await b.inject(board + '?revision=0')).json()).toEqual(saved);
    expect((await b.inject(board + '?revision=1')).json()).toEqual({ projectId, revision: 1 });
    expect((await save(b, 1, { ...initial, title: 'После правок' })).statusCode).toBe(200);
    expect((await a.inject(board + '?version=1')).json()).toEqual(saved);
    expect((await save(a, 1)).statusCode).toBe(409);
    expect((await save(a, 2, initial, 'another')).statusCode).toBe(409);
    await a.close();
    await b.close();
    const restarted = f.client();
    expect((await restarted.inject(board)).json()).toMatchObject({
      revision: 2,
      plan: { title: 'После правок' },
    });
    expect((await restarted.inject(history)).json()).toEqual({
      projectId,
      history: [
        { revision: 2, at: expect.any(Number) },
        { revision: 1, at: expect.any(Number) },
      ],
    });
    // Restoring an old snapshot creates a new revision without deleting the intervening edit.
    expect((await save(restarted, 2, winner)).json()).toEqual({ ...saved, revision: 3 });
    expect((await restarted.inject(board + '?version=2')).json()).toMatchObject({
      plan: { title: 'После правок' },
    });
  } finally {
    await f.dispose();
  }
});

test('history retains 50 revisions per project, without leaking data to a second project', async () => {
  const f = await fixture();
  try {
    const a = f.client(),
      b = f.client('other');
    expect((await save(b, 0, { ...initial, title: 'Сосед' }, 'other')).statusCode).toBe(200);
    for (let i = 0; i < 52; i++) expect((await save(a, i)).statusCode).toBe(200);
    const entries = (await a.inject(history)).json().history;
    expect(entries).toHaveLength(50);
    expect(entries[0].revision).toBe(52);
    expect(entries.at(-1).revision).toBe(3);
    expect((await a.inject(board + '?version=2')).statusCode).toBe(404);
    expect((await b.inject(board + '?version=3')).statusCode).toBe(404);
    expect((await b.inject(board)).json()).toMatchObject({
      projectId: 'other',
      revision: 1,
      plan: { title: 'Сосед' },
    });
    expect((await b.inject(history)).json().history).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

test('invalid board mutations never advance a revision', async () => {
  const f = await fixture();
  try {
    const app = f.client();
    for (const patch of [
      { title: '' },
      { nodes: [...initial.nodes, initial.nodes[0]] },
      { nodes: Array.from({ length: 61 }, (_, i) => ({ ...initial.nodes[0], id: String(i) })), edges: [] },
      { edges: [{ from: 'a', to: 'missing' }] },
      { edges: [{ from: 'a', to: 'a' }] },
      { edges: [...initial.edges, ...initial.edges] },
      { notes: [{ ...initial.notes[0], text: 'x'.repeat(501) }] },
      { notes: [{ ...initial.notes[0], id: 'b' }] },
      { agentToken: 'not-part-of-a-board' },
    ])
      expect((await save(app, 0, { ...initial, ...patch })).statusCode).toBe(400);
    expect((await save(app, -1)).statusCode).toBe(400);
    expect((await app.inject(board + '?version=1&revision=1')).statusCode).toBe(400);
    expect((await app.inject(board + '?revision=1.5')).statusCode).toBe(400);
    expect((await app.inject(history)).json().history).toEqual([]);
  } finally {
    await f.dispose();
  }
});

test('live source ranges and graph are bound to one fingerprint, without loading ignored files or executing code', async () => {
  const f = await fixture();
  try {
    const app = f.client();
    await promisify(execFile)('git', ['init', '-q', '--template=', f.root]);
    const code = [
      "import { issue } from './mail';",
      "throw new Error('never load application code');",
      'export function signup() {',
      '  issue();',
      '}',
    ].join('\r\n');
    await writeFile(join(f.root, 'auth.ts'), code);
    await writeFile(join(f.root, 'mail.ts'), 'export function issue(){}');
    await writeFile(join(f.root, '.gitignore'), 'ignored.ts\n');
    for (const file of ['ignored.ts', 'tokens.ts', '.env'])
      await writeFile(join(f.root, file), 'secret data');
    const first = await app.inject(graphUrl);
    expect(first.statusCode).toBe(200);
    const { graph, fingerprint } = first.json() as { graph: Graph; fingerprint: string };
    expect(graph.edges.find((e) => e.kind === 'call' && e.line === 4)).toMatchObject({
      resolution: 'resolved',
      line: 4,
      file: 'auth.ts',
    });
    expect(graph.incomplete).toBe(true);
    expect(graph.limitations).toContain('excluded_files');
    expect(first.body).not.toMatch(/ignored\.ts|tokens\.ts|secret data|never load/);
    const poll = graphUrl + '?fingerprint=' + fingerprint;
    expect((await app.inject(poll)).json()).toEqual({ projectId, fingerprint });
    expect((await app.inject(graphUrl)).json().graph).toEqual(graph);
    const read = (file = 'auth.ts', line = 1, end?: number) =>
      app.inject(
        '/api/studio/code?' +
          new URLSearchParams({
            file,
            fingerprint,
            line: String(line),
            ...(end !== undefined && { end: String(end) }),
          }),
      );
    expect((await read('auth.ts', 4)).json()).toEqual({ projectId, file: 'auth.ts', line: 4, code });
    expect((await read('auth.ts', 3, 5)).json().code).toBe(code.slice(code.indexOf('export')));
    expect((await read('auth.ts', 4, 4)).json().code).toBe('  issue();');
    expect((await read('auth.ts', 2, 1)).statusCode).toBe(400);
    expect((await read('auth.ts', 6)).statusCode).toBe(400);
    expect((await read('auth.ts', 1, 6)).statusCode).toBe(400);
    for (const file of ['ignored.ts', 'tokens.ts', '.env', '../db.sqlite', 'toString']) {
      const missing = await read(file);
      expect(missing.statusCode).toBe(404);
      expect(missing.body).not.toContain('secret data');
    }
    await writeFile(join(f.root, 'auth.ts'), 'export function signup() {}');
    expect((await read()).statusCode).toBe(409);
    const second = (await app.inject(poll)).json();
    expect(second.fingerprint).not.toBe(fingerprint);
    expect(second.graph.edges).toEqual([]);
    await symlink(join(f.temp, 'db.sqlite'), join(f.root, 'unexpected.ts'));
    expect((await app.inject(graphUrl)).statusCode).toBe(400);
  } finally {
    await f.dispose();
  }
}, 20000);

test('one context request returns ordered visible fragments or fails as a whole', async () => {
  const f = await fixture();
  try {
    await promisify(execFile)('git', ['init', '-q', '--template=', f.root]);
    const app = f.client();
    const file = 'signup.ts';
    await writeFile(join(f.root, file), '// line 1\r\n// line 2\r// line 3\u2028// line 4\n// line 5');
    await writeFile(join(f.root, 'large.ts'), '//' + 'x'.repeat(65000));
    await writeFile(join(f.root, 'tokens.ts'), 'secret data');
    const fingerprint = (await app.inject(graphUrl)).json().fingerprint;
    const range = { file, line: 2, end: 4 };
    const request = (ranges: (typeof range)[], project = projectId) =>
      app.inject({
        method: 'POST',
        url: '/api/studio/context',
        payload: { projectId: project, fingerprint, ranges },
      });
    const good = await request([{ file, line: 5, end: 5 }, range, { file, line: 1, end: 3 }]);
    expect(good.statusCode).toBe(200);
    expect(good.json()).toEqual({
      projectId,
      codes: ['// line 5', '// line 2\r// line 3\u2028// line 4', '// line 1\r\n// line 2\r// line 3'],
    });
    const hidden = await request([range, { file: 'tokens.ts', line: 1, end: 1 }]);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).not.toMatch(/secret data|line 2/);
    const big = { file: 'large.ts', line: 1, end: 1 };
    expect((await request([big, big])).statusCode).toBe(413);
    expect((await request(Array(61).fill(range))).statusCode).toBe(400);
    expect((await request([{ file, line: 1, end: 6 }])).statusCode).toBe(400);
    expect((await request([range], 'wrong-project')).statusCode).toBe(409);
    await writeFile(join(f.root, file), '// changed');
    expect((await request([range])).statusCode).toBe(409);
  } finally {
    await f.dispose();
  }
}, 20000);

test('Studio routes inherit local TRACE request checks and keep inspection independent of execution trust', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'trace-studio-server-'));
  const project = await createDemo(temp);
  const app = await server({ project, database: join(temp, 'app.sqlite') });
  const host = '127.0.0.1:4317';
  const headers = { host, origin: 'http://' + host, 'x-trace': 'review' };
  try {
    const ws = (await app.inject({ url: '/api/workspace', headers: { host } })).json();
    expect(ws.trusted).toBe(false);
    const payload = { projectId: ws.projectId, revision: 0, plan: initial };
    const write = (h: Record<string, string>) =>
      app.inject({ url: board, method: 'POST', payload, headers: h });
    expect((await write({ host })).statusCode).toBe(403);
    expect((await write({ host, origin: headers.origin })).statusCode).toBe(403);
    expect((await write({ ...headers, origin: 'http://127.0.0.1:4399' })).statusCode).toBe(403);
    expect((await app.inject({ url: graphUrl, headers: { host: 'other.test' } })).statusCode).toBe(403);
    expect(
      (await app.inject({ url: history, headers: { host, origin: 'https://example.test' } })).statusCode,
    ).toBe(403);
    const first = await write(headers);
    expect(first.json()).toEqual({ ...payload, revision: 1 });
    expect(first.headers['cache-control']).toBe('no-store');
    const graph = (await app.inject({ url: graphUrl, headers: { host } })).json();
    expect(graph.projectId).toBe(ws.projectId);
    const read = {
      url: '/api/studio/context',
      method: 'POST' as const,
      payload: {
        projectId: ws.projectId,
        fingerprint: graph.fingerprint,
        ranges: [{ file: 'payment.ts', line: 1, end: 1 }],
      },
    };
    expect((await app.inject({ ...read, headers: { host } })).statusCode).toBe(403);
    expect((await app.inject({ ...read, headers })).json()).toEqual({
      projectId: ws.projectId,
      codes: [expect.any(String)],
    });
    expect((await app.inject({ url: '/api/workspace', headers: { host } })).json().trusted).toBe(false);
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
}, 20000);
