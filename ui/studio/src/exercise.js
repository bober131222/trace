import { fromReport } from './trace';

const value = new URLSearchParams(location.search).get('exercise');
export const exercise = import.meta.env.MODE === 'showcase' && /^[0-3]$/.test(value) ? Number(value) : null;
export const reviewLink = import.meta.env.MODE === 'showcase' ? '?exercise=' + (exercise ?? 2) : './';
export const stages = ['Исходный тест', 'Ошибка на границе', 'Тест изменён', 'Исправление'];

export async function paymentMap() {
  const fixture = import.meta.glob('../../../.trace/showcase-data.json', {
    query: '?raw',
    import: 'default',
  });
  const load = fixture['../../../.trace/showcase-data.json'];
  if (!load) throw Error('Снимок упражнения недоступен. Обновите страницу.');
  const { report, files, architecture } = JSON.parse(await load())[exercise];
  const sources = Object.fromEntries(Object.entries(files).map(([name, diff]) => [name, diff.after]));
  const graph = fromReport({ ...report, graph: architecture });
  const plan = {
    ...graph,
    source: 'cashback-service',
    title: stages[exercise],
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
  return { plan, base: { ...plan, files: sources, callSites, exampleIndex: exercise } };
}
