import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFile,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { z } from 'zod';

const task = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,119}$/);
const identifier = z.string().min(1).max(256);
const eventSchema = z.strictObject({
  projectId: identifier,
  taskId: task,
  revision: z.number().int().nonnegative(),
  runId: identifier.optional(),
  eventId: identifier,
});
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const maxBytes = 16 * 1024 * 1024;
const write = promisify(writeFile);
const stale = () => Error('Задача, ревизия или запуск не совпадают.');
const unavailable = () => Error('Текущий отчёт недоступен.');
const noOwner = () => Error('Нет действующего владельца очереди.');

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export type ChannelState = {
  active: boolean;
  state: string;
  scans: number;
  error?: string;
  stop: boolean;
  ready: boolean;
  revision: number;
  runId?: string;
  publication?: string;
  feedback?: string;
  title?: string;
};

export class Channel {
  constructor(
    private db: DatabaseSync,
    private projectId: string,
    private root: string,
  ) {
    identifier.parse(projectId);
    this.root = realpathSync(root);
    db.exec(`
      CREATE TABLE IF NOT EXISTS channel_tasks (
        project TEXT NOT NULL, task TEXT NOT NULL, title TEXT,
        revision INTEGER NOT NULL DEFAULT 0, run TEXT, publication TEXT, digest TEXT, feedback TEXT,
        token TEXT, pid INTEGER, state TEXT NOT NULL DEFAULT 'idle', scans INTEGER NOT NULL DEFAULT 0,
        error TEXT, stop INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(project,task)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS channel_owner ON channel_tasks(project) WHERE token IS NOT NULL;
      CREATE TABLE IF NOT EXISTS channel_events (
        project TEXT NOT NULL, task TEXT NOT NULL, event TEXT NOT NULL, revision INTEGER NOT NULL, run TEXT,
        PRIMARY KEY(project,task,event)
      );
    `);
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

  register(taskId: string, title: string) {
    const text = z.string().trim().min(1).max(4096).parse(title);
    this.db
      .prepare(
        `INSERT INTO channel_tasks(project,task,title) VALUES(?,?,?)
      ON CONFLICT(project,task) DO UPDATE SET title=excluded.title`,
      )
      .run(this.projectId, task.parse(taskId), text);
  }

  state(taskId: string): ChannelState {
    const row = this.db
      .prepare('SELECT * FROM channel_tasks WHERE project=? AND task=?')
      .get(this.projectId, task.parse(taskId));
    const active = !!row?.pid && alive(Number(row.pid));
    return {
      active,
      state: active || row?.error ? String(row?.state) : 'idle',
      scans: Number(row?.scans ?? 0),
      stop: active && !!row?.stop,
      ready: !!row?.ready,
      revision: Number(row?.revision ?? 0),
      runId: row?.run == null ? undefined : String(row.run),
      error: row?.error == null ? undefined : String(row.error),
      feedback: row?.feedback == null ? undefined : String(row.feedback),
      publication: row?.publication == null ? undefined : String(row.publication),
      title: row?.title == null ? undefined : String(row.title),
    };
  }

  acquire(taskId: string): string {
    return this.transaction(() => {
      const owner = this.db
        .prepare('SELECT pid FROM channel_tasks WHERE project=? AND token IS NOT NULL')
        .get(this.projectId);
      if (owner && alive(Number(owner.pid))) throw Error('Очередь проекта уже запущена.');
      if (owner)
        this.db
          .prepare('UPDATE channel_tasks SET token=NULL,pid=NULL WHERE project=? AND token IS NOT NULL')
          .run(this.projectId);
      const token = randomUUID();
      const result = this.db
        .prepare(
          `UPDATE channel_tasks SET token=?,pid=?,stop=0,state='starting',scans=0,error=NULL
        WHERE project=? AND task=?`,
        )
        .run(token, process.pid, this.projectId, task.parse(taskId));
      if (!result.changes) throw stale();
      return token;
    });
  }

  release(token: string) {
    this.db
      .prepare('UPDATE channel_tasks SET token=NULL,pid=NULL,stop=0 WHERE project=? AND token=? AND pid=?')
      .run(this.projectId, token, process.pid);
  }

  setStatus(token: string, status: { state: string; scans: number; error?: string }) {
    const result = this.db
      .prepare(
        `UPDATE channel_tasks SET state=?,scans=?,error=?
      WHERE project=? AND token=? AND pid=?`,
      )
      .run(status.state, status.scans, status.error ?? null, this.projectId, token, process.pid);
    if (!result.changes) throw noOwner();
  }

  stop(taskId: string) {
    const result = this.db
      .prepare('UPDATE channel_tasks SET stop=1 WHERE project=? AND task=? AND token IS NOT NULL')
      .run(this.projectId, task.parse(taskId));
    if (!result.changes) throw noOwner();
  }

  ready(event: z.input<typeof eventSchema>): boolean {
    const { projectId, taskId, revision, runId, eventId } = eventSchema.parse(event);
    if (projectId !== this.projectId) throw stale();
    return this.transaction(() => {
      const old = this.db
        .prepare('SELECT run,revision FROM channel_events WHERE project=? AND task=? AND event=?')
        .get(projectId, taskId, eventId);
      if (old) {
        if (old.revision !== revision || old.run !== (runId ?? null)) throw stale();
        return false;
      }
      const result = this.db
        .prepare('UPDATE channel_tasks SET ready=1 WHERE project=? AND task=? AND revision=? AND run IS ?')
        .run(projectId, taskId, revision, runId ?? null);
      if (!result.changes) throw stale();
      this.db
        .prepare('INSERT INTO channel_events(project,task,event,revision,run) VALUES(?,?,?,?,?)')
        .run(projectId, taskId, eventId, revision, runId ?? null);
      return true;
    });
  }

  consumeReady(token: string): boolean {
    const result = this.db
      .prepare(
        'UPDATE channel_tasks SET ready=0 WHERE project=? AND token=? AND pid=? AND ready=1 AND stop=0',
      )
      .run(this.projectId, token, process.pid);
    return !!result.changes;
  }

  feedback(taskId: string, runId: string, revision: number, text: string) {
    const result = this.db
      .prepare('UPDATE channel_tasks SET feedback=? WHERE project=? AND task=? AND revision=? AND run=?')
      .run(
        z.string().trim().min(1).max(16384).parse(text),
        this.projectId,
        task.parse(taskId),
        z.number().int().positive().parse(revision),
        identifier.parse(runId),
      );
    if (!result.changes) throw stale();
  }

  // This single statement can join the transaction that allocates the run.
  begin(taskId: string, runId: string, revision: number) {
    const result = this.db
      .prepare(
        `INSERT INTO channel_tasks(project,task,run,revision,publication) VALUES(?,?,?,?,'pending')
      ON CONFLICT(project,task) DO UPDATE SET run=excluded.run, revision=excluded.revision,
        publication='pending',digest=NULL,feedback=NULL,ready=0 WHERE channel_tasks.revision<excluded.revision`,
      )
      .run(
        this.projectId,
        task.parse(taskId),
        identifier.parse(runId),
        z.number().int().positive().parse(revision),
      );
    if (!result.changes) throw stale();
  }

  private directory(create: boolean) {
    let dir = this.root;
    if (realpathSync(dir) !== dir) throw unavailable();
    for (const part of ['.trace', 'v2']) {
      dir = join(dir, part);
      if (create) {
        try {
          mkdirSync(dir, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      if (!lstatSync(dir).isDirectory()) throw unavailable();
    }
    if (create) {
      const ignore = join(dir, '.gitignore');
      try {
        writeFileSync(ignore, '*\n', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !lstatSync(ignore).isFile()) throw error;
      }
    }
    return dir;
  }

  private path(taskId: string) {
    const name = hash(JSON.stringify([this.projectId, task.parse(taskId)])) + '.json';
    const path = join(this.directory(false), name);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) throw unavailable();
    return path;
  }

  private failed(taskId: string, runId: string, revision: number, digest: string | null) {
    this.db
      .prepare(
        `UPDATE channel_tasks SET publication='failed',digest=NULL
      WHERE project=? AND task=? AND run=? AND revision=? AND digest IS ?`,
      )
      .run(this.projectId, taskId, runId, revision, digest);
  }

  failPublication(taskId: string, runId: string, revision: number) {
    this.failed(taskId, runId, revision, null);
  }
  async publish(taskId: string, runId: string, revision: number, report: unknown): Promise<void> {
    const current = this.state(taskId);
    if (current.runId !== runId || current.revision !== revision || current.publication === 'published')
      throw stale();
    let cleanup: (() => void) | undefined;
    try {
      if (report === undefined) throw unavailable();
      const body =
        JSON.stringify({ version: 2, projectId: this.projectId, taskId, runId, revision, report }) + '\n';
      if (Buffer.byteLength(body) > maxBytes) throw unavailable();
      const digest = hash(body);
      const file = join(this.directory(true), '.' + randomUUID() + '.tmp');
      // Pin the file before yielding and never rename or unlink a replacement.
      const fd = openSync(file, 'wx', 0o600);
      const original = fstatSync(fd, { bigint: true });
      const verify = () => {
        this.directory(false);
        const now = lstatSync(file, { bigint: true });
        if (now.ino !== original.ino || now.dev !== original.dev || now.nlink !== 1n) throw unavailable();
      };
      cleanup = () => {
        verify();
        unlinkSync(file);
      };
      try {
        await write(fd, body);
      } finally {
        closeSync(fd);
      }
      // Do not yield or release SQLite's writer lock between the final
      // address check and rename. An older publisher must never win the race.
      this.transaction(() => {
        const result = this.db
          .prepare(
            `UPDATE channel_tasks SET publication='published',digest=?
          WHERE project=? AND task=? AND run=? AND revision=? AND digest IS NULL`,
          )
          .run(digest, this.projectId, taskId, runId, revision);
        if (!result.changes) throw stale();
        verify();
        renameSync(file, this.path(taskId));
      });
      cleanup = undefined;
    } catch {
      this.failed(taskId, runId, revision, null);
      throw unavailable();
    } finally {
      try {
        cleanup?.();
      } catch {
        // The staging path no longer identifies our private file.
      }
    }
  }

  async read(taskId: string): Promise<unknown> {
    const cursor = () =>
      this.db
        .prepare(
          `SELECT run,revision,digest FROM channel_tasks
      WHERE project=? AND task=? AND publication='published'`,
        )
        .get(this.projectId, task.parse(taskId));
    const current = cursor();
    if (!current) throw unavailable();
    try {
      const file = await open(
        this.path(taskId),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw unavailable();
        const body = await file.readFile();
        if (hash(body) !== current.digest) throw unavailable();
        const data = JSON.parse(body.toString('utf8'));
        if (
          data.version !== 2 ||
          data.projectId !== this.projectId ||
          data.taskId !== taskId ||
          data.runId !== current.run ||
          data.revision !== current.revision ||
          !Object.hasOwn(data, 'report')
        )
          throw unavailable();
        return data;
      } finally {
        await file.close();
        if (cursor()?.digest !== current.digest) throw unavailable();
      }
    } catch {
      this.failed(taskId, String(current.run), Number(current.revision), String(current.digest));
      throw unavailable();
    }
  }
}
