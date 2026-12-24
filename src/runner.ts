import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import type { Observation } from './observation.js';
import { parseObservation, parsePlan, type Plan } from './plan.js';
import { resolveTestFile } from './test-file.js';

type Project = { root: string; vitest: string };
type Options = { signal?: AbortSignal; timeoutMs?: number };

// Vitest's CLI filters by substring even for absolute paths. Use the project's
// Node API in a plain Node child so only one exact specification can run.
// No project path, scenario or command is interpolated into this script.
const worker = `
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
const [, , api, target] = process.argv;
process.env.VITEST = 'true';
process.env.NODE_ENV ??= 'test';
const { createVitest } = await import(api);
// Never discover configuration from an unrelated parent directory.
const config = ['vitest.config', 'vite.config']
  .flatMap(base => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map(ext => resolve(base + '.' + ext)))
  .find(path => existsSync(path));
const vitest = await createVitest('test', {
  watch: false, run: true, cache: false, pool: 'threads', config: config ?? false,
});
try {
  if (vitest.standalone) await vitest.standalone();
  else await vitest.init();
  const candidates = await vitest.globTestSpecifications([target]);
  const exact = candidates.filter(spec => resolve(spec.moduleId) === target);
  if (exact.length !== 1) throw Error('Expected exactly one Vitest specification for ' + target);
  const { testModules, unhandledErrors } = await vitest.runTestSpecifications(exact);
  if (unhandledErrors.length || testModules.length !== 1 || testModules[0].state() === 'failed') {
    process.exitCode = 1;
  }
} finally {
  await vitest.close();
}
`;

function execute(root: string, args: string[], env: NodeJS.ProcessEnv, { signal, timeoutMs = 30_000 }: Options) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) throw new Error('Vitest cancelled');
    const group = process.platform !== 'win32';
    const child = spawn(process.execPath, args, {
      cwd: root, env, detached: group, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-8192); });
    }

    let failure: Error | undefined;
    function stop(message: string) {
      if (failure) return;
      failure = new Error(message);
      // Terminate workers too. Wait for close before removing their event directory.
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
    const cancel = () => stop('Vitest cancelled');
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop(`Vitest timed out after ${timeoutMs} ms`), timeoutMs);
    child.once('error', error => { failure ??= error; });
    child.once('close', (code, reason) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Vitest failed (${reason ?? code}): ${stripVTControlCharacters(output).trim()}`));
      else resolve();
    });
  });
}

export async function runTests(project: Project, rawPlan: Plan, options: Options = {}): Promise<Observation[]> {
  const plan = parsePlan(rawPlan);
  if (plan.testFile.startsWith('-')) throw new Error('testFile cannot be a flag');
  if (!isAbsolute(project.vitest) || basename(project.vitest) !== 'vitest.mjs') {
    throw new Error('Expected absolute path to local vitest.mjs');
  }
  if (options.signal?.aborted) throw new Error('Vitest cancelled');
  const target = await resolveTestFile(project.root, plan);
  const api = createRequire(project.vitest).resolve('vitest/node');
  const dir = await mkdtemp(join(tmpdir(), 'trace-run-'));
  try {
    const events = join(dir, 'events');
    const script = join(dir, 'worker.mjs');
    await mkdir(events);
    await writeFile(script, worker, { flag: 'wx', mode: 0o600 });
    await execute(project.root, [script, pathToFileURL(api).href, target], {
      ...process.env,
      TRACE_RUN_DIR: events,
      TRACE_SCENARIOS_JSON: JSON.stringify(plan.scenarios.map(({ id, input }) => ({ id, input }))),
    }, options);

    const rows: Observation[] = [];
    for (const file of await readdir(events, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.json')) throw new Error('Unexpected Vitest event file');
      try {
        rows.push(parseObservation(JSON.parse(await readFile(join(events, file.name), 'utf8'))));
      } catch (cause) {
        throw new Error(`Invalid observation in ${file.name}`, { cause });
      }
    }
    return rows;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
