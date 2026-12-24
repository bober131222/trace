import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Observation } from '../src/observation.js';

// Only for this repository's trusted integration fixtures. Don't consume
// partial recordings if a test or its afterEach hook fails.
export async function runFixture(testDir: string): Promise<Observation[]> {
  const dir = await mkdtemp(join(tmpdir(), 'trace-run-'));
  try {
    await promisify(execFile)(process.execPath, [
      resolve('node_modules/vitest/vitest.mjs'), 'run', testDir,
    ], { env: { ...process.env, TRACE_RUN_DIR: dir }, timeout: 30_000 });
    const files = await readdir(dir);
    return await Promise.all(files.map(async file =>
      JSON.parse(await readFile(join(dir, file), 'utf8')) as Observation,
    ));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
