import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cases } from '../examples/cashback/cases.js';
import { runFixture } from './run-fixture.js';

const project = await mkdtemp('examples/trace-run-');
try {
  await cp('examples/cashback', project, { recursive: true });
  const path = join(project, 'payment.ts');
  const source = await readFile(path, 'utf8');
  const broken = source.replace('amount < 1000', 'amount <= 1000');
  assert.notEqual(source, broken, 'The fixture no longer contains the threshold guard');
  for (const [label, code, thresholdCalls, thresholdReward] of [
    ['broken', broken, [], 0],
    ['fixed', source, [[1000]], 50],
  ] as const) {
    await writeFile(path, code);
    const observations = await runFixture(project);
    console.log(label);
    const expected = {
      threshold: { calls: thresholdCalls, result: thresholdReward },
      above: { calls: [[1200]], result: 60 },
      below: { calls: [], result: 0 },
      declined: { calls: [], result: 0 },
    };
    for (const { id, input } of cases) {
      const matches = observations.filter(o => o.id === id);
      assert.equal(matches.length, 1, id);
      const [o] = matches;
      assert.deepEqual(o, {
        id, point: 'CashbackService.credit', input, status: 'observed', attached: true,
        ...expected[id],
      });
      console.log(JSON.stringify(o));
    }
    const failed = observations.find(o => o.id === 'unavailable');
    assert.ok(failed?.status === 'unverified' && !failed.attached);
    console.log(JSON.stringify(failed));
    assert.equal(observations.length, cases.length + 1);
    assert.ok(!observations.some(o => o.id === 'skipped' || o.id === 'late-skip'));
    console.log('skipped: Не проверено (нет записи)');
  }
} finally {
  await rm(project, { recursive: true, force: true });
}
