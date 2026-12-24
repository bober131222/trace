import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'vitest';
import type { Observation } from './observation.js';

// The parent owns a fresh directory per run. Separate files avoid interleaved
// writes from Vitest workers. Never use a scenario ID as a file name.
export function record(context: TestContext, observation: Observation) {
  const dir = process.env.TRACE_RUN_DIR;
  if (!dir) return; // Normal Vitest run outside TRACE.
  const payload = JSON.stringify(observation);
  context.onTestFinished(async ({ task }) => {
    if (task.result?.state !== 'pass') return;
    await writeFile(join(dir, randomUUID() + '.json'), payload, {
      flag: 'wx', mode: 0o600,
    });
  });
}
