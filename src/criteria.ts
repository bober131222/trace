import { createHash } from 'node:crypto';
import { diffArrays } from 'diff';
import ts from 'typescript';
import { expectationSources } from './expectations.js';

export type Evidence = {
  setup?: string[];
  files: Record<string, string>;
  paths?: string[];
  scope: string | null;
  tests: { file: string; name: string; project?: string; status: string }[];
  plan?: unknown;
};

type Role = 'test' | 'adapter' | 'config' | 'implementation';
export type CriteriaChange = {
  kind: Exclude<Role, 'implementation'> | 'scope' | 'inventory' | 'plan';
  file?: string;
  before: string | null;
  after: string | null;
  beforeLine?: number;
  afterLine?: number;
  reason: string;
  possibleWeakening: boolean;
  // A test file edit alone does not establish that an assertion disappeared.
  assertionRemoved?: true;
};

export function fileRole(path: string, testFiles: Set<string>): Role {
  if (/(^|\/)trace-adapter\//.test(path)) return 'adapter';
  if (testFiles.has(path) || /\.snap$/i.test(path)) return 'test';
  const base = path.split('/').at(-1)!;
  if (
    /^(?:vitest\.(?:config|workspace|setup)|vite\.config|setupTests)(?:\.[\w-]+)*\.[cm]?[jt]sx?$/i.test(
      base,
    ) ||
    /^(?:tsconfig(?:\.[\w-]+)*\.jsonc?|package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock)$/i.test(
      base,
    )
  )
    return 'config';
  if (
    /(^|\/)(?:__tests__|__snapshots__|tests?)\//i.test(path) ||
    /(?:^|\.)(?:test|spec)(?:\.[\w-]+)*\.[cm]?[jt]sx?$/i.test(base)
  )
    return 'test';
  return 'implementation';
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((key) => [key, v[key]]),
    );
  });
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Mark = { key: string; text: string; line: number; restricted?: boolean };

// AST shape keeps automatic semicolon insertion meaningful. Trivia, literal
// quote style and optional final punctuation do not identify a new criterion.
function syntax(node: ts.Node, source: ts.SourceFile): string {
  const tokens: (number | string)[] = [];
  function visit(n: ts.Node) {
    if (ts.isJSDoc(n) || n.kind === ts.SyntaxKind.SemicolonToken) return;
    tokens.push(n.kind);
    const children = n.getChildren(source);
    if (!children.length) tokens.push(ts.isStringLiteral(n) ? n.text : n.getText(source));
    else
      children.forEach((child, i) => {
        if (
          n.kind === ts.SyntaxKind.SyntaxList &&
          i === children.length - 1 &&
          child.kind === ts.SyntaxKind.CommaToken &&
          i > 0 &&
          !ts.isOmittedExpression(children[i - 1])
        )
          return;
        visit(child);
      });
    tokens.push(-1);
  }
  visit(node);
  return hash(JSON.stringify(tokens));
}

function inspect(file: string, text: string) {
  const assertions: Mark[] = [];
  const declarations: Mark[] = [];
  if (/\.json$/i.test(file)) {
    try {
      return { id: hash(canonical(JSON.parse(text))), text, assertions, declarations };
    } catch {
      /* Malformed JSON still participates in the comparison. */
    }
  }
  if (!/\.[cm]?[jt]sx?$/i.test(file)) return { id: hash(text), text, assertions, declarations };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source).replace(/\s/g, '');
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      if (/^(?:expect|assert)(?:\.|$)/.test(callee)) {
        let outer: ts.Node = node;
        while (
          (ts.isPropertyAccessExpression(outer.parent) || ts.isCallExpression(outer.parent)) &&
          outer.parent.expression === outer
        )
          outer = outer.parent;
        assertions.push({ key: syntax(outer, source), text: outer.getText(source), line });
      }
      if (/^(?:test|it|describe|suite)(?:\.\w+)*$/.test(callee)) {
        const name = node.arguments[0];
        declarations.push({
          key: canonical([callee, name && syntax(name, source)]),
          text: node.getText(source).split('\n')[0],
          line,
          restricted: /\.(?:skip|skipIf|runIf|only|todo|fails)(?:\.|$)/.test(callee),
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const directives = text.match(/^\s*\/\/\s*@(?:vitest|jest)-environment[^\n]*/gm) ?? [];
  return { id: hash(canonical([syntax(source, source), directives])), text, assertions, declarations };
}

export function expectationInputs(files: Evidence['files'], discovered: Set<string>, checkOverlap = false) {
  return expectationSources(
    files,
    Object.keys(files).filter((file) => fileRole(file, discovered) === 'test'),
    checkOverlap,
  );
}

function prepare(input: Evidence) {
  const discovered = new Set([...input.tests.map((t) => t.file), ...(input.setup ?? [])]);
  if (
    input.plan &&
    typeof input.plan === 'object' &&
    'testFile' in input.plan &&
    typeof input.plan.testFile === 'string'
  )
    discovered.add(input.plan.testFile);
  const inputs = expectationInputs(input.files, discovered);
  const files = new Map<string, ReturnType<typeof inspect> & { kind: Exclude<Role, 'implementation'> }>();
  for (const file of Object.keys(input.files).sort()) {
    const role = fileRole(file, discovered);
    const kind = role === 'implementation' && inputs.expected.has(file) ? 'test' : role;
    if (kind !== 'implementation') files.set(file, { kind, ...inspect(file, input.files[file]) });
  }
  const unseen = (file: string) => input.paths !== undefined && !Object.hasOwn(input.files, file);
  const incomplete =
    inputs.incomplete ||
    [...discovered].some(unseen) ||
    !!input.paths?.some((file) => unseen(file) && fileRole(file, discovered) !== 'implementation');
  // Multiple projects and parameterized cases may share a full test name.
  const inventory = new Map<string, string[]>();
  for (const { file, name, project, status } of input.tests) {
    const key = canonical([project ?? '', file, name]);
    const states = inventory.get(key) ?? [];
    states.push(status === 'skipped' || status === 'todo' ? status : 'active');
    inventory.set(key, states);
  }
  for (const states of inventory.values()) states.sort();
  const plan = input.plan === undefined ? null : canonical(input.plan);
  const id = hash(
    canonical([
      input.scope,
      plan,
      Object.fromEntries(inventory),
      [...files].map(([file, v]) => [file, v.kind, v.id]),
      incomplete,
    ]),
  );
  const scope =
    input.scope && input.paths?.includes(input.scope) && unseen(input.scope)
      ? 'Недоступный путь'
      : input.scope;
  return { id, files, inventory, plan, incomplete, scope, expected: inputs.expected, samples: inputs.samples };
}

// Pair only removed/inserted spans. Inserting a stricter assertion before an
// unchanged one should not look like the old assertion was replaced.
function edits<T>(a: T[], b: T[], key: (item: T) => string, emit: (left?: T, right?: T) => void) {
  const chunks = diffArrays(a.map(key), b.map(key), { maxEditLength: 512 });
  if (!chunks) return;
  // LCS represents a moved statement as a deletion and insertion. Cancel
  // equal occurrences across spans before pairing true replacements. Count
  // duplicates separately so deleting one of two equal checks stays visible.
  const balance = new Map<string, number>();
  for (const item of a) balance.set(key(item), (balance.get(key(item)) ?? 0) + 1);
  for (const item of b) balance.set(key(item), (balance.get(key(item)) ?? 0) - 1);
  function unmatched(item: T, sign: number) {
    const id = key(item);
    const count = balance.get(id) ?? 0;
    if (count * sign <= 0) return false;
    balance.set(id, count - sign);
    return true;
  }
  let left = 0,
    right = 0;
  for (let i = 0; i < chunks.length; i++) {
    const part = chunks[i];
    if (!part.added && !part.removed) {
      left += part.count;
      right += part.count;
      continue;
    }
    const removed = part.removed ? part.count : 0;
    const added = part.added ? part.count : chunks[i + 1]?.added ? chunks[++i].count : 0;
    const old = a.slice(left, left + removed).filter(item => unmatched(item, 1));
    const next = b.slice(right, right + added).filter(item => unmatched(item, -1));
    for (let j = 0; j < Math.max(old.length, next.length); j++) emit(old[j], next[j]);
    left += removed;
    right += added;
  }
}

function excerpt(before: string | null, after: string | null) {
  const left = before?.split(/\r?\n/) ?? [];
  const right = after?.split(/\r?\n/) ?? [];
  let i = 0;
  while (i < left.length && left[i] === right[i]) i++;
  let column = 0;
  while (left[i]?.[column] !== undefined && left[i][column] === right[i]?.[column]) column++;
  const line = (s?: string) => s?.slice(Math.max(0, column - 100), column + 150) ?? null;
  return {
    before: line(left[i]),
    after: line(right[i]),
    beforeLine: i < left.length ? i + 1 : undefined,
    afterLine: i < right.length ? i + 1 : undefined,
  };
}

export function compareCriteria(before: Evidence, after: Evidence) {
  const a = prepare(before),
    b = prepare(after);
  const changes: CriteriaChange[] = [];
  if (before.scope !== after.scope)
    changes.push({
      kind: 'scope',
      before: a.scope,
      after: b.scope,
      reason: 'Изменилась область запуска',
      possibleWeakening: after.scope !== null && !before.scope?.startsWith(after.scope + '/'),
    });
  if (a.plan !== b.plan) {
    const { before: left, after: right } = excerpt(a.plan, b.plan);
    changes.push({
      kind: 'plan',
      before: left,
      after: right,
      reason: 'Изменились условия плана',
      possibleWeakening: a.plan !== null,
    });
  }
  for (const key of new Set([...a.inventory.keys(), ...b.inventory.keys()])) {
    const [project, file, name] = JSON.parse(key);
    const describe = (state?: string) => {
      if (!state) return null;
      if (!a.files.has(file) && !b.files.has(file)) return 'Недоступный тест';
      return [project, file, name, state].filter(Boolean).join(' · ');
    };
    const old = a.inventory.get(key) ?? [],
      next = b.inventory.get(key) ?? [];
    for (let i = 0; i < Math.max(old.length, next.length); i++) {
      if (old[i] === next[i]) continue;
      changes.push({
        kind: 'inventory',
        before: describe(old[i]),
        after: describe(next[i]),
        reason: 'Изменился состав проверок',
        possibleWeakening: next[i] !== 'active',
      });
    }
  }
  for (const file of new Set([...a.files.keys(), ...b.files.keys()])) {
    const old = a.files.get(file),
      next = b.files.get(file);
    if (old?.id === next?.id) continue;
    const kind = (next ?? old)!.kind;
    if (a.expected.has(file) || b.expected.has(file)) {
      // Changing the test may drop a dependency without changing the file.
      // Keep the edit attached to the test in that case.
      if (before.files[file] === after.files[file]) continue;
      changes.push({
        kind,
        file,
        ...excerpt(before.files[file] ?? null, after.files[file] ?? null),
        reason: a.samples.has(file) || b.samples.has(file)
          ? 'Изменились входные данные теста'
          : 'Изменился источник ожидаемого значения',
        possibleWeakening: !!old,
      });
      continue;
    }
    const count = changes.length;
    if (kind === 'test') {
      for (const group of ['assertions', 'declarations'] as const) {
        edits(
          old?.[group] ?? [],
          next?.[group] ?? [],
          (m) => m.key,
          (x, y) => {
            changes.push({
              kind,
              file,
              ...(group === 'assertions' && x && !y ? { assertionRemoved: true as const } : {}),
              before: x?.text ?? null,
              after: y?.text ?? null,
              beforeLine: x?.line,
              afterLine: y?.line,
              reason:
                group === 'assertions' ? 'Изменилось проверяемое условие' : 'Изменилось объявление теста',
              possibleWeakening: group === 'assertions' ? !!x : !y || !!y.restricted,
            });
          },
        );
      }
    }
    if (changes.length === count)
      changes.push({
        kind,
        file,
        ...excerpt(old?.text ?? null, next?.text ?? null),
        reason: 'Изменился исходный файл',
        possibleWeakening: !next,
      });
  }
  return {
    changed: a.id !== b.id,
    changes,
    beforeId: a.id,
    afterId: b.id,
    incomplete: a.incomplete || b.incomplete,
  };
}
