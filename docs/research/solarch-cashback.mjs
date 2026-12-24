// Run with Node 22.13+ from a directory containing @solarch/cli 0.8.0 and ts-morph 28.0.0.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { ts } from 'ts-morph';

const require = createRequire(import.meta.url);
const cli = resolve('node_modules/@solarch/cli/dist/index.js');
const root = mkdtempSync(join(tmpdir(), 'solarch-cashback-'));
const project = join(root, 'fixture');
const decorator = "import { Injectable } from '@nestjs/common';\n@Injectable()\n";
const cashback = decorator + `export class CashbackService {
  credit(amount: number) { return amount * 0.05; }
}`;
const payment = (body, inject) =>
  "import { CashbackService } from './cashback.service';\n" + decorator +
  `export class PaymentService {
    ${inject ? 'constructor(private readonly cashback: CashbackService) {}' : ''}
    pay(amount: number) { ${body} }
  }`;
const node = (id, method) => ({
  id, projectId: 'demo', type: 'Service', version: 1,
  properties: { ServiceName: id, Methods: [{ MethodName: method }] }
});
const plan = {
  project: { id: 'demo', name: 'demo' }, graphRevision: 1, counts: { nodes: 2, edges: 1 },
  nodes: [node('PaymentService', 'pay'), node('CashbackService', 'credit')],
  edges: [{ id: 'call', kind: 'CALLS', sourceNodeId: 'PaymentService',
            targetNodeId: 'CashbackService', properties: {} }]
};

// The isolated check executes only the two generated classes, without NestJS.
function compile(name, source) {
  const clean = source.replace(decorator, '').replace(/^import .*$/gm, '');
  const file = join(root, name + '.cjs');
  writeFileSync(file, ts.transpileModule(clean, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText);
  return require(file);
}

const call = 'return this.cashback.credit(amount);';
const cases = [
  ['baseline', call, true, 1, 50, []],
  ['conditional', 'if (amount <= 1000) return 0; ' + call, true, 0, 0, []],
  ['noCall', 'return 0;', true, 0, 0, []],
  ['noInjection', 'return 0;', false, 0, 0, ['DRIFT_EDGE_MISSING_IN_CODE']]
];

try {
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'src/cashback.service.ts'), cashback);
  writeFileSync(join(project, 'plan.json'), JSON.stringify(plan));
  const { CashbackService } = compile('cashback', cashback);
  for (const [label, body, inject, expectedCalls, expectedResult, expectedFindings] of cases) {
    const source = payment(body, inject);
    writeFileSync(join(project, 'src/payment.service.ts'), source);
    const run = spawnSync(process.execPath, [cli, 'diff', '--to-be', 'plan.json', '--json'], {
      cwd: project, env: { HOME: root, PATH: process.env.PATH }, encoding: 'utf8'
    });
    if (!run.stdout) throw run.error ?? new Error(run.stderr);
    const { matched, findings } = JSON.parse(run.stdout);
    const codes = findings.map(f => f.code);
    const { PaymentService } = compile(label, source);
    let calls = 0;
    const service = new CashbackService();
    const observer = { credit(amount) { calls++; return service.credit(amount); } };
    const result = new PaymentService(observer).pay(1000);
    console.log(JSON.stringify({ label, matched, calls, result, codes }));
    assert.deepEqual([matched, calls, result, codes], [2, expectedCalls, expectedResult, expectedFindings]);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
