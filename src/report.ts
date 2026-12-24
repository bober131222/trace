import { testLinks } from './review-links.js';
import { isDeepStrictEqual } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import { fileRole } from './criteria.js';
import { buildGraph, type Graph } from './graph.js';
import { impact } from './impact.js';
import type { History } from './history.js';
import { nativeReview, taskName } from './native.js';
import type { Observation } from './observation.js';
import type { Plan } from './plan.js';
import { snapshotProject } from './project.js';
import { reviewTopics } from './review-topics.js';

export const selection = z.strictObject({
  taskId: taskName.default('default'),
  runId: z.string().uuid().optional(),
  mode: z.enum(['native', 'adapter']).default('native'),
  base: z.enum(['accepted', 'previous']).default('accepted'),
});
export const reportQuery = selection.extend({
  focus: z.string().min(1).optional(),
  depth: z.coerce.number().int().min(0).max(8).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
type Selection = z.output<typeof selection>;
type Sources = Record<string, string>;

async function adapterReview(root: string, db: History, { taskId, runId, base }: Selection) {
  const task = db.get(taskId);
  const index = runId ? task.runs.findIndex((r) => r.id === runId) : 0;
  const run = task.runs[index];
  if (!run) throw Error('Запуск этой задачи не найден');
  const version = task.versions.find((v) => v.number === run.version)!;
  const older = task.runs.slice(index + 1);
  const ref = base === 'previous' ? older[0] : older.find((r) => r.accepted);
  const fp = ref ? ref.fingerprint : version.fingerprint;
  let stale = true;
  if (index === 0 && !run.invalidated && version.number === task.versions[0].number) {
    try {
      stale =
        (await snapshotProject(root, version.plan.testFile, db.snapshotKey())).fingerprint !==
        run.fingerprint;
    } catch {}
  }
  return {
    projectId: db.projectId(),
    taskId,
    stale,
    accepted: run.accepted,
    criteriaApproved: undefined,
    before: fp ? db.files(fp) : {},
    after: run.fingerprint ? db.files(run.fingerprint) : {},
    baseline: { kind: ref ? base : 'initial', fingerprint: fp, runId: ref?.id, accepted: ref?.accepted },
    current: {
      ...run,
      plan: version.plan,
      revision: version.revision ?? version.number,
      tests: [],
      issues: run.report.issues,
      status:
        run.failure === 'vitest_failed'
          ? 'failed'
          : run.failure || run.report.status === 'unverified' || !run.observations.length
            ? 'unverified'
            : 'passed',
      scope: version.plan.testFile,
      setup: [] as string[],
    },
  };
}

export function connections(graph: Graph, plan?: Plan) {
  return (plan?.expectedEdges ?? []).map((edge) => {
    const match = (endpoint: typeof edge.from) =>
      graph.nodes.filter(
        (n) =>
          n.file === endpoint.file && (endpoint.symbol ? n.name === endpoint.symbol : n.kind === 'module'),
      );
    const sources = match(edge.from),
      targets = match(edge.to);
    const from = sources.length === 1 ? sources[0] : undefined;
    const to = targets.length === 1 ? targets[0] : undefined;
    const links = graph.edges.filter((e) => e.from === from?.id && e.kind === edge.kind);
    const found = to && links.find((e) => e.to === to.id && e.resolution === 'resolved');
    const unknown =
      !from ||
      !to ||
      links.some((e) => e.resolution !== 'resolved') ||
      graph.limitations.some((l) => !['unresolved_call', 'unresolved_import'].includes(l));
    return {
      expected: edge,
      source: 'plan',
      evidence: 'static',
      status: found ? 'matched' : unknown ? 'unknown' : 'different',
      file: from?.file,
      line: found?.line ?? from?.start,
      edgeId: found?.id,
      explanation: found
        ? 'Связь найдена в исходном коде.'
        : unknown
          ? 'Недостаточно данных для точной привязки.'
          : 'В указанных исходниках нет такой прямой связи.',
    };
  });
}

function observations(rows: Observation[]) {
  return rows.map((row) =>
    row.status === 'observed'
      ? {
          source: 'adapter',
          scenario: row.id,
          point: row.point,
          call: { status: 'observed', count: row.calls.length, arguments: row.calls },
          returned: { source: 'scenario', status: 'observed', value: row.result },
          effect: { status: 'unverified' },
        }
      : {
          source: 'adapter',
          scenario: row.id,
          point: row.point,
          call: { status: 'unverified' },
          returned: { source: 'scenario', status: 'unverified' },
          effect: { status: 'unverified' },
        },
  );
}

function revisions(before: Sources, after: Sources, tests: Set<string>) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((file) =>
    before[file] === after[file]
      ? []
      : [
          {
            file,
            kind: fileRole(file, tests),
            state: !Object.hasOwn(after, file)
              ? 'removed'
              : !Object.hasOwn(before, file)
                ? 'added'
                : 'changed',
          },
        ],
  );
}
async function view(root: string, db: History, query: Selection) {
  return query.mode === 'adapter'
    ? adapterReview(root, db, query)
    : nativeReview(root, db, query.taskId, query.base, query.runId);
}

export async function makeReport(root: string, db: History, input: unknown) {
  const query = reportQuery.parse(input);
  const review = await view(root, db, query);
  const {
    current: run,
    before,
    after,
    baseline,
    projectId,
    taskId,
    accepted,
    stale,
    criteriaApproved,
  } = review;
  const complete = !!(baseline.fingerprint && run.fingerprint);
  const current = buildGraph(after);
  const origin =
    complete && baseline.fingerprint !== run.fingerprint && !isDeepStrictEqual(before, after)
      ? buildGraph(before)
      : current;
  const noBaseline = 'noBaseline' in review && review.noBaseline;
  const criteriaBase = 'criteriaBase' in review ? review.criteriaBase : baseline.kind;
  const tests = new Set([...run.tests.map((t) => t.file), ...(run.setup ?? [])]);
  const priority = new Set<string>();
  for (const change of run.criteria?.changes ?? []) {
    if (!change.file || change.kind !== 'test') continue;
    tests.add(change.file);
    if (baseline.kind !== 'previous') priority.add(change.file);
  }
  const changedFiles = complete
    ? revisions(before, after, tests).sort(
        (a, b) => Number(priority.has(b.file)) - Number(priority.has(a.file)),
      )
    : [];
  // Use the full graphs. Zooming the map or switching its focus must not
  // change which files the reviewer starts with. Criteria always refer to the
  // accepted version (or HEAD), never to an arbitrary previous run.
  const replay = 'replay' in run ? run.replay : undefined;
  const summary = complete
    ? reviewTopics({
        before, after, origin, current, files: changedFiles, tests: run.tests,
        changes: baseline.kind === 'previous' ? [] : run.criteria?.changes ?? [],
        conflict: replay?.status === 'failed' && run.status === 'passed',
      })
    : { topics: [], stats: null };
  const failed = summary.topics.find(topic => topic.kind === 'failed');
  if (failed?.focus) priority.add(failed.focus.file);
  // Without a source diff, start at the discovered test module
  // so its direct imports are still explorable without inventing a change.
  const testFile = run.tests[0]?.file ?? run.plan?.testFile;
  const seed =
    query.focus ??
    (origin === current
      ? current.nodes.find((n) => n.kind === 'module' && n.file === testFile)?.id
      : undefined);
  const graph = impact(origin, current, { ...query, focus: seed, priority });
  const limitations = new Set(graph.limitations);
  if (noBaseline) limitations.add('no_baseline');
  if ('gitBaseUnavailable' in run && run.gitBaseUnavailable) limitations.add('git_unavailable');
  if (!complete) {
    limitations.add('missing_snapshot');
    graph.incomplete = true;
  }
  const rows = observations('observations' in run ? run.observations : []);
  if (!rows.length) limitations.add('no_observer');
  if (stale) limitations.add('stale');
  if (run.criteria?.incomplete) limitations.add('incomplete_criteria');
  const plan = run.plan;
  const proposed = connections(current, plan);
  const issue = run.criteria?.changes.find((c) => c.file);
  const explanation = stale
    ? 'Этот отчёт не подтверждает текущее состояние проекта.'
    : replay?.status === 'failed' && run.status === 'passed'
      ? 'Текущая проверка проходит. Прежняя проверка в восстановленном снимке упала.'
      : run.criteria?.incomplete
        ? 'Не все источники условий доступны для сравнения. Проверьте импорты и исключённые файлы.'
        : run.criteria?.changed
          ? criteriaBase === 'head'
            ? 'Условия проверки отличаются от Git HEAD. Сверьте изменения до первой приёмки.'
            : 'Изменились условия проверки. Сверьте их с исходной версией.'
          : run.status !== 'passed'
            ? 'Не все проверки пройдены. См. результаты Vitest.'
            : 'report' in run && run.report.status !== 'matched'
              ? 'Результат наблюдения расходится с планом или данных недостаточно.'
              : noBaseline
                ? 'Тесты прошли. Сохранён первый снимок, более ранней версии для сравнения нет.'
                : 'Тесты в выбранной области прошли.';
  return {
    version: 1,
    projectId,
    taskId,
    mode: query.mode,
    title: 'title' in run ? run.title : run.plan?.task,
    baseline,
    run: {
      id: run.id,
      revision: run.revision,
      created: run.created,
      duration: run.duration,
      fingerprint: run.fingerprint,
      scope: run.scope,
      stale,
      accepted,
      criteriaApproved,
      previousId: 'previousId' in run ? run.previousId : undefined,
      acceptedId: 'acceptedId' in run ? run.acceptedId : undefined,
      criteriaBase,
    },
    changedFiles,
    ...summary,
    testLinks: testLinks(summary.topics, origin, current, new Set(run.tests.map(test => test.file))),
    requirement: plan
      ? {
          source: 'plan',
          task: plan.task,
          point: plan.point,
          scenarios: plan.scenarios,
          connections: proposed,
        }
      : null,
    graph,
    criteria: run.criteria,
    replay,
    testRun: { source: 'vitest', status: run.status, tests: run.tests, issues: run.issues },
    observations: rows,
    comparison: 'report' in run ? run.report : undefined,
    explanation: {
      message: explanation,
      file: issue?.file,
      line: issue?.afterLine ?? issue?.beforeLine,
      locationReason: issue ? undefined : 'Результат теста сам по себе не указывает строку реализации.',
    },
    limitations: [...limitations],
  };
}

export async function fileDiff(root: string, db: History, input: unknown) {
  const q = selection.extend({ file: z.string().min(1) }).parse(input);
  const { before, after, current, baseline } = await view(root, db, q);
  if (!baseline.fingerprint || !current.fingerprint) throw Error('Неполный снимок');
  const file = q.file;
  if (!Object.hasOwn(before, file) && !Object.hasOwn(after, file)) throw Error('Файл недоступен в снимках');
  const old = before[file] ?? '',
    next = after[file] ?? '';
  return {
    version: 1,
    runId: current.id,
    baseline,
    file,
    before: before[file] ?? null,
    after: after[file] ?? null,
    patch:
      createTwoFilesPatch(file, file, old, next, undefined, undefined, { context: 3, timeout: 500 }) ??
      null,
  };
}
