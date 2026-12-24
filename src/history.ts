import { Channel } from './channel.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import type { compareCriteria } from './criteria.js';
import type { NativeRun } from './native.js';
import type { Report } from './compare.js';
import type { Observation } from './observation.js';
import type { Plan } from './plan.js';
import type { ProjectSnapshot } from './project.js';

export type Version = {
  draftSource?: Source;
  revision?: number;
  number: number;
  plan: Plan;
  created: number;
  head: string;
  fingerprint: string;
};
export type Run = {
  criteria?: ReturnType<typeof compareCriteria>;
  id: string;
  version: number;
  created: number;
  duration: number;
  fingerprint: string;
  observations: Observation[];
  report: Report;
  invalidated: boolean;
  failure?:
    'running' | 'watch_failed' | 'snapshot_failed' | 'changed' | 'timeout' | 'cancelled' | 'vitest_failed';
  accepted?: number;
};
export type Task = { id: string; draft: Plan; versions: Version[]; runs: Run[] };

type WorkspaceRun = {
  id: string;
  revision: number;
  status: string;
  created: number;
  accepted?: number | null;
  criteriaApproved?: number | null;
  running?: boolean;
};
type WorkspaceTask = {
  taskId: string;
  title?: string;
  active: boolean;
  state: string;
  error?: string;
  feedback?: string;
  publication?: string;
  revision: number;
  runId?: string;
  history: WorkspaceRun[];
};
type WorkspaceSummary = { tasks: WorkspaceTask[]; conflicts: number; conflictTask?: string };

type Source = 'legacy' | 'manual' | 'agent';
type Proposal = { source: 'agent'; id: string; plan: Plan; baseRevision: number | null; created: number };
type Draft = { draft: Plan; revision: number; draftSource: Source; proposals: Proposal[] };
type Base = { baseRevision?: number; baseDraft?: Plan };

export class DraftConflict extends Error {
  constructor() {
    super('Черновик изменился. Получите текущую ревизию и проверьте предложения агента.');
  }
}

// Preserve scenario and call order but treat reordered JSON object keys as the same delivery.
function deliveryId(plan: Plan) {
  const canonical = JSON.stringify(plan, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
  return createHash('sha256').update(canonical).digest('hex');
}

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
  `
  ALTER TABLE tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy';
  CREATE TABLE deliveries (
    task TEXT NOT NULL REFERENCES tasks, base INTEGER NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(task, base, digest)
  );
  CREATE TABLE proposals (
    id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks, base INTEGER,
    plan TEXT NOT NULL, created INTEGER NOT NULL, decision TEXT
  );
  CREATE INDEX by_task ON proposals(task, decision);
  CREATE TABLE snapshot_key (id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL);
  INSERT INTO snapshot_key VALUES (1,randomblob(32));
`,
  `
  ALTER TABLE projects ADD COLUMN test_scope TEXT;
  CREATE TABLE native_runs (id TEXT PRIMARY KEY, root TEXT NOT NULL REFERENCES projects, data TEXT NOT NULL);
  CREATE INDEX native_by_project ON native_runs(root);
`,
  `
  ALTER TABLE projects ADD COLUMN project_id TEXT;
  UPDATE projects SET project_id=lower(hex(randomblob(16)));
  ALTER TABLE native_runs ADD COLUMN task TEXT NOT NULL DEFAULT 'default';
  ALTER TABLE native_runs ADD COLUMN revision INTEGER;
  ALTER TABLE native_runs ADD COLUMN paths TEXT;
  ALTER TABLE native_runs ADD COLUMN accepted INTEGER;
  ALTER TABLE native_runs ADD COLUMN approved INTEGER;
  CREATE UNIQUE INDEX native_revision ON native_runs(root,task,revision);
  CREATE INDEX native_task ON native_runs(root,task);
`,
  `
  CREATE TABLE native_origins (
    root TEXT NOT NULL REFERENCES projects,task TEXT NOT NULL,data TEXT NOT NULL, paths TEXT NOT NULL,
    PRIMARY KEY(root,task)
  );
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
      if (current !== migrations.length) db.exec('PRAGMA user_version=' + migrations.length);
      db.prepare('INSERT OR IGNORE INTO projects(root,project_id) VALUES (?,lower(hex(randomblob(16))))').run(
        root,
      );
    });
  }
  private exchange?: Channel;
  channel() {
    return (this.exchange ??= new Channel(this.db, this.projectId(), this.root));
  }
  private workspaceCache?: { key: string; summary: WorkspaceSummary };

  // Avoid parsing test results and criteria on every browser poll. SQLite's
  // data_version covers other processes; total_changes covers this connection.
  workspace(): WorkspaceSummary {
    const channel = this.channel();
    this.db.exec('BEGIN');
    try {
      const version = this.db
        .prepare('SELECT data_version, total_changes() AS writes FROM pragma_data_version')
        .get()!;
      const key = version.data_version + '/' + version.writes;
      const cached = this.workspaceCache;
      if (cached?.key === key) {
        const owner = cached.summary.tasks[0];
        // A killed supervisor cannot update its last recorded status.
        if (!owner?.active || channel.state(owner.taskId).active) return cached.summary;
      }

      const entries = new Map<string, { created: number; history: WorkspaceRun[] }>();
      const registered = this.db.prepare(`
        SELECT c.task, json_extract(o.data,'$.created') AS created
        FROM channel_tasks c LEFT JOIN native_origins o ON o.root=? AND o.task=c.task
        WHERE c.project=? ORDER BY c.rowid DESC`).all(this.root, this.projectId());
      for (const row of registered)
        entries.set(String(row.task), { created: Number(row.created ?? 0), history: [] });

      // Include pre-channel history too. Never fetch snapshots, source excerpts,
      // observer arguments, channel tokens or process identifiers for the client.
      const runs = this.db.prepare(`
        SELECT task, id, COALESCE(revision,0) AS revision, accepted, approved AS criteriaApproved,
          json_extract(data,'$.status') AS status, json_extract(data,'$.created') AS created,
          EXISTS(SELECT 1 FROM json_each(native_runs.data,'$.issues') WHERE value='running') AS running
        FROM native_runs WHERE root=? ORDER BY rowid DESC`).all(this.root) as
        (Omit<WorkspaceRun, 'running'> & { task: string; running: number })[];
      for (const { task, running, ...run } of runs) {
        if (!entries.has(task)) entries.set(task, { created: run.created, history: [] });
        entries.get(task)!.history.push({ ...run, running: !!running });
      }
      const redact = (text?: string) => text?.replaceAll(this.root, '[project]');
      const tasks = Array.from(entries, ([taskId, { history }]) => {
        const { active, state, title, error, feedback, publication, revision, runId } = channel.state(taskId);
        const latest = history[0];
        return {
          taskId, active, state, publication, history,
          title: redact(title), error: redact(error), feedback: redact(feedback),
          revision: runId ? revision : latest?.revision ?? 0,
          runId: runId ?? latest?.id,
        };
      });
      const recent = (task: WorkspaceTask) => task.history[0]?.created ?? entries.get(task.taskId)!.created;
      tasks.sort((a, b) => Number(b.active) - Number(a.active) || recent(b) - recent(a));
      const pending = this.db.prepare(`
        SELECT p.task, COUNT(*) AS count FROM tasks t JOIN proposals p ON p.task=t.id
        WHERE t.root=? AND p.decision IS NULL GROUP BY p.task ORDER BY t.updated DESC,t.rowid DESC`)
        .all(this.root);
      const summary = {
        tasks,
        conflicts: pending.reduce((total, row) => total + Number(row.count), 0),
        conflictTask: pending.length ? String(pending[0].task) : undefined,
      };
      this.workspaceCache = { key, summary };
      return summary;
    } finally {
      this.db.exec('COMMIT');
    }
  }
  registerOrigin(
    taskId: string,
    title: string,
    revision: number,
    snapshot: ProjectSnapshot & { paths: string[] },
    plan: NativeRun['plan'],
  ) {
    const channel = this.channel();
    this.transaction(() => {
      const previous = this.latestNative(taskId);
      const old = channel.state(taskId);
      if (
        revision !== (previous?.revision ?? 0) ||
        (old.title && old.title !== title && (revision !== 0 || old.title !== taskId))
      )
        throw Error('Задача уже существует или изменилась');
      if (!previous) {
        const origin: NativeRun = {
          projectId: this.projectId(),
          taskId,
          revision: 0,
          id: 'initial',
          created: Date.now(),
          duration: 0,
          tests: [],
          issues: ['initial'],
          scope: this.nativeScope(taskId),
          status: 'unverified',
          plan,
          fingerprint: snapshot.fingerprint,
          head: snapshot.head,
        };
        this.snapshot(snapshot);
        this.db
          .prepare('INSERT OR IGNORE INTO native_origins VALUES (?,?,?,?)')
          .run(this.root, taskId, JSON.stringify(origin), JSON.stringify(snapshot.paths));
      }
      channel.register(taskId, title);
      if (previous?.revision && !old.runId) {
        channel.begin(taskId, previous.id, previous.revision);
        channel.failPublication(taskId, previous.id, previous.revision);
      }
    });
  }
  projectId(): string {
    return String(this.db.prepare('SELECT project_id FROM projects WHERE root=?').get(this.root)!.project_id);
  }
  nativeScope(taskId = 'default'): string | null {
    const last = this.latestNative(taskId);
    if (last) return last.scope;
    if (taskId !== 'default') return null;
    return this.db.prepare('SELECT test_scope FROM projects WHERE root=?').get(this.root)!.test_scope as
      string | null;
  }
  beginNative(run: NativeRun) {
    const channel = this.channel();
    this.transaction(() => {
      const previous = this.latestNative(run.taskId);
      run.revision = (previous?.revision ?? 0) + 1;
      run.previousId = previous?.id;
      channel.begin(run.taskId, run.id, run.revision);
      if (!run.title)
        this.db
          .prepare('UPDATE channel_tasks SET publication=NULL WHERE project=? AND task=?')
          .run(run.projectId, run.taskId);
      const base = this.db
        .prepare(
          `SELECT id FROM native_runs WHERE root=? AND task=? AND accepted IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
        )
        .get(this.root, run.taskId);
      if (base) run.acceptedId = String(base.id);
      this.db
        .prepare('INSERT INTO native_runs(id,root,task,revision,data) VALUES (?,?,?,?,?)')
        .run(run.id, this.root, run.taskId, run.revision, JSON.stringify(run));
    });
  }
  captureNative(
    run: NativeRun,
    snapshot: ProjectSnapshot & { paths: string[] },
    gitBase?: ProjectSnapshot,
  ) {
    this.transaction(() => {
      if (gitBase) this.snapshot(gitBase);
      this.snapshot(snapshot);
      this.db
        .prepare(
          `UPDATE native_runs SET paths=?, data=? WHERE root=? AND id=? AND json_extract(data,'$.issues[0]')='running'`,
        )
        .run(JSON.stringify(snapshot.paths), JSON.stringify(run), this.root, run.id);
    });
  }
  finishNative(run: NativeRun) {
    this.transaction(() => {
      const change = this.db
        .prepare(
          `UPDATE native_runs SET data=? WHERE root=? AND id=? AND task=? AND revision=?
        AND json_extract(data,'$.issues[0]')='running'`,
        )
        .run(JSON.stringify(run), this.root, run.id, run.taskId, run.revision);
      if (!change.changes) throw Error('Попытка уже завершена или не найдена');
    });
  }
  latestNative(taskId = 'default'): NativeRun | undefined {
    const row = this.db
      .prepare('SELECT data FROM native_runs WHERE root=? AND task=? ORDER BY rowid DESC LIMIT 1')
      .get(this.root, taskId);
    if (row) return JSON.parse(String(row.data));
  }
  nativeRecord(taskId: string, id?: string) {
    const row = id
      ? this.db
          .prepare('SELECT data,paths,accepted,approved FROM native_runs WHERE root=? AND task=? AND id=?')
          .get(this.root, taskId, id)
      : (this.db
          .prepare(
            'SELECT data,paths,NULL AS accepted,NULL AS approved FROM native_origins WHERE root=? AND task=?',
          )
          .get(this.root, taskId) ??
        this.db
          .prepare(
            `SELECT data,paths,accepted,approved FROM native_runs WHERE root=? AND task=? AND json_extract(data,'$.fingerprint') IS NOT NULL ORDER BY rowid LIMIT 1`,
          )
          .get(this.root, taskId));
    if (!row) return;
    const run: NativeRun = JSON.parse(String(row.data));
    const files = run.fingerprint ? this.files(run.fingerprint) : {};
    return {
      run,
      files,
      paths: row.paths ? (JSON.parse(String(row.paths)) as string[]) : undefined,
      accepted: row.accepted as number | null,
      criteriaApproved: row.approved as number | null,
    };
  }
  nativeHistory(taskId: string) {
    return this.db
      .prepare(
        `SELECT id, revision, accepted, approved AS criteriaApproved,
      json_extract(data,'$.status') AS status, json_extract(data,'$.created') AS created
      FROM native_runs WHERE root=? AND task=? ORDER BY rowid DESC`,
      )
      .all(this.root, taskId);
  }
  decideNative(
    input: { taskId: string; runId: string; revision: number; afterId?: string },
    current: { fingerprint: string; scan: { verify(): void } },
    plan: unknown,
  ) {
    return this.transaction(() => {
      const run = this.latestNative(input.taskId);
      if (
        !run ||
        run.id !== input.runId ||
        run.revision !== input.revision ||
        run.projectId !== this.projectId() ||
        run.status !== 'passed' ||
        !run.tests.length ||
        run.issues.length ||
        !run.criteria ||
        run.criteria.incomplete ||
        !run.tests.every((t) => t.status === 'passed') ||
        run.fingerprint !== current.fingerprint ||
        !isDeepStrictEqual(plan, run.plan)
      )
        throw Error('Нужна актуальная успешная проверка задачи с полными данными.');
      const decision = this.nativeRecord(input.taskId, run.id)!;
      const now = Date.now();
      if (input.afterId !== undefined) {
        if (!run.criteria.changed || input.afterId !== run.criteria.afterId)
          throw Error('Условия проверки не совпадают');
        current.scan.verify();
        this.db.prepare('UPDATE native_runs SET approved=COALESCE(approved,?) WHERE id=?').run(now, run.id);
        return { criteriaApproved: decision.criteriaApproved ?? now };
      }
      if (run.criteria.changed && !decision.criteriaApproved)
        throw Error('Сначала подтвердите изменение критериев');
      current.scan.verify();
      this.db.prepare('UPDATE native_runs SET accepted=COALESCE(accepted,?) WHERE id=?').run(now, run.id);
      return { accepted: decision.accepted ?? now };
    });
  }
  snapshotKey(): Uint8Array {
    return this.db.prepare('SELECT secret FROM snapshot_key WHERE id=1').get()!.secret as Uint8Array;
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
  private draft(id: string): Draft {
    const row = this.db
      .prepare('SELECT draft,revision,source FROM tasks WHERE root=? AND id=?')
      .get(this.root, id);
    if (!row) throw Error('Задача не найдена в этом проекте');
    const proposals = this.db
      .prepare('SELECT id,plan,base,created FROM proposals WHERE task=? AND decision IS NULL ORDER BY rowid')
      .all(id)
      .map((p) => ({
        source: 'agent' as const,
        id: String(p.id),
        plan: JSON.parse(String(p.plan)),
        baseRevision: p.base as number | null,
        created: Number(p.created),
      }));
    return {
      draft: JSON.parse(String(row.draft)),
      revision: Number(row.revision),
      draftSource: row.source as Source,
      proposals,
    };
  }
  get(id: string): Task & Draft {
    const draft = this.draft(id);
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
    return { id, ...draft, versions, runs };
  }
  private insert(plan: Plan, source: Source) {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO tasks (id,root,draft,updated,source) VALUES (?,?,?,?,?)')
      .run(id, this.root, JSON.stringify(plan), Date.now(), source);
    return id;
  }
  private replace(id: string, plan: Plan, source: Source) {
    this.db
      .prepare('UPDATE tasks SET draft=?,updated=?,source=?,revision=revision+1 WHERE root=? AND id=?')
      .run(JSON.stringify(plan), Date.now(), source, this.root, id);
  }
  private checkBase(id: string, { baseDraft, baseRevision }: Base) {
    const current = this.draft(id);
    if (
      current.proposals.length ||
      (baseRevision === undefined && (baseDraft === undefined || current.revision !== 1)) ||
      (baseDraft !== undefined && !isDeepStrictEqual(baseDraft, current.draft)) ||
      (baseRevision !== undefined && baseRevision !== current.revision)
    )
      throw new DraftConflict();
    return current;
  }
  save(plan: Plan, id?: string, base: Base = {}) {
    return this.transaction(() => {
      if (!id) return this.insert(plan, 'manual');
      this.checkBase(id, base);
      this.replace(id, plan, 'manual');
      return id;
    });
  }
  import(plan: Plan, { taskId, baseRevision }: { taskId?: string; baseRevision?: number } = {}) {
    return this.transaction(() => {
      if (taskId !== undefined) {
        if (baseRevision === undefined) throw new DraftConflict();
        return this.receive(taskId, plan, baseRevision);
      }

      // Legacy files have no address. A title alone never authorizes an overwrite.
      const cursor = this.db.prepare('SELECT imported FROM projects WHERE root=?').get(this.root)!;
      const previous: Plan | null = cursor.imported ? JSON.parse(String(cursor.imported)) : null;
      if (isDeepStrictEqual(previous, plan)) return;
      const matches = this.list().filter((t) => t.title === plan.task);
      let id: string;
      if (matches.length === 1) {
        id = matches[0].id;
        this.receive(id, plan, null);
      } else {
        id = this.insert(plan, 'agent');
      }
      this.db.prepare('UPDATE projects SET imported=? WHERE root=?').run(JSON.stringify(plan), this.root);
      return id;
    });
  }
  private receive(id: string, plan: Plan, base: number | null) {
    const current = this.draft(id);
    if (base !== null) {
      // A file can be delivered again even after another client has edited this task.
      const saved = this.db
        .prepare('INSERT OR IGNORE INTO deliveries VALUES (?,?,?)')
        .run(id, base, deliveryId(plan));
      if (!saved.changes) return;
    }
    if (isDeepStrictEqual(plan, current.draft)) return;
    if (current.draftSource === 'agent' && current.revision === base && !current.proposals.length) {
      this.replace(id, plan, 'agent');
      return id;
    }
    const json = JSON.stringify(plan);
    if (current.proposals.some((p) => isDeepStrictEqual(p.plan, plan))) return;
    this.db
      .prepare('INSERT INTO proposals (id,task,base,plan,created) VALUES (?,?,?,?,?)')
      .run(randomUUID(), id, base, json, Date.now());
    return id;
  }
  resolve(id: string, proposalId: string, decision: 'keep' | 'apply', baseRevision: number) {
    return this.transaction(() => {
      const current = this.draft(id);
      const proposal = current.proposals.find((p) => p.id === proposalId);
      if (!proposal || current.revision !== baseRevision) throw new DraftConflict();
      this.db.prepare('UPDATE proposals SET decision=? WHERE id=?').run(decision, proposalId);
      if (decision === 'apply') this.replace(id, proposal.plan, 'agent');
      else this.replace(id, current.draft, current.draftSource);
      return current.revision + 1;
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
  approve(id: string, plan: Plan, snapshot: ProjectSnapshot, baseRevision?: number) {
    return this.transaction(() => {
      const { revision, draftSource } = this.checkBase(id, { baseDraft: plan, baseRevision });
      const number = this.get(id).versions.length + 1;
      this.snapshot(snapshot);
      const data: Version = {
        revision,
        draftSource,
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
  begin(id: string, run: Run) {
    this.transaction(() => {
      if (this.get(id).versions[0]?.number !== run.version || run.failure !== 'running' || !run.invalidated)
        throw Error('Проверьте утверждённую версию плана');
      this.db.prepare('INSERT INTO runs VALUES (?,?,?,?)').run(run.id, id, run.version, JSON.stringify(run));
    });
  }
  finish(id: string, run: Run, snapshot?: ProjectSnapshot) {
    return this.transaction(() => {
      if (
        run.failure === 'running' ||
        (snapshot ? snapshot.fingerprint !== run.fingerprint : !run.failure || !run.invalidated)
      )
        throw Error('Неполные данные попытки');
      if (snapshot) this.snapshot(snapshot);
      const updated = this.db
        .prepare(
          `UPDATE runs SET data=? WHERE task=? AND id=? AND version=?
        AND json_extract(data,'$.failure')='running'
        AND task IN (SELECT id FROM tasks WHERE root=?)`,
        )
        .run(JSON.stringify(run), id, run.id, run.version, this.root);
      if (!updated.changes) throw Error('Попытка уже завершена или не найдена');
      return this.get(id).runs[0].id === run.id;
    });
  }
  accept(
    id: string,
    runId: string,
    { fingerprint, scan }: { fingerprint: string; scan: { verify(): void } },
  ) {
    this.transaction(() => {
      const {
        runs: [run],
        versions: [version],
      } = this.get(id);
      if (
        !run ||
        run.id !== runId ||
        run.version !== version.number ||
        run.failure ||
        !run.fingerprint ||
        run.invalidated ||
        run.fingerprint !== fingerprint ||
        run.report.status !== 'matched'
      ) {
        throw Error('Нужна новая успешная проверка текущей версии');
      }
      if (run.criteria?.changed || run.criteria?.incomplete)
        throw Error('Изменились условия проверки. Проверьте тест и утвердите новую версию плана.');
      // Hold the write lock, but check before SQLite creates its own journal.
      scan.verify();
      this.db.prepare('INSERT OR IGNORE INTO decisions VALUES (?,?)').run(run.id, Date.now());
    });
  }
}
