import { existsSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const [api, output, scope] = process.argv.slice(2);
const root = process.cwd();
const tests = [];
const setup = new Set();
const issues = new Set();
const collectedErrors = new Set();

function inside(parent, path) {
  const name = relative(parent, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

function local(path) {
  if (inside(root, path) && inside(root, realpathSync(path))) return true;
  issues.add('outside_project');
  return false;
}

function localDiscovery(config) {
  const dir = config.dir || config.root;
  if (!local(config.root) || !local(dir)) return false;
  // includeSource reads candidates while globbing, before a specification
  // exists. Reject external patterns before standalone() primes that cache.
  const patterns = [
    ...config.include,
    ...(config.includeSource ?? []),
    ...(config.typecheck.enabled ? config.typecheck.include : []),
  ];
  return patterns.every((pattern) => inside(root, resolve(dir, pattern)));
}

// Capture errors at collection time. After execution the same arrays can
// also contain beforeAll / afterAll errors, even when every assertion passed.
const reporter = {
  onTestModuleCollected(module) {
    for (const suite of [module, ...module.children.allSuites()]) {
      if (suite.errors().length) collectedErrors.add(suite.id);
    }
  },
};

function record(module) {
  if (!local(module.moduleId)) return;
  const file = relative(root, module.moduleId).split(sep).join('/');
  const project = module.project.name;
  let count = 0;
  let accountedFor = false;
  for (const test of module.children.allTests()) {
    count++;
    let status = test.result().state;
    if (status === 'pending') {
      issues.add('incomplete');
      continue;
    }
    if (status === 'skipped') {
      issues.add('skipped');
      if (test.options.mode === 'todo') status = 'todo';
    }
    if (status === 'failed') accountedFor = true;
    const duration = test.diagnostic()?.duration ?? 0;
    const runtime =
      status === 'failed' &&
      test
        .result()
        .errors?.some((error) => ['TypeError', 'ReferenceError', 'SyntaxError'].includes(error.name));
    tests.push({
      ...(runtime ? { errorKind: 'runtime' } : {}),
      file,
      name: test.fullName,
      status,
      duration,
      ...(project && { project }),
    });
  }
  if (!count) issues.add('no_tests');
  for (const suite of [module, ...module.children.allSuites()]) {
    if (collectedErrors.has(suite.id) || suite.errors().length) {
      issues.add(!count || collectedErrors.has(suite.id) ? 'collection_failed' : 'suite_failed');
      accountedFor = true;
    }
    const state = suite.state();
    if (state === 'skipped') issues.add('skipped');
    if (state === 'pending' || state === 'queued') issues.add('incomplete');
  }
  if (module.state() === 'failed' && !accountedFor) issues.add('suite_failed');
}

async function run() {
  const target = resolve(scope ?? '.');
  if (scope && isAbsolute(scope)) return issues.add('outside_project');
  if (!local(target)) return;
  // Vitest's default config search can walk up into an unrelated parent.
  const config = ['vitest.config', 'vite.config']
    .flatMap((base) => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => resolve(base + '.' + ext)))
    .find((path) => existsSync(path));
  if (config && !local(config)) return;
  process.env.VITEST = 'true';
  process.env.NODE_ENV ??= 'test';
  const { createVitest } = await import(api);
  const vitest = await createVitest('test', {
    config: config ?? false,
    watch: false,
    run: true,
    cache: false,
    api: false,
    ui: false,
    allowOnly: false,
    update: 'none',
    reporters: [reporter],
  });
  try {
    // Never disable project-level thresholds to obtain a passing run.
    // Coverage providers may clean their output directories during init.
    if (vitest.config.coverage.enabled) return issues.add('coverage_unsupported');
    if (vitest.config.snapshotOptions.updateSnapshot !== 'none') return issues.add('vitest_failed');
    if (vitest.projects.some((project) => !localDiscovery(project.config)))
      return issues.add('outside_project');
    for (const { config } of vitest.projects) {
      for (const file of [...(config.setupFiles ?? []), ...(config.globalSetup ?? [])]) {
        const path = resolve(config.root, file);
        if (!local(path)) return;
        setup.add(relative(root, path).split(sep).join('/'));
      }
    }
    if (vitest.standalone) await vitest.standalone();
    else await vitest.init();
    // CLI filters are substrings. Select exact files or descendants of a
    // directory, and check real paths before handing anything to the pool.
    const specs = (await vitest.globTestSpecifications()).filter(
      (spec) => local(spec.moduleId) && inside(target, spec.moduleId),
    );
    if (issues.size) return;
    if (!specs.length) return issues.add('no_tests');
    const { testModules, unhandledErrors } = await vitest.runTestSpecifications(specs);
    if (unhandledErrors.length) issues.add('unhandled');
    if (testModules.length !== specs.length || specs.some((spec) => !spec.testModule))
      issues.add('incomplete');
    for (const module of testModules) record(module);
  } finally {
    // Vitest 4 logs errors in global teardown instead of rejecting close().
    vitest.logger.error = () => issues.add('suite_failed');
    await vitest.close();
  }
}

try {
  await run();
} catch {
  issues.add('vitest_failed');
}
// Assertion failures set exitCode too. Preserve their structured results
// while still rejecting any non-zero exit with no corresponding evidence.
if (process.exitCode && !issues.size && !tests.some((test) => test.status === 'failed')) {
  issues.add('vitest_failed');
}
await writeFile(output, JSON.stringify({ tests, setup: [...setup].sort(), issues: [...issues] }), {
  flag: 'wx',
  mode: 0o600,
});
process.exitCode = 0;
