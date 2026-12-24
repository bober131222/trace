import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Report } from './compare.js';
import type { Observation } from './observation.js';
import type { Plan } from './plan.js';
import type { ProjectSnapshot } from './project.js';

export type Version = {
  number: number;
  plan: Plan;
  created: number;
  head: string;
  fingerprint: string;
};
export type Run = {
  id: string;
  version: number;
  created: number;
  duration: number;
  fingerprint: string;
  observations: Observation[];
  report: Report;
  invalidated: boolean;
  accepted?: number;
};
export type Task = { id: string; draft: Plan; versions: Version[]; runs: Run[] };

const migrations = [
  `
  CREATE TABLE projects (root TEXT PRIMARY KEY, imported TEXT);
  CREATE TABLE tasks (id TEXT PRIMARY KEY, root TEXT REFERENCES projects, draft TEXT, updated INTEGER);
  CREATE INDEX recent ON tasks(root, updated DESC);
  CREATE TABLE snapshots (fingerprint TEXT PRIMARY KEY, files TEXT);
  CREATE TABLE versions (task TEXT REFERENCES tasks, number INTEGER, data TEXT, PRIMARY KEY(task, number));
  CREATE TABLE runs (id TEXT PRIMARY KEY, task TEXT, version INTEGER, data TEXT,
    FOREIGN KEY(task, version) REFERENCES versions);
  CREATE TABLE decisions (run TEXT PRIMARY KEY REFERENCES runs, accepted INTEGER);
`,
];

// Immutable versions and results. Only drafts and the agent-file cursor are mutable.
export class History {
  private db: DatabaseSync;
  constructor(
    path: string,
    private root: string,
  ) {
    const db = (this.db = new DatabaseSync(path));
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    this.transaction(() => {
      const current = Number(db.prepare('PRAGMA user_version').get()!.user_version);
      if (current > migrations.length) throw Error('Обновите TRACE для этой версии базы');
      migrations.slice(current).forEach((sql) => db.exec(sql));
      db.exec('PRAGMA user_version=' + migrations.length);
      db.prepare('INSERT OR IGNORE INTO projects(root) VALUES (?)').run(root);
    });
  }
  close() {
    this.db.close();
  }
  private transaction<T>(change: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = change();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  list() {
    return this.db
      .prepare(
        "SELECT id, json_extract(draft,'$.task') AS title FROM tasks WHERE root=? ORDER BY updated DESC,rowid DESC",
      )
      .all(this.root) as { id: string; title: string }[];
  }
  get(id: string): Task {
    const row = this.db.prepare('SELECT draft FROM tasks WHERE root=? AND id=?').get(this.root, id);
    if (!row) throw Error('Задача не найдена в этом проекте');
    const versions = this.db
      .prepare('SELECT data FROM versions WHERE task=? ORDER BY number DESC')
      .all(id)
      .map((v) => JSON.parse(String(v.data)));
    const runs = this.db
      .prepare(
        'SELECT data,accepted FROM runs LEFT JOIN decisions ON runs.id=decisions.run WHERE task=? ORDER BY runs.rowid DESC',
      )
      .all(id)
      .map((r) => ({ ...JSON.parse(String(r.data)), accepted: r.accepted ?? undefined }));
    return { id, draft: JSON.parse(String(row.draft)), versions, runs };
  }
  save(plan: Plan, id?: string) {
    if (id) {
      const update = this.db
        .prepare('UPDATE tasks SET draft=?,updated=? WHERE root=? AND id=?')
        .run(JSON.stringify(plan), Date.now(), this.root, id);
      if (!update.changes) throw Error('Задача не найдена');
      return id;
    }
    const key = randomUUID();
    this.db
      .prepare('INSERT INTO tasks VALUES (?,?,?,?)')
      .run(key, this.root, JSON.stringify(plan), Date.now());
    return key;
  }
  import(plan: Plan) {
    const json = JSON.stringify(plan);
    return this.transaction(() => {
      const update = this.db
        .prepare('UPDATE projects SET imported=? WHERE root=? AND imported IS NOT ?')
        .run(json, this.root, json);
      if (!update.changes) return;
      return this.save(plan, this.list().find((t) => t.title === plan.task)?.id);
    });
  }
  private snapshot(snapshot: ProjectSnapshot) {
    this.db
      .prepare('INSERT OR IGNORE INTO snapshots VALUES (?,?)')
      .run(snapshot.fingerprint, JSON.stringify(snapshot.files));
  }
  files(fingerprint: string): Record<string, string> {
    return JSON.parse(
      String(this.db.prepare('SELECT files FROM snapshots WHERE fingerprint=?').get(fingerprint)!.files),
    );
  }
  approve(id: string, plan: Plan, snapshot: ProjectSnapshot) {
    return this.transaction(() => {
      const task = this.get(id);
      if (JSON.stringify(task.draft) !== JSON.stringify(plan))
        throw Error('Черновик изменился. Обновите страницу');
      const number = task.versions.length + 1;
      this.snapshot(snapshot);
      const data: Version = {
        number,
        plan,
        created: Date.now(),
        head: snapshot.head,
        fingerprint: snapshot.fingerprint,
      };
      this.db.prepare('INSERT INTO versions VALUES (?,?,?)').run(id, number, JSON.stringify(data));
      return data;
    });
  }
  record(id: string, run: Run, snapshot: ProjectSnapshot) {
    this.transaction(() => {
      this.get(id);
      this.snapshot(snapshot);
      this.db.prepare('INSERT INTO runs VALUES (?,?,?,?)').run(run.id, id, run.version, JSON.stringify(run));
    });
  }
  accept(id: string, runId: string, fingerprint: string) {
    this.transaction(() => {
      const {
        runs: [run],
        versions: [version],
      } = this.get(id);
      if (
        !run ||
        run.id !== runId ||
        run.version !== version.number ||
        run.invalidated ||
        run.fingerprint !== fingerprint ||
        run.report.status !== 'matched'
      ) {
        throw Error('Нужна новая успешная проверка текущей версии');
      }
      this.db.prepare('INSERT OR IGNORE INTO decisions VALUES (?,?)').run(run.id, Date.now());
    });
  }
}
