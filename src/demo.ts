import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installAdapter } from './integration.js';

const example = fileURLToPath(new URL('../examples/cashback/', import.meta.url));
const dependencies = fileURLToPath(new URL('../node_modules/', import.meta.url));
const marker = '.git/trace-cashback-demo';

const testSource = `import { expect, test } from 'vitest';
import { observe } from './trace-adapter/observe.js';
import { record } from './trace-adapter/record.js';
import { scenarios } from './trace-adapter/scenarios.js';
import { cases } from './cases.js';
import { CashbackService, pay } from './payment.js';

for (const { id, input } of scenarios(cases)) {
  test(id, async context => {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || typeof input.amount !== 'number' || typeof input.approved !== 'boolean') {
      throw new Error('Expected payment input with numeric amount and boolean approved');
    }
    const { amount, approved } = input;
    const cashback = new CashbackService();
    const observation = await observe({
      id, input, point: 'CashbackService.credit',
      target: cashback, method: 'credit',
      run: () => pay({ amount, approved }, cashback),
    });
    record(context, observation);
    expect(observation.status).toBe('observed');
  });
}
`;

async function requireDemo(root: string) {
  if (!(await lstat(root)).isDirectory() ||
    !(await lstat(join(root, '.git')).catch(() => undefined))?.isDirectory() ||
    !(await lstat(join(root, marker)).catch(() => undefined))?.isFile() ||
    await readFile(join(root, marker), 'utf8') !== root) {
    throw new Error('Refusing to overwrite a directory not created by TRACE');
  }
}

export async function createDemo(home: string, reset = false): Promise<string> {
  await mkdir(home, { recursive: true });
  const dir = await realpath(home);
  const root = join(dir, 'cashback-demo');
  const existing = await lstat(root).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    await requireDemo(root);
    if (!reset) return root;
  }

  // Assemble in isolation so a failed install leaves the current example intact.
  const staging = await mkdtemp(join(dir, '.cashback-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    await promisify(execFile)('git', ['init', '-q', '--template='], { cwd: staging, env });
    await writeFile(join(staging, marker), root);
    await writeFile(join(staging, '.gitignore'), 'node_modules/\n.trace/\n');
    await writeFile(join(staging, 'package.json'), '{"name":"cashback-demo","private":true,"type":"module"}\n');
    await symlink(dependencies, join(staging, 'node_modules'), 'junction');
    await mkdir(join(staging, '.trace'));
    await copyFile(join(example, 'plan.json'), join(staging, '.trace/plan.json'));
    for (const name of ['cases.ts', 'payment.ts']) await copyFile(join(example, name), join(staging, name));
    await writeFile(join(staging, 'payment.test.ts'), testSource);
    await installAdapter(staging);
    // Keep edits, including additional files, recoverable after a reset.
    if (existing) await rename(root, root + '.backup-' + randomUUID());
    await rename(staging, root);
    return root;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function setExample(root: string, variant: 'correct' | 'boundary' | 'double'): Promise<void> {
  await requireDemo(root);
  const correct = await readFile(join(example, 'payment.ts'), 'utf8');
  const variants = {
    correct,
    boundary: correct.replace('amount < 1000', 'amount <= 1000'),
    double: correct.replace('return cashback.credit(amount);', 'await cashback.credit(amount);\n  return cashback.credit(amount);'),
  };
  if (!Object.hasOwn(variants, variant)) throw new Error('Unknown example');
  const target = join(root, 'payment.ts');
  if (!(await lstat(target)).isFile() || !Object.values(variants).includes(await readFile(target, 'utf8'))) {
    throw new Error('The example has local edits. Back them up or reset the demo first.');
  }
  const temp = join(root, '.payment-' + randomUUID());
  await writeFile(temp, variants[variant], { flag: 'wx' });
  try {
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}
