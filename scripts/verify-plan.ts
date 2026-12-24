import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { compare } from '../src/compare.js';
import { parsePlan } from '../src/plan.js';
import { resolveTestFile } from '../src/test-file.js';
import { runFixture } from './run-fixture.js';

const plan = parsePlan(JSON.parse(await readFile('examples/cashback/plan.json', 'utf8')));
let output: string | undefined;
if (process.argv.includes('--save')) {
  await mkdir('.trace', { recursive: true });
  output = await mkdtemp('.trace/verification-');
  console.log('Recording directory:', output);
}
const project = await mkdtemp('examples/trace-run-');
try {
  await cp('examples/cashback', project, { recursive: true });
  const test = relative(process.cwd(), await resolveTestFile(project, plan));
  const path = join(project, 'payment.ts');
  const source = await readFile(path, 'utf8');
  const variants = [
    ['threshold-bug', source.replace('amount < 1000', 'amount <= 1000'), ['calls.length', 'result']],
    ['no-call', source.replace('return cashback.credit(amount);',
      'if (amount === 1000) return 50;\n  return cashback.credit(amount);'), ['calls.length']],
    ['fixed', source, []],
  ] as const;

  for (const [label, code, paths] of variants) {
    await writeFile(path, code);
    const observations = await runFixture(test);
    if (output) {
      await writeFile(join(output, label + '.json'), JSON.stringify(observations, null, 2));
    }
    const report = compare(plan, observations);
    console.log(JSON.stringify({ label, ...report }, null, 2));
    assert.equal(report.status, paths.length ? 'mismatch' : 'matched');
    const [threshold, ...rest] = report.scenarios;
    assert.ok(threshold.id === 'threshold' && threshold.status !== 'unverified');
    assert.deepEqual(threshold.differences.map(d => d.path), paths);
    assert.ok(rest.every(s => s.status === 'matched'));
  }
} finally {
  await rm(project, { recursive: true, force: true });
}
