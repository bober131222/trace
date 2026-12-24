import type { ReviewTopic } from '../src/review-topics.js';
import type { Report } from './ReviewReport.js';

const key = 'trace.review.discussion';

// Only a tab-local pointer crosses this boundary. No snippets, credentials,
// old questions or test names go in the link (or the storage record).
export function discussReview(report: Report, topic: ReviewTopic): void {
  const params = new URLSearchParams({ view: 'studio' });
  const exercise = new URLSearchParams(location.search).get('exercise');
  if (exercise && /^\d+$/.test(exercise)) params.set('exercise', exercise);
  params.set('task', report.taskId);
  if (report.mode === 'adapter') params.set('adapter', report.taskId);
  if (report.baseline.kind === 'previous') params.set('base', 'previous');
  const focus = topic.focus;
  const nodes = focus && !focus.before ? report.graph.nodes.filter(n =>
    n.after && n.kind !== 'module' && n.file === focus.file &&
    (!focus.name || n.name === focus.name) && n.start <= focus.line && n.end >= focus.line,
  ) : [];
  const token = crypto.randomUUID();
  params.set('discuss', token);
  try {
    sessionStorage.setItem(key, JSON.stringify({
      token, project: report.projectId, fingerprint: report.run.fingerprint,
      id: nodes.length === 1 ? nodes[0].id : null,
    }));
  } catch {
    // The destination still opens and explains how to select a node manually.
  }
  location.assign('?' + params);
}

type Pointer = { projectId: string; fingerprint: string };
type Node = { id: string; name: string; file: string };
export function takeDiscussion(snapshot: Pointer | undefined, nodes: Node[], plan: Node[]) {
  const url = new URL(location.href);
  const token = url.searchParams.get('discuss');
  if (!token) return;
  url.searchParams.delete('discuss');
  history.replaceState(history.state, '', url.pathname + url.search);
  const missing = { warning: 'Узел из ревью недоступен на этом холсте. Выберите функцию вручную.' };
  try {
    const item = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (item?.token !== token) return missing;
    sessionStorage.removeItem(key);
    if (!snapshot?.fingerprint || item.project !== snapshot.projectId || item.fingerprint !== snapshot.fingerprint)
      return { warning: 'Снимок проекта изменился. Откройте свежий отчёт или выберите функцию вручную.' };
    const source = nodes.find(n => n.id === item.id);
    const target = source && plan.find(n =>
      n.id === source.id && n.file === source.file && n.name === source.name);
    if (!target) return missing;
    return { target: target.id };
  } catch {
    return missing;
  }
}
