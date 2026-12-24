import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { watch } from 'node:fs';
import { WatchError, watchSources } from '../src/watch.js';

test('remembers a temporary source edit even when both endpoint snapshots agree', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'trace-watch-')));
  const root = join(temp, 'проект');
  const source = join(root, 'src/оплата.ts');
  const dependencies = join(temp, 'dependencies');
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, '.trace'));
    await mkdir(join(root, '.git'));
    await mkdir(dependencies);
    await symlink(dependencies, join(root, 'node_modules'), 'junction');
    await writeFile(source, 'export const rate = 0.05');
    const before = await readFile(source);
    const watcher = watchSources(root, ['src/оплата.ts']);
    try {
      for (const path of ['.trace/report.json', '.git/index.ts', 'node_modules/cache.js', 'test.log']) {
        await writeFile(join(root, path), 'ignored');
      }
      await delay(150);
      expect(watcher.changed()).toBe(false);
      await writeFile(source, 'export const rate = 0');
      await writeFile(source, before);
      expect(await readFile(source)).toEqual(before);
      await vi.waitFor(() => expect(watcher.changed()).toBe(true), { timeout: 3000 });
    } finally {
      watcher.close();
    }
    expect(watcher.changed()).toBe(true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('watch errors are distinct from edits and partial subscriptions are released', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'trace-subscribe-'));
  const emfile = Object.assign(new Error('private detail'), { code: 'EMFILE' });
  const first = Object.assign(new EventEmitter(), { close: vi.fn() });
  const subscribe = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockImplementationOnce(() => {
      throw emfile;
    });
  try {
    await mkdir(join(temp, 'src'));
    expect(() => watchSources(temp, [], ['.', 'src'], subscribe as unknown as typeof watch)).toThrow(
      /EMFILE/,
    );
    expect(first.close).toHaveBeenCalledTimes(1);
    const second = Object.assign(new EventEmitter(), { close: vi.fn() });
    const live = watchSources(temp, [], ['.'], (() => second) as unknown as typeof watch);
    second.emit('error', emfile);
    expect(live.changed).toThrow(WatchError);
    expect(live.changed).toThrow(/EMFILE/);
    live.close();
    expect(second.close).toHaveBeenCalledTimes(1);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
