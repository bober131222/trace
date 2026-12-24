import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test } from 'vitest';
import { Channel } from '../src/channel.js';

const projectId = 'project';
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'trace-channel-'));
  const root = join(home, 'проект');
  const database = join(home, 'trace.sqlite');
  const dir = join(root, '.trace/v2');
  await mkdir(root);
  const a = new DatabaseSync(database);
  const b = new DatabaseSync(database);
  onTestFinished(async () => {
    a.close();
    b.close();
    await rm(home, { recursive: true, force: true });
  });
  const first = new Channel(a, projectId, root);
  const second = new Channel(b, projectId, root);
  first.register('a', 'Оплата');
  second.register('b', 'Оплата');
  return { home, root, database, dir, first, second, other: new Channel(a, 'other', root) };
}

test('ready is addressed, idempotent and consumed once, even after changing the owner', async () => {
  const { first, second, other } = await fixture();
  const event = { projectId, taskId: 'a', revision: 0, eventId: 'event' };
  const token = first.acquire('a');
  expect(second.state('a')).toMatchObject({ title: 'Оплата', active: true, revision: 0 });
  expect(second.state('b')).toMatchObject({ title: 'Оплата', active: false, revision: 0 });
  expect(() => second.acquire('b')).toThrow();
  for (const extra of [{ projectId: 'other' }, { taskId: 'missing' }, { revision: 1 }, { runId: 'bad' },
    { accept: true }, { trust: true }, { shell: 'npm test' }]) {
    expect(() => second.ready({ ...event, ...extra })).toThrow();
  }
  expect(() => other.ready(event)).toThrow();
  expect(first.consumeReady(token)).toBe(false);
  expect(second.ready(event)).toBe(true);
  expect(first.ready(event)).toBe(false);
  first.release(token);
  const newToken = second.acquire('a');
  expect(first.consumeReady(token)).toBe(false);
  expect(second.consumeReady(newToken)).toBe(true);
  expect(second.consumeReady(newToken)).toBe(false);
  first.begin('a', 'one', 1);
  expect(second.ready(event)).toBe(false);
  expect(() => second.ready({ ...event, eventId: 'late' })).toThrow();
  const now = { ...event, eventId: 'next', revision: 1 };
  expect(() => second.ready(now)).toThrow();
  expect(() => second.ready({ ...now, runId: 'stranger' })).toThrow();
  expect(second.ready({ ...now, runId: 'one' })).toBe(true);
  expect(() => first.setStatus(token, { state: 'old', scans: 90 })).toThrow();
  second.setStatus(newToken, { state: 'watching', scans: 8 });
  expect(() => first.stop('b')).toThrow();
  expect(first.state('a')).toMatchObject({ state: 'watching', scans: 8, stop: false, ready: true });
  first.stop('a');
  expect(second.state('a').stop).toBe(true);
  expect(second.consumeReady(newToken)).toBe(false);
  second.release(newToken);
  expect(first.state('a').active).toBe(false);
});

test('same titles never merge reports, feedback or cursors; reordered operations cannot roll back a run', async () => {
  const { first, second, other, dir } = await fixture();
  first.begin('a', 'one', 1);
  second.begin('b', 'two', 1);
  await Promise.all([first.publish('a', 'one', 1, { value: 1 }), second.publish('b', 'two', 1, { value: 2 })]);
  expect((await readdir(dir)).filter(n => n.endsWith('.json'))).toHaveLength(2);
  expect(await second.read('a')).toEqual({
    version: 2, projectId, taskId: 'a', revision: 1, runId: 'one', report: { value: 1 },
  });
  expect(await first.read('b')).toMatchObject({ taskId: 'b', runId: 'two', report: { value: 2 } });
  await expect(other.read('a')).rejects.toThrow();
  expect(() => first.feedback('a', 'two', 1, 'wrong task')).toThrow();
  expect(() => first.feedback('a', 'one', 2, 'wrong revision')).toThrow();
  first.feedback('a', 'one', 1, 'Верни прежнее ожидание');
  expect(second.state('a').feedback).toBe('Верни прежнее ожидание');
  expect(second.state('b').feedback).toBeUndefined();

  const reading = second.read('a');
  first.begin('a', 'three', 2);
  await expect(reading).rejects.toThrow();
  expect(second.state('a')).toMatchObject({ revision: 2, publication: 'pending', feedback: undefined });
  await expect(second.read('a')).rejects.toThrow();
  expect(() => second.begin('a', 'one', 1)).toThrow();
  expect(() => second.begin('a', 'four', 2)).toThrow();
  const publishing = first.publish('a', 'three', 2, 'late');
  second.begin('a', 'four', 3);
  await expect(publishing).rejects.toThrow();
  await second.publish('a', 'four', 3, 'current');
  await expect(first.publish('a', 'one', 1, 'old')).rejects.toThrow();
  expect(await first.read('a')).toMatchObject({ revision: 3, report: 'current' });
  expect(await second.read('b')).toMatchObject({ revision: 1, runId: 'two' });
});

test('failed export, substitution or symlinks never serve stale or untrusted data', async () => {
  const { first, second, home, dir } = await fixture();
  expect(() => first.register('../../outside', 'x')).toThrow();
  first.begin('a', 'one', 1);
  await first.publish('a', 'one', 1, 'old');
  const file = join(dir, (await readdir(dir)).find(name => name.endsWith('.json'))!);
  const old = await readFile(file);
  const outside = join(home, 'outside');
  const backup = join(home, 'backup');
  await mkdir(outside);
  await rename(dir, backup);
  await symlink(outside, dir, 'junction');
  first.begin('a', 'two', 2);
  await expect(first.publish('a', 'two', 2, 'fresh')).rejects.toThrow();
  expect(await readdir(outside)).toEqual([]);
  await unlink(dir);
  await rename(backup, dir);
  expect(second.state('a').publication).toBe('failed');
  await expect(second.read('a')).rejects.toThrow();
  await second.publish('a', 'two', 2, 'fresh');
  await writeFile(file, old);
  await expect(first.read('a')).rejects.toThrow();
  expect(second.state('a').publication).toBe('failed');
  const foreign = join(outside, 'file');
  await writeFile(foreign, 'untouched');
  await unlink(file);
  await symlink(foreign, file);
  await expect(second.publish('a', 'two', 2, 'again')).rejects.toThrow();
  expect(await readFile(foreign, 'utf8')).toBe('untouched');
  expect((await readdir(dir)).filter(n => n.endsWith('.tmp'))).toEqual([]);
});

test('a replaced staging file is neither published nor deleted', async () => {
  const { first, second, home, dir } = await fixture();
  first.begin('a', 'one', 1);
  const pending = first.publish('a', 'one', 1, 'trusted');
  const temp = join(dir, readdirSync(dir).find(name => name.endsWith('.tmp'))!);
  renameSync(temp, join(home, 'moved'));
  writeFileSync(temp, 'foreign');
  await expect(pending).rejects.toThrow();
  expect(await readFile(temp, 'utf8')).toBe('foreign');
  expect(second.state('a').publication).toBe('failed');
  await expect(second.read('a')).rejects.toThrow();
});

test('a live second process excludes competing queues, and its abandoned lease is recovered after exit', async () => {
  const { first, root, database } = await fixture();
  const script = `
    import { DatabaseSync } from 'node:sqlite';
    import { Channel } from './src/channel.ts';
    const db = new DatabaseSync(process.argv[1]);
    const queue = new Channel(db, 'project', process.argv[2]);
    const token = queue.acquire('a');
    queue.setStatus(token, { state: 'waiting', scans: 2 });
    process.once('message', () => process.exit(0));
    process.send('ready');
  `;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, database, root],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exit = once(child, 'exit');
  try {
    const [message] = await Promise.race([once(child, 'message'), exit]);
    expect(message).toBe('ready');
    expect(first.state('a')).toMatchObject({ active: true, state: 'waiting', scans: 2 });
    expect(() => first.acquire('b')).toThrow();
  } finally {
    if (child.connected) child.send('quit');
    await exit;
  }
  expect(first.state('a').active).toBe(false);
  const token = first.acquire('b');
  expect(first.state('b').active).toBe(true);
  first.release(token);
}, 20_000);
