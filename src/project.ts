import { execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { constants, lstatSync, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

export type ProjectSnapshot = {
  head: string;
  fingerprint: string;
  files: Record<string, string>;
};

const execute = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// The agent's API credential belongs only to the local TRACE server and Claude.
export function projectEnvironment(git = false): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.toUpperCase() !== 'ANTHROPIC_API_KEY' && (!git || !key.startsWith('GIT_')),
    ),
  );
}

async function git(root: string, ...args: string[]) {
  // A caller running in a Git hook may have inherited another repository's index.
  const env = projectEnvironment(true);
  const { stdout } = await execute('git', ['--no-optional-locks', ...args], {
    cwd: root,
    env,
    encoding: 'buffer',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  });
  return utf8.decode(stdout);
}

async function dependency(root: string, name: string, entry: string) {
  const dir = join(root, 'node_modules', name);
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const path = join(dir, entry);
    if (pkg.name !== name || typeof pkg.version !== 'string' || !(await stat(path)).isFile()) {
      throw new Error('Invalid package');
    }
    return { path, version: pkg.version as string };
  } catch (cause) {
    throw new Error(`Install ${name} locally in this project`, { cause });
  }
}

export async function inspectProject(path: string) {
  const root = await realpath(path);
  const top = await git(root, 'rev-parse', '--show-toplevel').catch((cause) => {
    throw new Error('Expected a Git working tree', { cause });
  });
  if ((await realpath(top.replace(/\r?\n$/, ''))) !== root) {
    throw new Error('Select the root of the Git project');
  }
  await dependency(root, 'typescript', 'lib/typescript.js');
  const vitest = await dependency(root, 'vitest', 'vitest.mjs');
  if (!/^4\.\d+\.\d+/.test(vitest.version)) throw new Error('TRACE requires Vitest 4.x');
  return { root, name: basename(root), vitest: vitest.path };
}

const script = /\.[cm]?[jt]sx?$/i;
const config = /\.(?:jsonc?|ya?ml|lock|snap)$/i;
const excluded = /^(?:\.git|\.trace|node_modules|\.env(?:\..*)?|\.npmrc)$/i;
const secret =
  /(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|private[-_]?keys?|service[-_]?accounts?)(?:[._-]|$)/i;
const maxFile = 2 * 1024 * 1024;
const maxTotal = 16 * 1024 * 1024;

export function selected(path: string) {
  return (
    (script.test(path) || config.test(path)) &&
    !path
      .split('/')
      .some((part) => !part || part === '..' || part === '.' || excluded.test(part) || secret.test(part))
  );
}

// Detect edits to an earlier file while the remaining files or the SQLite lock
// are still pending. Keep metadata in memory, separate from the durable digest.
class Scan {
  #entries = new Map<string, Pick<BigIntStats, 'dev' | 'ino' | 'ctimeNs'>>();
  remember(path: string, { dev, ino, ctimeNs }: BigIntStats) {
    this.#entries.set(path, { dev, ino, ctimeNs });
  }
  verify() {
    for (const [path, before] of this.#entries) {
      const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!now || now.dev !== before.dev || now.ino !== before.ino || now.ctimeNs !== before.ctimeNs)
        throw Error('Проект изменился во время чтения. Повторите проверку.');
    }
  }
}

async function source(root: string, path: string, remaining: number, scan: Scan) {
  // A tracked directory can have been replaced by a link in the working tree.
  let dir = root;
  for (const part of path.split('/').slice(0, -1)) {
    dir = join(dir, part);
    if (!(await lstat(dir)).isDirectory()) throw Error('Snapshot path changed');
  }
  const target = join(root, path);
  if (!(await lstat(target)).isFile()) throw Error('Snapshot path changed');
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const start = await file.stat({ bigint: true });
    scan.remember(target, start);
    const size = Number(start.size);
    if (size > maxFile || size > remaining) throw new Error(`Snapshot size limit exceeded at ${path}`);
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size || (await file.stat({ bigint: true })).ctimeNs !== start.ctimeNs)
      throw new Error(`File changed during snapshot: ${path}`);
    const data = bytes.subarray(0, size);
    if (data.includes(0)) throw new Error(`Binary source file: ${path}`);
    return data;
  } finally {
    await file.close();
  }
}

async function revision(root: string) {
  try {
    return (await git(root, 'rev-parse', '--verify', '--quiet', 'HEAD')).trim();
  } catch (error) {
    if ((error as { code?: number }).code === 1) return 'unborn';
    throw error;
  }
}

// Git decides which text may be displayed. It cannot be the authority on
// executable files: a test can import ignored or generated project modules.
async function inventory(root: string, scan: Scan) {
  const paths: string[] = [];
  const directories: string[] = [];
  async function visit(prefix: string) {
    const location = join(root, prefix);
    const stat = await lstat(location, { bigint: true });
    if (!stat.isDirectory()) throw Error('Snapshot path changed');
    scan.remember(location, stat);
    directories.push(prefix || '.');
    if (directories.length > 10000) throw Error('Too many directories for a snapshot');
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (prefix === '.trace/v2/' && entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      if (
        prefix === '.trace/' &&
        ['plan.json', 'approved.json', 'report.json'].includes(entry.name) &&
        entry.isFile()
      )
        continue;
      const path = prefix + entry.name;
      if (entry.isSymbolicLink()) {
        throw Error('Неполный снимок проекта. Уберите символическую ссылку ' + path);
      }
      if (entry.isDirectory()) {
        await visit(path + '/');
      } else if (script.test(path) || config.test(path) || /^\.env(?:\.|$)/i.test(entry.name)) {
        if (!entry.isFile()) throw Error('Неполный снимок проекта. Нестандартный файл ' + path);
        if (paths.push(path) > 10_000) throw Error('Too many source files for a snapshot');
      }
    }
  }
  await visit('');
  return { paths: paths.sort(), directories: directories.sort() };
}

// Standalone callers can compare snapshots inside one process. The server
// supplies the local database key to keep checks valid across restarts.
const processKey = randomBytes(32);
export async function snapshotProject(root: string, testFile: string | null, key: Uint8Array = processKey) {
  const scan = new Scan();
  const exclusions = ['--', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.trace/**'];
  const [head, listed, ignored, { paths, directories }] = await Promise.all([
    revision(root),
    git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', ...exclusions),
    git(root, 'ls-files', '-z', '--cached', '--ignored', '--exclude-standard', ...exclusions),
    inventory(root, scan),
  ]);
  const visible = new Set(listed.split('\0'));
  for (const path of ignored.split('\0')) visible.delete(path);
  const files: Record<string, string> = {};
  const digest = createHmac('sha256', key).update(JSON.stringify(['trace-snapshot-v2', head, testFile]));
  let remaining = maxTotal;
  for (const path of paths) {
    const bytes = await source(root, path, remaining, scan);
    remaining -= bytes.length;
    const show = visible.has(path) && selected(path);
    digest.update(JSON.stringify([path, bytes.length, show])).update(bytes);
    if (show) files[path] = utf8.decode(bytes);
  }
  if (testFile !== null && (!script.test(testFile) || !Object.hasOwn(files, testFile))) {
    throw Error('testFile must be a non-ignored JS/TS file in the project');
  }
  // History stores only files and the aggregate fingerprint. Keep the complete
  // watch list in memory for detecting temporary edits between snapshots.
  scan.verify();
  return { head, fingerprint: digest.digest('hex'), files, paths, directories, scan };
}
