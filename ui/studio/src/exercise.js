import { fromReport } from './trace';

const params = new URLSearchParams(location.search);
const value = params.get('exercise');
export const exercise = import.meta.env.MODE === 'showcase' && /^[0-7]$/.test(value) ? Number(value) : null;
export const comparePrevious = (exercise === 2 || exercise === 3) && params.get('base') === 'previous';
export const reviewLink = import.meta.env.MODE === 'showcase'
  ? '?exercise=' + (exercise ?? 2) + (comparePrevious ? '&base=previous' : '')
  : './';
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
  const plan = {
    ...graph,
    source: project,
    title: stages[exercise] ?? report.title,
    nodes: graph.nodes.map((n) => ({
      ...n,
      ...(n.kind === 'test' &&
        n.name === '<anonymous>' && {
          testLabel: report.testRun.tests.find((t) => t.file === n.file)?.name,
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
  return { projectId, plan, base: { ...plan, files: sources, callSites, exampleIndex: version - 1 } };
}
