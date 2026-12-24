import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parsePlan, type Plan } from './plan.js';

// Keep the installed test adapter independent of TRACE and its dependencies.
const helper = `import { snapshot, type Json } from './observation.js';

type Scenario = { id: string; input: Json };

export function scenarios(fallback: readonly Scenario[] = []): readonly Scenario[] {
  const raw = process.env.TRACE_SCENARIOS_JSON;
  if (raw === undefined && !process.env.TRACE_RUN_DIR) return fallback;
  if (!raw) throw new Error('Missing TRACE_SCENARIOS_JSON');
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected TRACE scenarios');
  const seen = new Set<string>();
  return rows.map(row => {
    if (!row || typeof row.id !== 'string' || !row.id.trim() || seen.has(row.id)) {
      throw new Error('Expected unique TRACE scenario IDs');
    }
    seen.add(row.id);
    return { id: row.id, input: snapshot(row.input) };
  });
}
`;

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

async function directory(path: string, create: boolean) {
  if (create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stat = await inspect(path);
  if (stat && !stat.isDirectory()) throw new Error('Expected a directory without symlinks: ' + path);
  return !!stat;
}

async function regularFile(path: string) {
  const stat = await inspect(path);
  if (stat && !stat.isFile()) throw new Error('Expected a regular file without symlinks: ' + path);
  return stat;
}

async function readLocal(path: string) {
  const stat = await regularFile(path);
  if (!stat) return null;
  if (stat.size > 1024 * 1024) throw new Error('File exceeds 1 MiB: ' + path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

const ignore = '*\n';

export async function installAdapter(root: string): Promise<string[]> {
  const files: Record<string, string> = {
    '.trace/.gitignore': ignore,
    '.trace/CODEX.md': await readFile(new URL('../docs/codex.md', import.meta.url), 'utf8'),
    'trace-adapter/scenarios.ts': helper,
  };
  for (const name of ['observation', 'observe', 'record']) {
    files['trace-adapter/' + name + '.ts'] = await readFile(new URL('./' + name + '.ts', import.meta.url), 'utf8');
  }

  // Check all conflicts before writing any file. Exclusive creation also guards
  // against another installer or editor adding a file after this check.
  const dirs = [join(root, '.trace'), join(root, 'trace-adapter')];
  for (const dir of dirs) await directory(dir, false);
  const added: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const current = await readLocal(join(root, name));
    if (current === null) added.push(name);
    else if (current !== content) throw new Error('Refusing to overwrite ' + name);
  }
  for (const dir of dirs) await directory(dir, true);
  for (const name of added) {
    await writeFile(join(root, name), files[name], { flag: 'wx', mode: 0o600 });
  }
  return added;
}

const addressed = z.strictObject({
  taskId: z.string().uuid(),
  baseRevision: z.number().int().positive(),
  plan: z.unknown(),
});

export async function readIncoming(root: string): Promise<{
  plan: Plan; taskId?: string; baseRevision?: number;
} | null> {
  const dir = join(root, '.trace');
  if (!await directory(dir, false)) return null;
  const raw = await readLocal(join(dir, 'plan.json'));
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON in .trace/plan.json');
  }
  if (value && typeof value === 'object' && 'plan' in value) {
    const { taskId, baseRevision, plan } = addressed.parse(value);
    return { taskId, baseRevision, plan: parsePlan(plan) };
  }
  return { plan: parsePlan(value) };
}

export async function readDraft(root: string): Promise<Plan | null> {
  return (await readIncoming(root))?.plan ?? null;
}

export async function writeExchange(root: string, name: 'approved' | 'report', value: unknown): Promise<void> {
  if (name !== 'approved' && name !== 'report') throw new Error('Invalid TRACE exchange file');
  const body = JSON.stringify(value, null, 2);
  if (!body) throw new Error('Expected a JSON document');
  const dir = join(root, '.trace');
  await directory(dir, true);
  const dest = join(dir, name + '.json');
  await regularFile(dest);
  const ignorePath = join(dir, '.gitignore');
  if (!await regularFile(ignorePath)) {
    await writeFile(ignorePath, ignore, { flag: 'wx', mode: 0o600 });
  }
  const temp = join(dir, '.' + randomUUID() + '.tmp');
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(body + '\n');
    } finally {
      await file.close();
    }
    await rename(temp, dest);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
