import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { History } from '../src/history.js';
import { parsePlan } from '../src/plan.js';

test('immutable approvals survive restart, edits and switching projects', () => {
  const temp = mkdtempSync(join(tmpdir(), 'TRACE история '));
  const path = join(temp, 'local.sqlite');
  const plan = parsePlan({
    version: 1,
    task: 'Test',
    point: 'A.b',
    testFile: 't.test.ts',
    scenarios: [{ id: 'one', input: null, expected: { calls: [], result: null } }],
  });
  const snap = { head: 'abc', files: { 't.test.ts': 'original' }, fingerprint: 'hash' };
  let db = new History(path, '/a/проект');
  try {
    const id = db.import(plan)!;
    db.approve(id, plan, snap);
    const edited = { ...plan, point: 'A.c' };
    expect(db.import(edited)).toBe(id);
    expect(() => db.approve(id, plan, snap)).toThrow(/Черновик/);
    const { proposals, revision } = db.get(id);
    db.resolve(id, proposals[0].id, 'apply', revision);
    db.save({ ...plan, point: 'Manual.edit' }, id, { baseDraft: edited, baseRevision: 2 });
    db.close();
    db = new History(path, '/b/проект');
    expect(db.list()).toEqual([]);
    expect(() => db.get(id)).toThrow();
    expect(db.import(plan)).not.toBe(id);
    db.close();
    db = new History(path, '/a/проект');
    expect(db.import(edited)).toBeUndefined();
    expect(db.get(id).draft.point).toBe('Manual.edit');
    expect(db.get(id).versions[0].plan).toEqual(plan);
    expect(db.files('hash')).toEqual(snap.files);
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
