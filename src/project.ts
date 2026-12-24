import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

export type ProjectSnapshot = {
  head: string;
  fingerprint: string;
  files: Record<string, string>;
};

const execute = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function git(root: string, ...args: string[]) {
  // A caller running in a Git hook may have inherited another repository's index.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const { stdout } = await execute('git', ['--no-optional-locks', ...args], {
    cwd: root, env, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 15_000,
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
  const top = await git(root, 'rev-parse', '--show-toplevel').catch(cause => {
    throw new Error('Expected a Git working tree', { cause });
  });
  if (await realpath(top.replace(/\r?\n$/, '')) !== root) {
    throw new Error('Select the root of the Git project');
  }
  await dependency(root, 'typescript', 'lib/typescript.js');
  const vitest = await dependency(root, 'vitest', 'vitest.mjs');
  if (!/^4\.\d+\.\d+/.test(vitest.version)) throw new Error('TRACE requires Vitest 4.x');
  return { root, name: basename(root), vitest: vitest.path };
}

const script = /\.[cm]?[jt]sx?$/i;
const config = /\.(?:jsonc?|ya?ml|lock)$/i;
const excluded = /^(?:\.git|\.trace|node_modules|\.env(?:\..*)?|\.npmrc)$/i;
const secret = /(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|private[-_]?keys?|service[-_]?accounts?)(?:[._-]|$)/i;
const maxFile = 2 * 1024 * 1024;
const maxTotal = 16 * 1024 * 1024;

export function selected(path: string) {
  return (script.test(path) || config.test(path)) && !path.split('/').some(part =>
    !part || part === '..' || part === '.' || excluded.test(part) || secret.test(part));
}

async function source(root: string, path: string, remaining: number) {
  // A tracked directory can have been replaced by a link in the working tree.
  let dir = root;
  for (const part of path.split('/').slice(0, -1)) {
    dir = join(dir, part);
    if (!(await lstat(dir)).isDirectory()) return;
  }
  const target = join(root, path);
  if (!(await lstat(target)).isFile()) return;
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = await file.stat();
    if (size > maxFile || size > remaining) throw new Error(`Snapshot size limit exceeded at ${path}`);
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error(`File changed during snapshot: ${path}`);
    const data = bytes.subarray(0, size);
    if (data.includes(0)) throw new Error(`Binary source file: ${path}`);
    return { text: utf8.decode(data), size };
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

export async function snapshotProject(root: string, testFile: string): Promise<ProjectSnapshot> {
  const exclusions = ['--', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.trace/**'];
  const [head, listed, ignored] = await Promise.all([
    revision(root),
    git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', ...exclusions),
    git(root, 'ls-files', '-z', '--cached', '--ignored', '--exclude-standard', ...exclusions),
  ]);
  const skip = new Set(ignored.split('\0'));
  const paths = [...new Set(listed.split('\0'))].filter(path => !skip.has(path) && selected(path)).sort();
  if (paths.length > 10_000) throw new Error('Too many source files for a snapshot');
  const files: Record<string, string> = {};
  let remaining = maxTotal;
  for (const path of paths) {
    try {
      const value = await source(root, path, remaining);
      if (!value) continue;
      files[path] = value.text;
      remaining -= value.size;
    } catch (error) {
      // ls-files includes tracked deletions. Other read errors must block acceptance.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (!script.test(testFile) || !Object.hasOwn(files, testFile)) {
    throw new Error('testFile must be a non-ignored JS/TS file in the project');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([head, testFile, files])).digest('hex');
  return { head, fingerprint, files };
}
