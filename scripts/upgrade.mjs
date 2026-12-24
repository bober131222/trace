import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const target = process.argv[2] ?? 'HEAD';
assert(
  process.argv.length <= 3 && /^(?:HEAD|[0-9a-f]{7,64})$/i.test(target),
  'Usage: node scripts/upgrade.mjs [commit SHA]',
);
const temp = await realpath(await mkdtemp(join(tmpdir(), 'trace-upgrade-')));
const home = join(temp, 'history');
const install = join(temp, 'TRACE installation');
const next = join(temp, 'candidate');
const backup = join(temp, 'previous');
const env = {
  PATH: process.env.PATH,
  HOME: temp,
  USERPROFILE: temp,
  TMPDIR: temp,
  TMP: temp,
  TEMP: temp,
  TRACE_HOME: home,
  TRACE_NO_OPEN: '1',
  TRACE_PORT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_cache: join(temp, 'npm-cache'),
  npm_config_update_notifier: 'false',
  npm_config_fetch_retries: '1',
  npm_config_fetch_retry_mintimeout: '1000',
};
const interrupted = new AbortController();
const interrupt = () => interrupted.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

async function extract(ref, dest) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' });
  const sha = git('rev-parse', '--verify', ref + '^{commit}').trim();
  const tar = join(temp, sha + '.tar');
  git('archive', '--format=tar', '--output=' + tar, sha);
  await mkdir(dest);
  execFileSync('tar', ['-xf', tar, '-C', dest], { cwd: temp, env });
  assert.equal(await lstat(join(dest, 'node_modules')).catch(() => undefined), undefined);
  console.log(ref, sha);
  return sha;
}

function schemaVersion() {
  const db = new DatabaseSync(join(home, 'history.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
}

async function serve(label, verify) {
  interrupted.signal.throwIfAborted();
  const child = spawn(process.execPath, ['scripts/start.mjs'], {
    cwd: install,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  const stop = () => child.kill('SIGTERM');
  interrupted.signal.addEventListener('abort', stop, { once: true });
  let timer;
  try {
    const ready = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('TRACE did not start within 180 seconds')), 180000);
      child.once('error', reject);
      child.once('close', (code) => reject(Error('TRACE exited before startup: ' + code)));
      child.stderr.pipe(process.stderr, { end: false });
      createInterface({ input: child.stdout }).on('line', (line) => {
        const match = /^TRACE (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
        if (match) resolve(match[1]);
        else if (!line.includes(temp)) console.log(label, line);
      });
    });
    const url = await ready;
    clearTimeout(timer);
    const lock = await readFile(join(install, 'package-lock.json'));
    const marker = await readFile(join(install, '.trace/installed.sha256'), 'utf8');
    assert.equal(marker, createHash('sha256').update(lock).digest('hex'));
    assert((await lstat(join(install, 'node_modules'))).isDirectory());
    assert((await lstat(join(install, 'node_modules/.package-lock.json'))).isFile());
    assert.equal(await realpath(join(home, 'cashback-demo/node_modules')), join(install, 'node_modules'));
    function request(path, payload) {
      return fetch(url + path, {
        method: payload === undefined ? 'GET' : 'POST',
        signal: AbortSignal.any([interrupted.signal, AbortSignal.timeout(45000)]),
        headers: { origin: url, 'x-trace': 'review', 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    }
    const index = await request('/');
    assert.equal(index.status, 200);
    assert.match(await index.text(), /<html\b/i);
    const api = async (action, payload, expected = 200) => {
      const response = await request('/api/' + action, payload);
      const data = await response.json();
      assert.equal(response.status, expected, action + ': ' + (data.error ?? response.status));
      return data;
    };
    return await verify(api);
  } finally {
    clearTimeout(timer);
    interrupted.signal.removeEventListener('abort', stop);
    stop();
    const force = setTimeout(() => {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* already stopped */
        }
      }
    }, 10000);
    const exit = await closed;
    clearTimeout(force);
    if (!interrupted.signal.aborted && exit !== 0) console.error(label, 'launcher exit', exit);
  }
}

try {
  const from = await extract('v0.1.0', install);
  const to = await extract(target, next);
  assert.notEqual(from, to);
  const old = await serve('v0.1.0', async (api) => {
    const state = await api('state');
    assert(state.demo && !state.trusted);
    const { id, draft: plan } = state.task;
    const { number: version } = await api('approve', { id, plan });
    await api('trust', {});
    await api('example', { variant: 'boundary' });
    const bad = await api('run', { id, version });
    assert.equal(bad.report.status, 'mismatch', JSON.stringify(bad.report.issues));
    const query = 'files?' + new URLSearchParams({ id, runId: bad.id });
    const files = await api(query);
    assert.notEqual(files.before['payment.ts'], files.after['payment.ts']);
    await api('example', { variant: 'correct' });
    const good = await api('run', { id, version });
    assert.equal(good.report.status, 'matched', JSON.stringify(good.report.issues));
    assert.equal(good.observations.length, plan.scenarios.length);
    await api('accept', { id, version, runId: good.id });
    const { task } = await api('state');
    assert(task.runs[0].accepted);
    console.log('v0.1.0: mismatch, matched, accepted');
    return { task, files, query, id, version };
  });
  const initialSchema = schemaVersion();
  assert.equal(initialSchema, 1);
  // Preserve the absolute demo dependency link while completely replacing
  // the installation, including its node_modules, npm cache and built UI.
  await rename(install, backup);
  await rename(next, install);
  const result = await serve('candidate', async (api) => {
    const { task, demo, trusted, stale } = await api('state');
    assert(demo && !trusted);
    assert.equal(task.id, old.id);
    assert.deepEqual(task.draft, old.task.draft);
    assert.deepEqual(task.versions, old.task.versions);
    assert.deepEqual(task.runs, old.task.runs);
    assert.deepEqual(await api(old.query), old.files);
    const scope = { id: old.id, version: old.version };
    await api('run', scope, 400);
    await api('trust', {});
    assert.equal(stale, true);
    await api('accept', { ...scope, runId: task.runs[0].id }, 400);
    const repeat = await api('run', scope);
    assert.equal(repeat.report.status, 'matched', JSON.stringify(repeat.report.issues));
    assert.equal(repeat.observations.length, old.task.draft.scenarios.length);
    assert(!old.task.runs.some((run) => run.id === repeat.id));
    await api('accept', { ...scope, runId: repeat.id });
    const current = await api('state');
    assert.equal(current.stale, false);
    assert.equal(current.task.runs[0].id, repeat.id);
    assert(current.task.runs[0].accepted);
    assert.deepEqual(current.task.runs.slice(1), old.task.runs);
    return {
      oldStale: stale,
      preservedRuns: old.task.runs.length,
      repeated: repeat.report.status,
      observations: repeat.observations.length,
      totalRuns: current.task.runs.length,
    };
  });
  const finalSchema = schemaVersion();
  assert(finalSchema > initialSchema);
  console.log(JSON.stringify({ from, to, initialSchema, finalSchema, ...result }));
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
