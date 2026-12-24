import { createHash } from 'node:crypto';
import { diffLines } from 'diff';
import ts from 'typescript';
import type { CriteriaChange, Evidence } from './criteria.js';
import type { Graph, GraphNode } from './graph.js';
import { script } from './project-paths.js';

export type ReviewTopic = {
  title: string;
  headline: string;
  detail: string;
  check: string;
  kind: 'failed' | 'criteria' | 'module' | 'test' | 'other';
  steps: { label: string; value: string }[];
  files: string[];
  testLine?: number;
  focus?: { file: string; line: number; name?: string; before?: boolean };
};

const unique = (values: string[]) => [...new Set(values)];
const basename = (file: string) => file.split('/').at(-1)!;
const short = (s: string) => s.length > 80 ? s.slice(0, 77) + '…' : s;
const groups = {
  module: ['Код', 'Пройдите один и тот же сценарий до и после правки. Изменился ли результат?'],
  test: ['Тесты', 'Сравните, какие данные подают на вход и какой ответ ждут. Не исчез ли случай, который раньше проверяли?'],
  docs: ['Документация', 'Выполните обновлённые команды с нуля. Получится ли результат, который обещает инструкция?'],
  config: ['Конфигурация', 'Проверьте установку зависимостей и запуск в чистой папке. Не понадобились ли новые настройки?'],
  styles: ['Стили', 'Откройте страницу на телефоне. Видны ли подписи и можно ли нажать каждую кнопку?'],
} as const;

function group(file: string) {
  if (/^(?:docs?\/)|\.(?:mdx?|rst)$/i.test(file)) return 'docs';
  if (/\.(?:css|scss|less|sass)$/i.test(file)) return 'styles';
  if (/(?:^|\/)(?:e2e|__tests__|tests?)\/|\.(?:spec|test)\.|\.snap$/i.test(file)) return 'test';
  if (/(?:^|\/)(?:package(-lock)?\.json|tsconfig.*\.json)|\.config\.|\.(?:yml|yaml|lock)$/i.test(file)) return 'config';
  return 'module';
}

// Every file is reachable, including non-code paths in an imported Git diff.
// Don't create thousands of single-file topics for generated package trees.
export function moduleTopics(files: string[]): ReviewTopic[] {
  const buckets = new Map<string, ReviewTopic>();
  for (const file of unique(files)) {
    const role = group(file);
    const [label, check] = groups[role];
    const parts = file.split('/').slice(0, -1);
    const path = parts.slice(0, /^(src|ui|lib|apps|packages)$/.test(parts[0]) ? 2 : 1).join('/');
    const key = role === 'module' && path ? label + ' · ' + path : label;
    const title = buckets.has(key) || buckets.size < 10 ? key : label;
    if (!buckets.has(title)) buckets.set(title, {
      title, check, headline: '', detail: '',
      kind: role === 'module' || role === 'test' ? role : 'other',
      steps: [], files: [],
    });
    buckets.get(title)!.files.push(file);
  }
  for (const topic of buckets.values()) {
    const list = topic.files;
    topic.headline = list.length === 1 ? 'Правки в ' + basename(list[0]) : topic.title + ' · файлов в группе ' + list.length;
    topic.detail = list.length === 1
      ? (topic.kind === 'test' ? 'Проверьте, как изменился сценарий теста.' : 'Сверьте изменённые строки с задачей.')
      : 'В одной группе собраны файлы со схожими путями или назначением.';
    topic.steps = list.slice(0, 3).map((file, i) => ({ label: 'Файл ' + (i + 1), value: basename(file) }));
  }
  return [...buckets.values()];
}

type Sources = Record<string, string>;
type Input = {
  before: Sources;
  after: Sources;
  files: { file: string; kind: string; state: string }[];
  origin: Graph;
  current: Graph;
  tests: Evidence['tests'];
  changes: CriteriaChange[];
  conflict: boolean;
};

type Range = { start: number; end: number; before: boolean };

// Keep only line positions. Don't attach raw source, exception output or
// arbitrarily large patches to every report. A budget miss is not a zero.
function positions({ before, after, files }: Input) {
  const ranges = new Map<string, Range[]>();
  const replacements = new Map<string, string[]>();
  const stats = { added: 0, removed: 0 };
  const deadline = Date.now() + 450;
  for (const { file, kind, state } of files) {
    const remaining = deadline - Date.now();
    const parts = remaining > 0 && diffLines(before[file] ?? '', after[file] ?? '', {
      timeout: remaining, maxEditLength: 4000,
    });
    if (!parts) return { ranges, stats: null, replacements };
    // Only collapse a single short, consecutive replacement. Hash the exact
    // removed/added lines without their unchanged surroundings. A comparison
    // might be a separate behaviour change even in otherwise identical edits.
    if (kind === 'implementation' && state === 'changed' && script.test(file) && group(file) === 'module') {
      const i = parts.findIndex(p => p.removed || p.added);
      const a = parts[i], b = parts[i + 1];
      if (a?.removed && b?.added && !parts.slice(i + 2).some(p => p.added || p.removed) &&
          a.count <= 4 && b.count <= 4 && a.value.length + b.value.length <= 512 &&
          !/[<>]|[!=]=/.test(a.value + b.value)) {
        const key = createHash('sha256').update(JSON.stringify([a.value, b.value])).digest('hex');
        if (!replacements.has(key)) replacements.set(key, []);
        replacements.get(key)!.push(file);
      }
    }
    const hunks: Range[] = [];
    let left = 1, right = 1;
    for (const part of parts) {
      if (part.added || part.removed) {
        const start = part.removed ? left : right;
        hunks.push({ start, end: start + part.count - 1, before: part.removed });
        if (part.added) stats.added += part.count;
        else stats.removed += part.count;
      }
      if (!part.added) left += part.count;
      if (!part.removed) right += part.count;
    }
    ranges.set(file, hunks);
  }
  return { ranges, stats, replacements };
}

// Only follow the callback whose literal title matches the failed case. A
// generated title or duplicate callback must not borrow a sibling's calls.
function testLocation(source: string, test: Evidence['tests'][number], graph: Graph) {
  const ast = ts.createSourceFile(test.file, source, ts.ScriptTarget.Latest);
  const hits: { start: number; end: number }[] = [];
  const line = (offset: number) => ast.getLineAndCharacterOfPosition(offset).line + 1;
  function visit(node: ts.Node, suites: string[]) {
    // Don't infer names from the suffix of a parameterized or custom suite.
    // Descend into callbacks only when the entire parent title is known.
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        /^(it|test|describe|suite)$/.test(node.expression.text)) {
      const title = node.arguments[0], fn = node.arguments.at(-1);
      if (title && ts.isStringLiteralLike(title) && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const path = [...suites, title.text];
        if (/^(describe|suite)$/.test(node.expression.text)) visit(fn.body, path);
        else if (test.name === path.join(' > ')) {
          hits.push({ start: line(fn.getStart(ast)), end: line(fn.end - 1) });
        }
      }
      return;
    }
    ts.forEachChild(node, child => visit(child, suites));
  }
  visit(ast, []);
  if (hits.length !== 1) return {};
  const { start, end } = hits[0];
  const callbacks = graph.nodes.filter(n => n.kind === 'function' && n.file === test.file &&
    n.start === start && n.end === end);
  return { line: start, callback: callbacks.length === 1 ? callbacks[0] : undefined };
}

// Multi-hop static paths are candidates only. Preserve ties rather than using
// graph traversal order to pick an arbitrary cause.
function nearest(start: GraphNode, graph: Graph, edited: Set<string>) {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const calls = new Map<string, GraphNode[]>();
  for (const e of graph.edges) {
    if (e.kind !== 'call' || e.resolution !== 'resolved' || !e.to) continue;
    const to = nodes.get(e.to);
    if (!to) continue;
    if (!calls.has(e.from)) calls.set(e.from, []);
    calls.get(e.from)!.push(to);
  }
  const seen = new Set([start.id]);
  let layer = [start];
  const parent = new Map<string, GraphNode>();
  for (let depth = 1; layer.length && depth <= 8; depth++) {
    const next: GraphNode[] = [];
    for (const from of layer) {
      for (const to of calls.get(from.id) ?? []) {
        if (seen.has(to.id)) continue;
        seen.add(to.id);
        parent.set(to.id, from);
        next.push(to);
      }
    }
    const matches = next.filter(node => edited.has(node.id));
    if (matches.length) return { matches, parent: parent.get(matches[0].id) };
    layer = next;
  }
  return { matches: [] };
}

function location(node: GraphNode, previous: GraphNode | undefined, changes: Range[] = []) {
  for (const before of [false, true]) {
    const side = before ? previous : node;
    if (!side) continue;
    const range = changes.find(r => r.before === before && r.end >= side.start && r.start <= side.end);
    if (range) return { file: node.file, line: Math.max(range.start, side.start), before, name: node.name };
  }
  return { file: node.file, line: node.start, name: node.name };
}

function fileFocus(file: string, ranges: Map<string, Range[]>) {
  const parts = ranges.get(file);
  const range = parts?.find(r => !r.before) ?? parts?.[0];
  return { file, line: range?.start ?? 0, before: range?.before };
}

// Report the written comparison, never a runtime value or inferred business
// rule. Accept only paired, direct numeric guards on the same identifier.
type Guard = { variable: string; op: string; value: string; condition: string };
function guards(source: string, file: string) {
  const hits = new Map<string, Guard | null>();
  const digests = new Map<ts.Node, string>();
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function visit(n: ts.Node) {
    if (ts.isBinaryExpression(n) && (ts.isReturnStatement(n.parent) || ts.isIfStatement(n.parent) ||
        ts.isArrowFunction(n.parent) || (ts.isConditionalExpression(n.parent) && n.parent.condition === n)) &&
        ts.isIdentifier(n.left) && ts.isNumericLiteral(n.right)) {
      const line = ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1;
      if (ast.getLineAndCharacterOfPosition(n.end - 1).line + 1 !== line) return;
      let owner: ts.Node | undefined = ts.findAncestor(n, ts.isFunctionLike);
      if (!owner) return;
      if ((ts.isFunctionExpression(owner) || ts.isArrowFunction(owner)) &&
          (ts.isVariableDeclaration(owner.parent) || ts.isPropertyAssignment(owner.parent) ||
            ts.isPropertyDeclaration(owner.parent))) owner = owner.parent;
      const op = n.operatorToken.getText(ast), value = n.right.getText(ast);
      if (/^(?:>|<)=?$/.test(op) && /^\d{1,7}(?:\.\d{1,2})?$/.test(value)) {
        // A single changed line can contain several declarations or a
        // nested callback. Match the exact owning declaration from the graph.
        if (!digests.has(owner)) digests.set(owner, createHash('sha256').update(owner.getText(ast)).digest('hex'));
        const key = line + ':' + digests.get(owner);
        const condition = op.replace('>=', '≥').replace('<=', '≤') + ' ' + value;
        hits.set(key, hits.has(key) ? null : { variable: n.left.text, op, value, condition });
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(ast);
  return hits;
}

// Parse each candidate file once per side, even for large modules. Skip
// expensive optional hints rather than slowing down the whole report.
function boundaryReader(input: Input, ranges: Map<string, Range[]>) {
  const cache = new Map<string, ReturnType<typeof guards>>();
  let budget = 2_000_000;
  function read(node: GraphNode, before: boolean) {
    const relevant = ranges.get(node.file)?.filter(r =>
      r.before === before && r.end >= node.start && r.start <= node.end);
    if (relevant?.length !== 1 || relevant[0].start !== relevant[0].end) return;
    const key = (before ? 'old:' : 'new:') + node.file;
    if (!cache.has(key)) {
      const source = (before ? input.before : input.after)[node.file];
      if (source.length > budget) return;
      budget -= source.length;
      cache.set(key, /[<>]=?\s*\d/.test(source) ? guards(source, node.file) : new Map());
    }
    return cache.get(key)!.get(relevant[0].start + ':' + node.digest);
  }
  return (node: GraphNode, old: GraphNode | undefined) => {
    if (!old || node.name.includes('<')) return;
    const a = read(old, true), b = a && read(node, false);
    if (!a || !b || a.variable !== b.variable || a.condition === b.condition) return;
    const equality = a.value === b.value && a.op[0] === b.op[0];
    const detail = equality
      ? 'Если значение равно ' + b.value + ', условие ' +
        (b.op.endsWith('=') ? 'теперь выполняется.' : 'больше не выполняется.')
      : 'Изменилось сравнение с числом. От этого может зависеть результат функции.';
    const targets = unique([a.value, b.value]).join(' и ');
    return {
      headline: 'Условие в ' + node.name + '() изменилось с ' + a.condition + ' на ' + b.condition,
      detail, check: 'Сверьте результат для ' + targets + ', а также для значений чуть ниже и выше.',
      steps: [{ label: 'Было', value: a.condition }, { label: 'Стало', value: b.condition },
        { label: 'Проверить при', value: targets }],
    };
  };
}

function callerHint(graph: Graph, node: GraphNode) {
  const edge = graph.edges.find(e => e.to === node.id && e.kind === 'call' && e.resolution === 'resolved' &&
    e.from !== node.id && group(e.file) === 'module');
  const from = edge && graph.nodes.find(n => n.id === edge.from);
  if (!from) return '';
  const owner = from.kind === 'module' || from.name.includes('<') ? basename(from.file) : from.name + '()';
  return 'В коде ' + owner + ' есть вызов ' + node.name + '().';
}

export function reviewTopics(input: Input) {
  const { files, current, origin, tests, changes, after } = input;
  const { ranges, stats, replacements } = positions(input);
  const boundary = boundaryReader(input, ranges);
  const topics: ReviewTopic[] = [];
  const previous = new Map(origin.nodes.map(n => [n.id, n]));
  const revised = new Map(files.map(f => [f.file, f.kind]));
  const edited = current.nodes.filter(n => revised.get(n.file) === 'implementation' &&
    (n.kind === 'function' || n.kind === 'method') && n.digest !== previous.get(n.id)?.digest);
  const failed = tests.filter(t => t.status === 'failed' && Object.hasOwn(after, t.file));
  if (failed.length) {
    const test = failed[0];
    const pos = testLocation(after[test.file], test, current);
    const { matches, parent } = pos.callback
      ? nearest(pos.callback, current, new Set(edited.map(n => n.id))) : { matches: [] };
    const node = matches.length === 1 ? matches[0] : undefined;
    const focus = node
      ? location(node, previous.get(node.id), ranges.get(node.file))
      : { file: test.file, line: pos.line ?? 0 };
    const steps = [{ label: 'Упал тест', value: short(test.name) }];
    if (node && parent && parent.id !== pos.callback?.id)
      steps.push({ label: 'Вызывает', value: parent.name + '()' });
    if (node) steps.push({ label: 'Изменена функция', value: node.name + '()' });
    else if (matches.length) steps.push({ label: 'Кандидатов', value: String(matches.length) });
    const guard = node && boundary(node, previous.get(node.id));
    topics.push({
      title: 'Падение теста', kind: 'failed', focus, steps, testLine: pos.line,
      headline: node
        ? guard?.headline ?? 'Проверьте изменение в ' + node.name + '()'
        : 'Не прошёл тест «' + short(test.name) + '»',
      detail: node
        ? (guard ? guard.detail + ' ' : '') +
          'Это ближайшая изменённая функция на пути от теста. Связь в коде сама по себе не доказывает причину сбоя.'
        : matches.length
          ? 'На одинаковом расстоянии несколько изменённых функций. Сначала сверьте условие теста, затем проверьте каждый путь.'
          : 'Не удалось однозначно связать тест с правкой. Начните со сценария и входных данных.',
      check: guard?.check ?? 'Сверьте ожидаемый результат с фактическим в локальном Vitest. Значение результата не записано в отчёте.',
      files: unique([test.file, ...matches.map(n => n.file), ...failed.map(t => t.file)]),
    });
  }

  if (changes.length) {
    const issue = changes.find(c => c.file && revised.has(c.file));
    const removed = changes.some(c => c.assertionRemoved);
    const focus = issue?.file ? {
      file: issue.file, line: issue.afterLine ?? issue.beforeLine ?? 0, before: !issue.afterLine,
    } : undefined;
    topics.push({
      title: 'Условия проверки', kind: 'criteria', focus,
      headline: input.conflict ? 'Текущие тесты прошли, а прежние упали в копии проекта'
        : removed ? 'Из теста удалили проверку' : (issue ?? changes[0]).reason,
      detail: 'Изменений в условиях проверки — ' + changes.length + '. Сверьте их с исходными требованиями.',
      check: 'Сохранились ли прежние гарантии? Согласуйте новые условия до принятия кода.',
      steps: [
        { label: 'Проверить', value: issue?.file ? basename(issue.file) : changes[0].reason },
        { label: 'Изменения', value: String(changes.length) },
        { label: 'Удалено проверок', value: String(changes.filter(c => c.assertionRemoved).length) },
      ],
      files: unique(changes.flatMap(c => c.file && revised.has(c.file) ? [c.file] : [])),
    });
  }

  const covered = new Set(topics.flatMap(t => t.files));
  const repeated: ReviewTopic[] = [];
  for (const list of [...replacements.values()].sort((a, b) => b.length - a.length)) {
    const members = list.filter(file => !covered.has(file));
    if (repeated.length >= 5) break;
    if (members.length < 3) continue;
    members.forEach(file => covered.add(file));
    repeated.push({
      title: 'Повторяющаяся правка' + (repeated.length ? ' · ' + (repeated.length + 1) : ''),
      kind: 'module', files: members,
      focus: fileFocus(members[0], ranges),
      headline: 'Одна замена в ' + members.length +
        (members.length % 10 === 1 && members.length % 100 !== 11 ? ' файле' : ' файлах'),
      detail: 'Удалённые и добавленные строки одинаковы во всей группе. Окружающий код может отличаться.',
      check: 'Разберите замену на первом файле. Затем проверьте, где такая же правка может дать другой результат.',
      steps: [],
    });
  }
  const modules = moduleTopics(files.map(f => f.file).filter(f => !covered.has(f)));
  const byFile = new Map<string, GraphNode[]>();
  for (const node of edited) {
    if (!byFile.has(node.file)) byFile.set(node.file, []);
    byFile.get(node.file)!.push(node);
  }
  const boundaries: ReviewTopic[] = [];
  const ordinary: ReviewTopic[] = [];
  for (const topic of modules) {
    const functions = topic.files.flatMap(file => byFile.get(file) ?? []).filter(n => !n.name.includes('<'));
    let highlighted = false;
    for (const node of functions) {
      const guard = boundary(node, previous.get(node.id));
      if (!guard) continue;
      boundaries.push({
        ...topic, ...guard, detail: [guard.detail, callerHint(current, node)].filter(Boolean).join(' '),
        focus: location(node, previous.get(node.id), ranges.get(node.file)),
      });
      highlighted = true;
      break;
    }
    if (highlighted) continue;
    const first = functions[0];
    topic.focus = first ? location(first, previous.get(first.id), ranges.get(first.file))
      : fileFocus(topic.files[0], ranges);
    if (first) {
      topic.headline = (previous.has(first.id) ? 'Изменена ' : 'Добавлена ') + first.name + '()' +
        (functions.length > 1 ? ' и ещё ' + (functions.length - 1) : '');
      topic.detail = callerHint(current, first) || 'Сравните, какие данные принимает ' + first.name + '() и что она возвращает после правки.';
      topic.steps = functions.slice(0, 3).map(n => ({
        label: previous.has(n.id) ? 'Изменена функция' : 'Новая функция', value: n.name + '()',
      }));
    }
    ordinary.push(topic);
  }
  return { topics: [...topics, ...boundaries, ...repeated, ...ordinary], stats };
}
