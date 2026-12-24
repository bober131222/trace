import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resourceInputs } from './resources.js';
import { literalData } from './expectations.js';
import { compareCriteria, expectationInputs, fileRole, type Evidence } from './criteria.js';
import { envFile, selected } from './project-paths.js';
import { RunnerError, runNativeTests, type Suite } from './runner.js';

export type Replay = {
  status: 'passed' | 'failed' | 'unavailable' | 'unchanged';
  reason?: string;
  // Do not expose paths or values from the private inventory in reports.
  excludedEnv?: 'accepted' | 'current' | 'both';
  tests: Suite['tests'];
  issues: string[];
};

function unavailable(reason: string, result?: Suite): Replay {
  return {
    status: 'unavailable',
    reason,
    tests: result?.tests ?? [],
    issues: result?.issues.length ? result.issues : [reason],
  };
}

function complete({ files, paths, tests }: Evidence) {
  if (!paths) return false;
  const inventory = new Set(paths);
  return (
    inventory.size === Object.keys(files).length &&
    paths.every((path) => Object.hasOwn(files, path) && selected(path) && !/[\\:\x00-\x1f]/.test(path)) &&
    tests.every((test) => inventory.has(test.file))
  );
}

// Reusing the installed packages is only supported when their declarations
// and lockfiles agree. A script or test option alone can safely be restored.
function dependencies(files: Evidence['files']) {
  const declarations = new Map<string, unknown>();
  for (const [path, text] of Object.entries(files)) {
    if (/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock)$/.test(path))
      declarations.set(path, text);
    if (/(^|\/)package\.json$/.test(path)) {
      const pkg = JSON.parse(text);
      const keys = [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
        'overrides',
        'resolutions',
        'workspaces',
        'packageManager',
        'pnpm',
      ];
      declarations.set(
        path,
        keys.map((key) => pkg[key]),
      );
    }
  }
  return declarations;
}

function identities(tests: Evidence['tests']) {
  return tests.map((t) => JSON.stringify([t.file, t.project ?? '', t.name])).sort();
}

// Caller has established trust and chosen an accepted baseline. This is a
// disposable source tree, not a sandbox: it shares the local node_modules.
export async function replay(
  project: { root: string; vitest: string },
  before: Evidence,
  after: Evidence,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Replay> {
  if (options.signal?.aborted) return unavailable('cancelled');
  if (!before?.tests.length) return unavailable('missing_baseline');
  if (before.tests.some((t) => t.status !== 'passed')) return unavailable('invalid_baseline');
  if (!complete(before) || !complete(after)) {
    const result = unavailable('incomplete_snapshot');
    const accepted = before.paths?.some((path) => envFile.test(path));
    const current = after.paths?.some((path) => envFile.test(path));
    if (accepted || current) result.excludedEnv = accepted && current ? 'both' : accepted ? 'accepted' : 'current';
    return result;
  }
  const criteria = compareCriteria(before, after);
  if (criteria.incomplete) return unavailable('incomplete_criteria');
  if (!criteria.changed) return { status: 'unchanged', tests: [], issues: [] };
  if (before.plan != null || after.plan != null) return unavailable('adapter_unsupported');
  const oldTests = new Set([...before.tests.map((t) => t.file), ...(before.setup ?? [])]);
  const newTests = new Set([...after.tests.map((t) => t.file), ...(after.setup ?? [])]);
  const oldInputs = expectationInputs(before.files, oldTests, true);
  const newInputs = expectationInputs(after.files, newTests, true);
  const resources = new Set([...resourceInputs(before.files), ...resourceInputs(after.files)]);
  for (const path of resources)
    if (!Object.hasOwn(before.files, path) || !Object.hasOwn(after.files, path))
      return unavailable('resource_outside_snapshot');
  // Configuration may double as production data, e.g. a function importing
  // a pricing rule from package.json. Replacing it would also revert the fix.
  for (const path of new Set([...oldInputs.actual, ...newInputs.actual, ...resources])) {
    if (
      before.files[path] !== after.files[path] &&
      (fileRole(path, oldTests) === 'config' || fileRole(path, newTests) === 'config')
    )
      return unavailable('config_dependency_conflict');
  }
  // Restore accepted expectations only where the data is independent of
  // both implementations. Mixed modules cannot establish a valid result.
  for (const path of new Set([...oldInputs.expected, ...newInputs.expected])) {
    const old = before.files[path],
      next = after.files[path];
    if (old === next) continue;
    // A literal passed to a helper can itself be the product under test.
    // Outside dedicated test data, restoring it could hide a regression.
    const sample = oldInputs.samples.has(path) || newInputs.samples.has(path);
    const fixture = /(?:^|\/)(?:__fixtures__|fixtures?|test[-_]?data)\/|\.fixtures?\.[^.]+$/i.test(path);
    if (
      (sample && !fixture && fileRole(path, oldTests) !== 'test' && fileRole(path, newTests) !== 'test') ||
      oldInputs.actualIncomplete ||
      newInputs.actualIncomplete ||
      resources.has(path) ||
      oldInputs.actual.has(path) ||
      newInputs.actual.has(path) ||
      (old !== undefined && !literalData(path, old)) ||
      (next !== undefined && !literalData(path, next))
    )
      return unavailable('expected_dependency_conflict');
    oldTests.add(path);
    newTests.add(path);
  }
  // Restoring an includeSource test also restores the implementation under
  // test. A pass in that mixed file says nothing about the new implementation.
  for (const path of new Set([...oldTests, ...newTests])) {
    const old = before.files[path],
      next = after.files[path];
    if (old !== next && [old, next].some((text) => /\bimport\s*\.\s*meta\s*\.\s*vitest\b/.test(text ?? '')))
      return unavailable('in_source_test');
  }
  const files = new Map<string, string>();
  for (const [path, text] of Object.entries(after.files)) {
    if (fileRole(path, newTests) === 'implementation') files.set(path, text);
  }
  for (const [path, text] of Object.entries(before.files)) {
    if (fileRole(path, oldTests) === 'implementation') continue;
    if (files.has(path)) return unavailable('role_conflict');
    files.set(path, text);
  }
  if (
    before.scope &&
    ![...files.keys()].some((path) => path === before.scope || path.startsWith(before.scope + '/'))
  )
    return unavailable('scope_unavailable');
  let phase = 'invalid_manifest';
  let root: string | undefined;
  try {
    if (!isDeepStrictEqual(dependencies(before.files), dependencies(after.files)))
      return unavailable('dependencies_changed');
    phase = 'dependencies_unavailable';
    const packages = await realpath(join(project.root, 'node_modules'));
    const vitest = join(packages, 'vitest/vitest.mjs');
    if (
      (await realpath(vitest)) !== (await realpath(project.vitest)) ||
      !(await stat(join(packages, 'typescript/lib/typescript.js'))).isFile()
    )
      return unavailable(phase);

    phase = 'copy_failed';
    const tmp = await realpath(tmpdir());
    const location = relative(project.root, tmp);
    if (!isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep))
      return unavailable('temporary_directory_inside_project');
    root = await mkdtemp(join(tmp, 'trace-replay-'));
    for (const [path, text] of files) {
      if (options.signal?.aborted) return unavailable('cancelled');
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text, { flag: 'wx', mode: 0o600 });
    }
    await symlink(packages, join(root, 'node_modules'), 'junction');
    phase = 'vitest_failed';
    const result = await runNativeTests({ root, vitest }, before.scope, options);
    if (options.signal?.aborted) return unavailable('cancelled');
    phase = 'copy_changed';
    for (const [path, text] of files) {
      if ((await readFile(join(root, path), 'utf8')) !== text) return unavailable(phase);
    }
    const reason =
      result.issues.find((issue) => issue !== 'no_tests' && issue !== 'skipped') ?? result.issues[0];
    if (reason) return unavailable(reason, result);
    if (!isDeepStrictEqual(identities(result.tests), identities(before.tests)))
      return unavailable('test_set_changed', result);
    if (result.tests.some((t) => t.errorKind === 'runtime')) return unavailable('runtime_error', result);
    if (result.tests.some((t) => t.status === 'skipped' || t.status === 'todo'))
      return unavailable('skipped', result);
    return { ...result, status: result.tests.some((t) => t.status === 'failed') ? 'failed' : 'passed' };
  } catch (error) {
    return unavailable(error instanceof RunnerError ? error.code : phase);
  } finally {
    if (root) await rm(root, { force: true, recursive: true, maxRetries: 3 });
  }
}
