import type { Sources, State } from '../src/api.js';
import type { Run, Version } from '../src/history.js';
import { compare } from '../src/compare.js';
import { parsePlan } from '../src/plan.js';
import fixture from '../examples/cashback/plan.json' with { type: 'json' };
import { pay as correct } from '../examples/cashback/payment.js';
import { pay as boundary } from './showcase/boundary.js';
import { pay as double } from './showcase/double.js';
import { runScenario } from './showcase/payment.test.js';
import baseline from '../examples/cashback/payment.ts?raw';
import boundaryText from './showcase/boundary.ts?raw';
import doubleText from './showcase/double.ts?raw';
import testText from './showcase/payment.test.ts?raw';

const implementations = { correct, boundary, double };
type Variant = keyof typeof implementations;

// Vite embeds the source of the imported functions. The diff shows the shared
// service and the selected implementation together, without generated JS.
const start = 'export async function pay(';
function sources(variant: string) {
  const source = variant === 'boundary' ? boundaryText : variant === 'double' ? doubleText : baseline;
  return {
    'payment.ts': baseline.slice(0, baseline.indexOf(start)) + source.slice(source.indexOf(start)),
    'payment.test.ts': testText,
  };
}

// A closed set of three compiled files makes the variant a stable snapshot ID.
// The entire session belongs to this page. Reloading starts with the draft.
const plan = parsePlan(fixture);
const task: NonNullable<State['task']> = {
  id: 'cashback', draft: plan, versions: [], runs: [], revision: 1, draftSource: 'legacy', proposals: [],
};
let variant: Variant = 'correct';
let running: AbortController | undefined;

async function execute(version: Version) {
  const controller = new AbortController();
  running = controller;
  try {
    const created = Date.now();
    const implementation = implementations[variant];
    const observations = await Promise.all(
      fixture.scenarios.map(({ id, input }) => runScenario(implementation, id, { ...input })),
    );
    const cancelled = controller.signal.aborted;
    const report = compare(version.plan, cancelled ? [] : observations);
    if (cancelled) report.issues.unshift('Проверка отменена');
    const run: Run = {
      id: 'run-' + (task.runs.length + 1), created, duration: Date.now() - created,
      version: version.number, fingerprint: variant, invalidated: false, observations, report,
    };
    task.runs.unshift(run);
    return run;
  } finally {
    running = undefined;
  }
}

async function dispatch(path: string, value: unknown) {
  const [action, query] = path.split('?');
  const latest = task.runs[0];
  const version = task.versions[0];
  if (action === 'state') {
    return {
      project: 'cashback-demo', root: 'cashback-demo', demo: true, trusted: true, busy: !!running,
      tasks: [{ id: task.id, title: plan.task }], task, stale: !!latest && latest.fingerprint !== variant,
    } satisfies State;
  }
  if (action === 'files') {
    const params = new URLSearchParams(query);
    const run = task.runs.find(row => row.id === params.get('runId'));
    if (params.get('id') !== task.id || !run) throw Error('Запуск не найден');
    return { before: sources(version.fingerprint), after: sources(run.fingerprint) } satisfies Sources;
  }
  if (action === 'cancel') {
    running?.abort();
    return { ok: true };
  }
  if (running) throw Error('Дождитесь завершения проверки');
  const body = value as Record<string, unknown> | undefined;
  if (action === 'example') {
    const next = body?.variant;
    if (!version || (next !== 'boundary' && next !== 'double' && next !== 'correct')) {
      throw Error('Выберите один из трёх примеров после утверждения плана');
    }
    variant = next;
    return { ok: true };
  }
  if (body?.id !== task.id) throw Error('Доступна только учебная задача');
  if (action === 'approve') {
    if (version || JSON.stringify(body.plan) !== JSON.stringify(plan)) {
      throw Error('Доступно только утверждение исходного плана');
    }
    const approved: Version = { number: 1, plan, created: Date.now(), head: 'browser', fingerprint: variant };
    task.versions.push(approved);
    return approved;
  }
  if (!version || body.version !== version.number) throw Error('Сначала утвердите план');
  if (action === 'run') return execute(version);
  if (action === 'accept') {
    if (!latest || body.runId !== latest.id || latest.fingerprint !== variant || latest.report.status !== 'matched') {
      throw Error('Нужна новая успешная проверка текущей версии');
    }
    latest.accepted ??= Date.now();
    return { ok: true };
  }
  throw Error('Эта операция доступна только в локальном режиме');
}

export async function showcase<T>(path: string, body?: unknown): Promise<T> {
  return structuredClone(await dispatch(path, body)) as T;
}
