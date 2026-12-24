export const id = () => crypto.randomUUID();
export const connect = (from, to) => ({ from, to });
export const title = (n) => (n.name === '<anonymous>' ? 'Без имени' : n.name);
export const demo = {
  title: 'Регистрация',
  source: 'accounts-api',
  sample: true,
  partial: false,
  nodes: [
    {
      id: 'route',
      name: 'register',
      file: 'routes/auth.ts',
      line: 9,
      kind: 'service',
      x: 0,
      y: 168,
      code: 'export async function register(req: Request) {\n  const data = await req.json()\n  return signup(data.email)\n}',
    },
    {
      id: 'signup',
      name: 'signup',
      file: 'services/signup.ts',
      line: 12,
      kind: 'function',
      x: 282,
      y: 168,
      code: 'export async function signup(email: string) {\n  const user = await saveUser(email)\n  await sendEmail(user.email)\n  return createSession(user.id)\n}',
    },
    {
      id: 'db',
      name: 'saveUser',
      file: 'db/users.ts',
      line: 4,
      kind: 'database',
      x: 564,
      y: 0,
      code: 'export function saveUser(email: string) {\n  return db.users.create({ data: { email } })\n}',
    },
    {
      id: 'mail',
      name: 'sendEmail',
      file: 'services/mail.ts',
      line: 21,
      kind: 'mail',
      x: 564,
      y: 168,
      code: "export function sendEmail(to: string) {\n  return mailer.send({ to, template: 'welcome' })\n}",
    },
    {
      id: 'session',
      name: 'createSession',
      file: 'auth/session.ts',
      line: 6,
      kind: 'key',
      x: 564,
      y: 336,
      code: 'export function createSession(userId: string) {\n  return sessions.create({ userId })\n}',
    },
  ],
  edges: [
    connect('route', 'signup'),
    connect('signup', 'db'),
    connect('signup', 'mail'),
    connect('signup', 'session'),
  ],
};
export const agents = [
  {
    name: 'Архитектор',
    ids: ['route', 'signup', 'mail'],
    role: 'Спроектируй взаимодействие модулей.',
    usage: [],
  },
  {
    name: 'Разработчик',
    ids: ['signup', 'db', 'session'],
    role: 'Предложи изменения реализации.',
    usage: [],
  },
  {
    name: 'Ревьюер',
    ids: ['signup', 'mail'],
    role: 'Проверь связи и предложи недостающие проверки.',
    usage: [],
  },
];
export function vacant(nodes, x, y) {
  while (nodes.some((n) => Math.abs(n.x - x) < 218 && Math.abs(n.y - y) < 118)) y += 146;
  return { x, y };
}
export const same = (a, b) => a.from === b.from && a.to === b.to;
export function additions(graph, data) {
  let nodes = graph.nodes.slice();
  const edges = graph.edges.filter((edge) => !data.removeEdges?.some((e) => same(edge, e)));
  for (const n of data.nodes) {
    if (nodes.some((o) => o.id === n.id)) throw Error('Повтор идентификатора');
    // An inserted step needs space along the replaced link. Appending it
    // below a full column would route its return arrow through adjacent cards.
    const bridge = data.removeEdges?.find(
      ({ from, to }) =>
        data.edges.some((e) => e.from === from && e.to === n.id) &&
        data.edges.some((e) => e.from === n.id && e.to === to),
    );
    const ref =
      nodes.find((o) => o.id === bridge?.from) ??
      nodes.find((o) => data.edges.some((l) => l.to === n.id && l.from === o.id)) ??
      nodes.at(-1);
    const target = nodes.find((o) => o.id === bridge?.to);
    let x = (ref?.x ?? -282) + 282,
      y = ref?.y ?? 0;
    if (ref && target && target.x > ref.x) {
      y = target.y;
      const delta = Math.max(0, ref.x + 564 - target.x);
      if (delta)
        nodes = nodes.map((o) =>
          o.x >= target.x && Math.abs(o.y - target.y) < 118 ? { ...o, x: o.x + delta } : o,
        );
    }
    nodes.push({ ...n, ...vacant([...nodes, ...(graph.notes ?? [])], x, y) });
  }
  if (nodes.some((o) => Math.abs(o.x) >= 100000 || Math.abs(o.y) >= 100000))
    throw Error('Переместите объекты ближе к центру.');
  const ids = new Set(nodes.map((n) => n.id));
  for (const e of data.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) throw Error('Предложение ссылается на отсутствующий узел.');
    if (!edges.some((l) => same(e, l))) edges.push(e);
  }
  if (nodes.length > 60 || edges.length > 100) throw Error('Предел холста — 60 узлов и 100 связей.');
  return { ...graph, nodes, edges };
}
export const templates = [
  ['Очередь', 'enqueue', 'queue', 'queue/jobs.ts'],
  ['Кэш', 'getCached', 'database', 'cache/store.ts'],
  ['Проверка', 'validate', 'function', 'validation/check.ts'],
];
export function insert(graph, edge, index) {
  if (!edge) throw Error('Включите два связанных узла в контекст.');
  const left = graph.nodes.find((n) => n.id === edge.from),
    right = graph.nodes.find((n) => n.id === edge.to);
  if (!left || !right || !graph.edges.some((e) => same(e, edge)))
    throw Error('Выберите существующую связь на схеме.');
  const [label, name, kind, file] = templates[index];
  const key = id();
  const next = additions(graph, {
    nodes: [{ id: key, name, file, kind }],
    edges: [connect(left.id, key), connect(key, right.id)],
    removeEdges: [edge],
  });
  return {
    graph: next,
    message:
      label + ' между ' + title(left) + ' и ' + title(right) + '. Прямой вызов будет удалён из плана.',
  };
}
const pair = (n) => JSON.stringify([n.file, n.kind === 'module' ? null : n.name]);
export function compare(plan, base) {
  const index = (g) => new Map(g.nodes.map((n) => [n.id, n]));
  const p = index(plan),
    b = index(base);
  function signature(m, e) {
    return JSON.stringify([pair(m.get(e.from)), pair(m.get(e.to))]);
  }
  const expected = new Set(plan.edges.map((e) => signature(p, e)));
  const actual = new Set(base.edges.map((e) => signature(b, e)));
  const entry = (m, e, state) => ({ from: m.get(e.from), to: m.get(e.to), state });
  const ambiguous = (m, n) => [...m.values()].filter((o) => pair(o) === pair(n)).length !== 1;
  return [
    ...plan.edges.map((e) =>
      entry(
        p,
        e,
        [e.from, e.to].some((k) => ambiguous(p, p.get(k)) || ambiguous(b, p.get(k)))
          ? 'unknown'
          : actual.has(signature(p, e))
            ? 'matched'
            : base.partial
              ? 'unknown'
              : 'missing',
      ),
    ),
    ...base.edges.filter((e) => !expected.has(signature(b, e))).map((e) => entry(b, e, 'extra')),
  ];
}

export function restore(raw) {
  if (
    raw?.format !== 'trace-studio-v1' ||
    !Array.isArray(raw.nodes) ||
    !Array.isArray(raw.edges) ||
    raw.nodes.length > 60 ||
    raw.edges.length > 100
  )
    throw Error('Неверный формат холста.');
  const ids = new Map();
  const str = (s, max = 512) => {
    if (typeof s !== 'string' || s.length > max) throw Error('Проверьте поля холста.');
    return s;
  };
  const nodes = raw.nodes.map((n) => {
    if (
      !['service', 'function', 'database', 'mail', 'key', 'queue', 'test', 'module'].includes(n.kind) ||
      ids.has(n.id) ||
      ![n.x, n.y].every((x) => Number.isFinite(x) && Math.abs(x) < 100000)
    )
      throw Error('Проверьте типы и координаты узлов.');
    ids.set(str(n.id, 1024), id());
    return {
      id: ids.get(n.id),
      kind: n.kind,
      name: str(n.name),
      file: str(n.file),
      x: n.x,
      y: n.y,
      line: Number.isSafeInteger(n.line) && n.line > 0 ? n.line : undefined,
      code: str(n.code ?? '', 3000000),
    };
  });
  const edges = [];
  for (const e of raw.edges) {
    const edge = connect(ids.get(e.from), ids.get(e.to));
    if (!edge.from || !edge.to || edge.from === edge.to || edges.some((l) => same(l, edge)))
      throw Error('Проверьте связи холста.');
    edges.push(edge);
  }
  const notes = raw.notes ?? [];
  if (!Array.isArray(notes) || notes.length > 60) throw Error('Проверьте заметки.');
  return {
    source: str(raw.source),
    title: str(raw.title),
    nodes,
    edges,
    partial: true,
    notes: notes.map((n) => {
      if (![n.x, n.y].every((x) => Number.isFinite(x) && Math.abs(x) < 100000) || !str(n.text, 500).trim())
        throw Error('Проверьте заметку.');
      return { id: id(), x: n.x, y: n.y, text: n.text };
    }),
  };
}
