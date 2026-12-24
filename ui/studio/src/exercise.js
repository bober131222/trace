import { fromReport } from './trace';

const params = new URLSearchParams(location.search);
const value = params.get('exercise');
export const exercise = import.meta.env.MODE === 'showcase' && /^(?:[0-9]|1[01])$/.test(value) ? Number(value) : null;
export const comparePrevious = (exercise === 2 || exercise === 3 || exercise === 10 || exercise === 11) && params.get('base') === 'previous';
const local = new URLSearchParams({ view: 'map', task: params.get('task') || 'default' });
if (params.get('base') === 'previous') local.set('base', 'previous');
if (params.get('adapter')) local.set('adapter', params.get('adapter'));
export const localReviewLink = '?' + local;
export const reviewLink = import.meta.env.MODE === 'showcase'
  ? '?exercise=' + (exercise ?? 2) + (comparePrevious ? '&base=previous' : '')
  : params.has('task') ? localReviewLink : './';
export const stages = ['Исходный тест', 'Ошибка на границе', 'Тест изменён', 'Исправление'];

export async function reviewSnapshot() {
  const fixture = import.meta.glob('../../../.trace/showcase-data.json', {
    query: '?raw',
    import: 'default',
  });
  const load = fixture['../../../.trace/showcase-data.json'];
  const snapshot = load && JSON.parse(await load())[exercise];
  if (!snapshot) throw Error('Снимок ревью недоступен. Обновите страницу.');
  return snapshot;
}

export async function reviewMap() {
  const { project, version, report, files, architecture } = await reviewSnapshot();
  const sources = Object.fromEntries(
    Object.entries(files).filter(([, diff]) => diff.after != null).map(([name, diff]) => [name, diff.after]),
  );
  const graph = fromReport({ ...report, graph: architecture });
  function testLabel(node) {
    const tests = report.testRun.tests.filter(t => t.file === node.file);
    if (tests.length === 1) return tests[0].name;
    const line = sources[node.file].split('\n')[node.line - 1];
    const label = /(?:test|it)\(\s*['"]([^'"]+)['"]/.exec(line)?.[1];
    return tests.find(t => t.name === label)?.name ?? node.file + ' · ' + node.line;
  }
  const plan = {
    ...graph,
    source: project,
    title: stages[exercise] ?? report.title,
    nodes: graph.nodes.map((n) => ({
      ...n,
      ...(n.kind === 'test' &&
        n.name === '<anonymous>' && {
          testLabel: testLabel(n),
        }),
      code: sources[n.file]
        .split('\n')
        .slice(n.line - 1, n.end)
        .join('\n'),
    })),
  };
  const callSites = {};
  for (const e of architecture.edges) {
    if (e.resolution === 'resolved' && e.kind === 'call' && e.state !== 'removed')
      callSites[e.from + '>' + e.to] = e.line;
  }
  // The original four boards predate project-specific versions. Keep their saved drafts.
  const projectId = project === 'cashback-service' ? 'payment-' + exercise : 'review-' + project + '-' + version;
  const snapshot = { projectId: report.projectId, fingerprint: report.run.fingerprint };
  return { projectId, reviewSnapshot: snapshot, plan, base: { ...plan, files: sources, callSites, exampleIndex: version - 1 } };
}
