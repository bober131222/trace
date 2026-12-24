import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { DraftConflict, History } from '../src/history.js';
import { parsePlan } from '../src/plan.js';

const plan = (count: number) =>
  parsePlan({
    version: 1,
    task: 'Оплата',
    point: 'Payment.credit',
    testFile: 'payment.test.ts',
    scenarios: Array.from({ length: count }, (_, n) => ({
      id: 'scenario-' + n,
      input: n,
      expected: { calls: [[n]], result: true },
    })),
  });

test.each(['keep', 'apply'] as const)(
  '4 → 5 → 3 preserves the manual draft, approval and proposal across restart (%s)',
  (decision) => {
    const temp = mkdtempSync(join(tmpdir(), 'trace-drafts-'));
    const path = join(temp, 'db.sqlite');
    let db = new History(path, '/a');
    try {
      const id = db.import(plan(4))!;
      db.approve(id, plan(4), { head: 'head', files: {}, fingerprint: 'hash' });
      db.save(plan(5), id, { baseDraft: plan(4) });
      expect(db.import(plan(3))).toBe(id);
      const key = db.snapshotKey();
      db.close();
      db = new History(path, '/a');
      expect(db.snapshotKey()).toEqual(key);
      expect(key.byteLength).toBe(32);
      expect(db.import(plan(3))).toBeUndefined();
      const task = db.get(id);
      expect(task.draft).toEqual(plan(5));
      expect(task.draftSource).toBe('manual');
      expect(task.proposals).toHaveLength(1);
      const proposal = task.proposals[0];
      expect(proposal.source).toBe('agent');
      expect(proposal.plan).toEqual(plan(3));
      expect(task.versions[0]).toMatchObject({ revision: 1, draftSource: 'agent' });
      expect(task.versions[0].plan).toEqual(plan(4));
      expect(() => db.approve(id, plan(5), { head: 'other', files: {}, fingerprint: 'h2' })).toThrow(
        DraftConflict,
      );
      expect(() => db.save(plan(1), id, { baseDraft: plan(5) })).toThrow(DraftConflict);
      expect(() => db.resolve(id, proposal.id, decision, task.revision - 1)).toThrow(DraftConflict);
      expect(db.resolve(id, proposal.id, decision, task.revision)).toBe(task.revision + 1);
      expect(db.import(plan(3))).toBeUndefined();
      expect(db.get(id).proposals).toEqual([]);
      expect(db.get(id).draft).toEqual(plan(decision === 'apply' ? 3 : 5));
      expect(db.get(id).versions[0].plan).toEqual(plan(4));
    } finally {
      db.close();
      rmSync(temp, { recursive: true, force: true });
    }
  },
);

test('same title cannot choose between two tasks, addressed proposals are scoped to a project', () => {
  const db = new History(':memory:', '/a');
  try {
    const one = db.import(plan(1))!;
    const two = db.save(plan(2));
    const three = db.import(plan(3))!;
    expect([one, two]).not.toContain(three);
    expect(db.get(one).draft).toEqual(plan(1));
    expect(db.get(two).draft).toEqual(plan(2));
    db.import(plan(4), { taskId: one, baseRevision: 1 });
    expect(db.get(one).draft).toEqual(plan(4));
    db.import(plan(5), { taskId: one, baseRevision: 1 });
    expect(db.get(one).proposals).toHaveLength(1);
    expect(db.get(one).draft).toEqual(plan(4));
    expect(() => db.resolve(two, db.get(one).proposals[0].id, 'apply', 1)).toThrow(DraftConflict);
    expect(db.get(two).draft).toEqual(plan(2));
    expect(() => db.import(plan(3), { taskId: 'unknown', baseRevision: 1 })).toThrow();
  } finally {
    db.close();
  }
});

test('revision checks reject stale saves and approvals even if the draft has reverted', () => {
  const db = new History(':memory:', '/a');
  try {
    const id = db.save(plan(1));
    db.save(plan(2), id, { baseRevision: 1 });
    db.save(plan(1), id, { baseRevision: 2 });
    expect(() => db.save(plan(3), id, { baseDraft: plan(1) })).toThrow(DraftConflict);
    expect(() => db.save(plan(3), id, { baseRevision: 1, baseDraft: plan(1) })).toThrow(DraftConflict);
    expect(() => db.approve(id, plan(1), { head: 'test', files: {}, fingerprint: 'hash' }, 1)).toThrow(
      DraftConflict,
    );
    expect(db.get(id).revision).toBe(3);
  } finally {
    db.close();
  }
});

test('migration keeps the v0.1 cursor, manual changes, approvals, runs and decisions', () => {
  const temp = mkdtempSync(join(tmpdir(), 'trace-migrate-'));
  const path = join(temp, 'db.sqlite');
  const old = new DatabaseSync(path);
  old.exec(`
    CREATE TABLE projects (root TEXT PRIMARY KEY, imported TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, root TEXT REFERENCES projects, draft TEXT, updated INTEGER);
    CREATE INDEX recent ON tasks(root, updated DESC);
    CREATE TABLE snapshots (fingerprint TEXT PRIMARY KEY, files TEXT);
    CREATE TABLE versions (task TEXT REFERENCES tasks, number INTEGER, data TEXT, PRIMARY KEY(task, number));
    CREATE TABLE runs (id TEXT PRIMARY KEY, task TEXT, version INTEGER, data TEXT,
      FOREIGN KEY(task, version) REFERENCES versions);
    CREATE TABLE decisions (run TEXT PRIMARY KEY REFERENCES runs, accepted INTEGER);
    PRAGMA user_version=1;
  `);
  old.prepare('INSERT INTO projects VALUES (?,?)').run('/a', JSON.stringify(plan(4)));
  old.prepare('INSERT INTO tasks VALUES (?,?,?,?)').run('task', '/a', JSON.stringify(plan(5)), 1);
  old
    .prepare('INSERT INTO versions VALUES (?,?,?)')
    .run('task', 1, JSON.stringify({ number: 1, plan: plan(4) }));
  old.prepare('INSERT INTO runs VALUES (?,?,?,?)').run('run', 'task', 1, JSON.stringify({ id: 'run' }));
  old.prepare('INSERT INTO decisions VALUES (?,?)').run('run', 123);
  old.close();
  const db = new History(path, '/a');
  try {
    expect(db.import(plan(4))).toBeUndefined();
    expect(db.list()).toHaveLength(1);
    db.import(plan(3));
    const task = db.get('task');
    expect(task.draft).toEqual(plan(5));
    expect(task.versions[0].plan).toEqual(plan(4));
    expect(task.runs[0].accepted).toBe(123);
    expect(task.proposals[0].plan).toEqual(plan(3));
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('replaying applied or rejected messages after later edits cannot resurrect them', () => {
  const db = new History(':memory:', '/a');
  try {
    const id = db.import(plan(1))!;
    const envelope = { taskId: id, baseRevision: 1 };
    const next = plan(2);
    next.scenarios[0].input = { x: 1, y: 2 };
    db.import(next, envelope);
    db.save(plan(3), id, { baseRevision: 2 });
    const retry = structuredClone(next);
    retry.scenarios[0].input = { y: 2, x: 1 };
    expect(db.import(retry, envelope)).toBeUndefined();
    expect(db.get(id).proposals).toEqual([]);
    db.import(plan(4), envelope);
    const task = db.get(id);
    expect(task.proposals[0].baseRevision).toBe(1);
    db.resolve(id, task.proposals[0].id, 'keep', task.revision);
    db.save(plan(5), id, { baseRevision: 4 });
    expect(db.import(plan(4), envelope)).toBeUndefined();
    expect(db.get(id).proposals).toEqual([]);
    expect(db.get(id).draft).toEqual(plan(5));
  } finally {
    db.close();
  }
});

test('a legacy title can suggest a revision but cannot overwrite even an agent-only draft', () => {
  const db = new History(':memory:', '/a');
  try {
    const id = db.import(plan(1))!;
    db.import({ ...plan(2), testFile: 'different.test.ts' });
    expect(db.get(id).draft).toEqual(plan(1));
    expect(db.get(id).proposals[0].baseRevision).toBeNull();
  } finally {
    db.close();
  }
});
