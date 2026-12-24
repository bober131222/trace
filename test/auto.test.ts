import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, test, vi } from 'vitest';
import { startAuto, type AutoStatus } from '../src/auto.js';
import { snapshotProject } from '../src/project.js';

import { runNativeTests } from '../src/runner.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, watch: vi.fn(fs.watch) };
});

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'TRACE auto ')));
  const root = join(home, 'project');
  await mkdir(root);
  await promisify(execFile)('git', ['init', '-q', '--template='], {
    cwd: root,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  });
  const write = (file: string, value: string) => writeFile(join(root, file), value);
  await mkdir(join(root, 'src'));
  await write('src/code.ts', 'export const value = 0');
  await write('package.json', '{"name":"example"}');
  const controller = new AbortController();
  const states: AutoStatus[] = [];
  const calls: string[] = [];
  const key = randomBytes(32);
  let auto: Awaited<ReturnType<typeof startAuto>> | undefined;
  const start = async (during?: (signal: AbortSignal) => Promise<void>, trustPaths?: string[]) =>
    (auto = await startAuto({
      root,
      key,
      signal: controller.signal,
      delayMs: 100,
      trustPaths,
      notify: (state) => states.push(state),
      run: async (fingerprint, signal) => {
        calls.push(fingerprint);
        await during?.(signal);
      },
    }));
  const latest = () => states.at(-1)!;
  const until = async (state: AutoStatus['state']) =>
    expect.poll(() => latest().state, { timeout: 5000 }).toBe(state);
  return {
    root,
    write,
    calls,
    start,
    controller,
    latest,
    until,
    key,
    async cleanup() {
      await auto?.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
}

test('with no browser, saves and ready coalesce; idle and ignored artifacts require no more scans', async () => {
  const f = await fixture();
  try {
    for (const folder of ['.trace', 'node_modules', 'coverage', 'dist']) await mkdir(join(f.root, folder));
    const auto = await f.start();
    expect(f.latest()).toMatchObject({ state: 'idle', scans: 1 });
    await f.write('.trace/report.json', '{}');
    await f.write('node_modules/cache.ts', '');
    await f.write('dist/bundle.js', 'generated');
    await f.write('coverage/report.json', '{}');
    await f.write('trace.log', 'log');
    await delay(350);
    expect(f.latest()).toMatchObject({ state: 'idle', scans: 1 });
    expect(f.calls).toEqual([]);
    auto.ready();
    // Keep this burst within one event-loop turn. Awaiting each write can let
    // the 100 ms debounce expire mid-burst on a busy CI runner.
    for (let i = 1; i <= 20; i++) writeFileSync(join(f.root, 'src/code.ts'), 'export const value = ' + i);
    auto.ready();
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(1);
    await f.until('idle');
    expect(f.calls).toEqual([(await snapshotProject(f.root, null, f.key)).fingerprint]);
    auto.ready();
    await f.until('idle');
    expect(f.calls).toHaveLength(1);
    await auto.stop();
    await f.write('src/code.ts', 'export const value = 21');
    auto.ready();
    await delay(300);
    expect(f.latest().state).toBe('stopped');
    expect(f.calls).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
}, 15000);

test('creating and recreating an initially absent referenced asset triggers watch without a code edit', async () => {
  const f = await fixture();
  try {
    await f.write('src/code.ts', "import {existsSync} from 'node:fs'; export const active = existsSync('fixture.txt')");
    const auto = await f.start();
    auto.ready();
    await f.until('idle');
    expect(f.calls).toHaveLength(1);
    await f.write('fixture.txt', 'first');
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(2);
    await f.until('idle');
    expect(f.calls[1]).not.toBe(f.calls[0]);
    expect(f.calls[1]).toBe((await snapshotProject(f.root, null, f.key)).fingerprint);
    await rm(join(f.root, 'fixture.txt'));
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(3);
    await f.until('idle');
    expect(f.calls[2]).toBe(f.calls[0]);
    await f.write('fixture.txt', 'second');
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(4);
    await f.until('idle');
    expect(f.calls[3]).not.toBe(f.calls[1]);
  } finally {
    await f.cleanup();
  }
}, 20000);

test('edit while running cancels the old attempt and queues the last stable version serially', async () => {
  const f = await fixture();
  try {
    let active = 0,
      peak = 0,
      cancelled = false;
    const auto = await f.start(async (signal) => {
      active++;
      peak = Math.max(peak, active);
      if (f.calls.length === 1) {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        cancelled = signal.aborted;
        await delay(200);
      }
      active--;
    });
    auto.ready();
    await f.until('running');
    await f.write('src/code.ts', 'export const value = 1');
    await f.write('src/code.ts', 'export const value = 2');
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(2);
    await f.until('idle');
    expect(peak).toBe(1);
    expect(cancelled).toBe(true);
    expect(f.calls[1]).toBe((await snapshotProject(f.root, null, f.key)).fingerprint);
    expect(f.calls[0]).not.toBe(f.calls[1]);
  } finally {
    await f.cleanup();
  }
}, 15000);

test('new directories and atomic editor replacements are watched after the first event', async () => {
  const f = await fixture();
  try {
    await f.start();
    await mkdir(join(f.root, 'src', 'nested'));
    await f.write('src/nested/util.ts', 'export const a = 1');
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(1);
    await f.write('src/nested/tmp', 'export const a = 2');
    await rename(join(f.root, 'src/nested/tmp'), join(f.root, 'src/nested/util.ts'));
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(2);
    expect(f.calls[0]).not.toBe(f.calls[1]);
  } finally {
    await f.cleanup();
  }
}, 15000);

test.each(['vitest.config.ts', 'package.json', 'pnpm-lock.yaml', '.env'])(
  'changing %s requires fresh trust',
  async (file) => {
    const f = await fixture();
    try {
      const auto = await f.start();
      await f.write(file, '{}');
      await f.until('trust_required');
      auto.ready();
      await auto.stop();
      expect(f.latest().state).toBe('trust_required');
      expect(f.calls).toEqual([]);
    } finally {
      await f.cleanup();
    }
  },
  10000,
);

test('a replaced root does not inherit local execution permission', async () => {
  const f = await fixture();
  try {
    await f.start();
    await rename(f.root, f.root + '-old');
    await mkdir(f.root);
    await f.until('trust_required');
    expect(f.calls).toEqual([]);
  } finally {
    await f.cleanup();
  }
}, 10000);

test('incomplete observation fails closed and never executes the project', async () => {
  const f = await fixture();
  try {
    await symlink('src/code.ts', join(f.root, 'linked.ts'));
    const auto = await f.start();
    expect(f.latest().state).toBe('watch_failed');
    expect(f.latest().error).toBeTruthy();
    auto.ready();
    await auto.stop();
    expect(f.calls).toEqual([]);
  } finally {
    await f.cleanup();
  }
});

test('one initial scan for 1000 files, zero idle scans, one scan for the next burst', async () => {
  const f = await fixture();
  try {
    for (let batch = 0; batch < 10; batch++)
      await Promise.all(
        Array.from({ length: batch === 0 ? 98 : 100 }, (_, i) =>
          f.write('src/a' + batch + '_' + i + '.ts', 'export const value = 0'),
        ),
      );
    const start = performance.now();
    const auto = await f.start();
    const setup = performance.now() - start;
    const initial = f.latest().scans;
    await delay(1000);
    const idle = f.latest().scans - initial;
    expect(initial).toBe(1);
    expect(idle).toBe(0);
    const changed = performance.now();
    // Keep the burst in one event-loop turn. Awaiting 20 individual writes
    // can span multiple debounce windows on a contended CI machine.
    for (let i = 1; i <= 20; i++) writeFileSync(join(f.root, 'src/code.ts'), 'export const value = ' + i);
    auto.ready();
    await expect.poll(() => f.calls.length, { timeout: 8000 }).toBe(1);
    await f.until('idle');
    const elapsed = performance.now() - changed;
    expect(f.latest().scans).toBe(2);
    expect(f.calls).toEqual([(await snapshotProject(f.root, null, f.key)).fingerprint]);
    console.info('TRACE auto 1000 files', {
      setupMs: Math.round(setup),
      idleScans: idle,
      burstMs: Math.round(elapsed),
      scans: f.latest().scans,
    });
  } finally {
    await f.cleanup();
  }
}, 30000);

test('stop aborts pending work and waits for cleanup, including an external cancellation', async () => {
  const f = await fixture();
  try {
    let cleaned = false;
    const auto = await f.start(async (signal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      await delay(50);
      cleaned = true;
    });
    auto.ready();
    await f.until('running');
    f.controller.abort();
    await auto.stop();
    expect(cleaned).toBe(true);
    expect(f.latest().state).toBe('stopped');
    await auto.stop();
  } finally {
    await f.cleanup();
  }
}, 10000);

test('reverting to an earlier success while another attempt is running still needs a fresh result', async () => {
  const f = await fixture();
  try {
    const auto = await f.start(async (signal) => {
      if (f.calls.length === 2)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
    });
    auto.ready();
    await f.until('idle');
    expect(f.calls).toHaveLength(1);
    await f.write('src/code.ts', 'export const value = 1');
    await f.until('running');
    await f.write('src/code.ts', 'export const value = 0');
    await f.until('idle');
    expect(f.calls).toHaveLength(3);
    expect(f.calls[2]).toBe(f.calls[0]);
  } finally {
    await f.cleanup();
  }
}, 15000);

test('a configured Vitest setup file discovered during the first run becomes a trust boundary', async () => {
  const f = await fixture();
  try {
    await symlink(resolve('node_modules'), join(f.root, 'node_modules'), 'junction');
    await f.write('vitest.config.ts', "export default { test: { setupFiles: ['./support.ts'] } }");
    await f.write('support.ts', "process.env.SETUP_ACTIVE='yes'");
    await f.write(
      'payment.test.ts',
      "import { expect, test } from 'vitest'; test('uses setup',()=>expect(process.env.SETUP_ACTIVE).toBe('yes'));",
    );
    const trustPaths: string[] = [];
    const auto = await f.start(async (signal) => {
      const suite = await runNativeTests(
        { root: f.root, vitest: resolve('node_modules/vitest/vitest.mjs') },
        null,
        { signal },
      );
      trustPaths.splice(0, trustPaths.length, ...(suite.setup ?? []));
      expect(suite.tests).toMatchObject([{ status: 'passed' }]);
    }, trustPaths);
    auto.ready();
    await f.until('idle');
    expect(trustPaths).toEqual(['support.ts']);
    await f.write('support.ts', "process.env.SETUP_ACTIVE='edited'");
    await f.until('trust_required');
    await auto.stop();
    expect(f.latest().state).toBe('trust_required');
    expect(f.calls).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
}, 20000);

test('a watcher error cancels an active run, discards pending ready and survives stop', async () => {
  const f = await fixture();
  try {
    vi.mocked(watch).mockClear();
    let cleaned = false;
    const auto = await f.start(async (signal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      await delay(50);
      cleaned = true;
    });
    auto.ready();
    await f.until('running');
    auto.ready();
    const observer = vi.mocked(watch).mock.results[0].value;
    observer.emit('error', Object.assign(new Error('watch unavailable'), { code: 'EMFILE' }));
    expect(f.latest().state).toBe('watch_failed');
    await auto.stop();
    expect(cleaned).toBe(true);
    expect(f.calls).toHaveLength(1);
    expect(f.latest().state).toBe('watch_failed');
  } finally {
    await f.cleanup();
  }
}, 10000);
