import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildGraph, type Graph, type SymbolSpan } from './graph.js';
import { snapshotProject } from './project.js';

const identifier = z.string().regex(/^[\w.-]{1,1024}$/);
const label = z
  .string()
  .max(1024)
  .refine((value) => !!value.trim() && !/[\x00-\x1f]/.test(value));
const position = z.number().min(-100000).max(100000);
const positive = z.number().int().positive();
const node = z.strictObject({
  id: identifier,
  name: label,
  kind: z.enum(['service', 'function', 'database', 'mail', 'key', 'queue', 'test', 'module']),
  x: position,
  y: position,
  file: z.string().max(4096),
  line: positive.optional(),
  end: positive.optional(),
  code: z.string().optional(),
});
const note = z.strictObject({
  id: identifier,
  x: position,
  y: position,
  text: z.string().min(1).max(500),
});
const board = z
  .strictObject({
    source: label,
    title: label,
    sample: z.boolean().optional(),
    reference: z.boolean().optional(),
    partial: z.boolean().optional(),
    nodes: z.array(node).max(60),
    edges: z.array(z.strictObject({ from: identifier, to: identifier })).max(100),
    notes: z.array(note).max(60).optional(),
  })
  .refine(({ nodes, edges, notes = [] }) => {
    const ids = new Set(nodes.map((n) => n.id));
    const links = new Set(edges.map((e) => e.from + '>' + e.to));
    return (
      ids.size === nodes.length &&
      new Set([...ids, ...notes.map((n) => n.id)]).size === nodes.length + notes.length &&
      links.size === edges.length &&
      edges.every((e) => e.from !== e.to && ids.has(e.from) && ids.has(e.to))
    );
  });

const revision = z.number().int().nonnegative();
const change = z.strictObject({ projectId: z.string(), revision, plan: board });
const numberQuery = z.string().regex(/^\d+$/).transform(Number);
const readBoard = z
  .strictObject({
    revision: numberQuery.pipe(revision).optional(),
    version: numberQuery.pipe(positive).optional(),
  })
  .refine((query) => query.revision === undefined || query.version === undefined);
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const readGraph = z.strictObject({ fingerprint: z.union([z.literal(''), fingerprint]).optional() });
const range = z
  .strictObject({
    id: fingerprint.optional(),
    file: z.string().min(1).max(4096),
    line: positive,
    end: positive,
  })
  .refine(({ line, end }) => end >= line);
const context = z.strictObject({
  projectId: z.string(),
  fingerprint,
  ranges: z.array(range).max(60),
});
const readCode = z
  .strictObject({
    fingerprint,
    file: z.string().min(1).max(4096),
    line: numberQuery.pipe(positive),
    end: numberQuery.pipe(positive).optional(),
  })
  .refine((q) => q.end === undefined || q.end >= q.line);

// Record only requested offsets, scanning each file once with the same line
// terminators as TypeScript. This also handles overlapping function ranges.
function offsets(text: string, lines: Set<number>) {
  const found = new Map<number, [number, number]>();
  let start = 0;
  let index = 1;
  for (const match of text.matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    if (lines.has(index)) {
      found.set(index, [start, match.index]);
      if (found.size === lines.size) return found;
    }
    start = match.index + match[0].length;
    index++;
  }
  if (lines.has(index)) found.set(index, [start, text.length]);
  return found;
}

function fragment(text: string, lines: ReturnType<typeof offsets>, line: number, end?: number) {
  const start = lines.get(line);
  if (!start) return;
  if (end === undefined) return text;
  const last = lines.get(end);
  if (last) return text.slice(start[0], last[1]);
}

// TypeScript and String.slice both count UTF-16 code units. Never expand a
// selected symbol to whole lines or implicitly include a child declaration.
function symbolCode(text: string, span: SymbolSpan) {
  let cursor = span.start;
  const chunks: string[] = [];
  for (const [start, end] of span.children) {
    if (start < cursor || end < start || end > span.end) return;
    chunks.push(text.slice(cursor, start), '/* … */');
    cursor = end;
  }
  chunks.push(text.slice(cursor, span.end));
  return chunks.join('');
}

// Register after the local Host/Origin checks in api.ts. The project is always
// selected by that server, never by a user-supplied path or query parameter.
export function registerStudio(
  app: FastifyInstance,
  projectId: string,
  database: string,
  root: string,
  key: Uint8Array,
) {
  const db = new DatabaseSync(database);
  app.addHook('onClose', async () => db.close());
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS studio_boards (
      project TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, plan TEXT NOT NULL,
      PRIMARY KEY(project,revision)
    );
  `);
  const head = db.prepare(
    'SELECT COALESCE(MAX(revision),0) AS revision FROM studio_boards WHERE project=?',
  );
  const latest = db.prepare(`
    SELECT revision, CASE WHEN revision = ? THEN NULL ELSE plan END AS plan
    FROM studio_boards WHERE project=? ORDER BY revision DESC LIMIT 1
  `);
  const specific = db.prepare('SELECT revision,plan FROM studio_boards WHERE project=? AND revision=?');
  const list = db.prepare(
    'SELECT revision,at FROM studio_boards WHERE project=? ORDER BY revision DESC LIMIT 50',
  );
  const save = db.prepare('INSERT INTO studio_boards (project,revision,at,plan) VALUES (?,?,?,?)');
  const prune = db.prepare('DELETE FROM studio_boards WHERE project=? AND revision<=?');

  app.get('/api/studio/board', async (req, reply) => {
    const query = readBoard.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Укажите одну ревизию холста.' });
    const { revision: seen, version } = query.data;
    const row = version ? specific.get(projectId, version) : latest.get(seen ?? null, projectId);
    if (version && !row) return reply.code(404).send({ error: 'Версия холста недоступна.' });
    const revision = row?.revision ?? 0;
    if (seen === revision) return { projectId, revision };
    return { projectId, revision, plan: row ? JSON.parse(String(row.plan)) : null };
  });

  app.get('/api/studio/history', async () => ({ projectId, history: list.all(projectId) }));

  app.post('/api/studio/board', async (req, reply) => {
    const body = change.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Проверьте поля и связи холста.' });
    if (body.data.projectId !== projectId) return reply.code(409).send({ error: 'Открыт другой проект.' });
    const { revision, plan } = body.data;
    const encoded = JSON.stringify(plan);
    // Compare and append under one lock, even with multiple TRACE processes.
    db.exec('BEGIN IMMEDIATE');
    let current: number;
    try {
      current = Number(head.get(projectId)!.revision);
      if (current === revision) {
        save.run(projectId, revision + 1, Date.now(), encoded);
        prune.run(projectId, revision + 1 - 50);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (current !== revision)
      return reply.code(409).send({
        projectId,
        revision: current,
        error: 'Холст уже изменён. Загрузите последнюю версию.',
      });
    return { projectId, revision: revision + 1, plan };
  });

  const snapshot = () => snapshotProject(root, null, key);
  // Only cache static analysis. Each request still checks the current files.
  let previous: { fingerprint: string; graph: Graph; spans: Map<string, SymbolSpan> } | undefined;
  function analyze({ files, paths, fingerprint, scan }: Awaited<ReturnType<typeof snapshot>>) {
    if (previous?.fingerprint !== fingerprint) {
      const spans = new Map<string, SymbolSpan>();
      const graph = buildGraph(files, spans);
      if (paths.some((path) => /\.[cm]?[jt]sx?$/i.test(path) && !Object.hasOwn(files, path))) {
        graph.incomplete = true;
        graph.limitations.push('excluded_files');
      }
      scan.verify();
      previous = { fingerprint, graph, spans };
    }
    return previous;
  }
  app.get('/api/studio/graph', async (req, reply) => {
    const query = readGraph.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Неверный отпечаток проекта.' });
    const fresh = await snapshot();
    const { fingerprint } = fresh;
    if (query.data.fingerprint === fingerprint) return { projectId, fingerprint };
    // Count only Git-visible, allowed source entries. Excluded names and contents
    // must not leak into the Studio inventory, even when analysis is incomplete.
    const sourceFiles = Object.keys(fresh.files).filter((file) => /\.[cm]?[jt]sx?$/i.test(file)).length;
    return { projectId, fingerprint, sourceFiles, graph: analyze(fresh).graph };
  });

  app.get('/api/studio/code', async (req, reply) => {
    const query = readCode.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Проверьте снимок, файл и диапазон строк.' });
    const { file, line, end, fingerprint } = query.data;
    const fresh = await snapshot();
    if (fresh.fingerprint !== fingerprint)
      return reply.code(409).send({ error: 'Код изменился. Обновите карту.' });
    // A file name selects an existing snapshot entry. Never reopen it from disk.
    if (!Object.hasOwn(fresh.files, file)) return reply.code(404).send({ error: 'Файл недоступен.' });
    const text = fresh.files[file];
    const code = fragment(text, offsets(text, new Set([line, end ?? line])), line, end);
    if (code === undefined) return reply.code(400).send({ error: 'В файле нет указанных строк.' });
    return { projectId, file, line, code };
  });

  app.post('/api/studio/context', async (req, reply) => {
    const body = context.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Проверьте диапазоны кода для контекста.' });
    if (body.data.projectId !== projectId) return reply.code(409).send({ error: 'Открыт другой проект.' });
    const { fingerprint, ranges } = body.data;
    const fresh = await snapshot();
    if (fresh.fingerprint !== fingerprint)
      return reply.code(409).send({ error: 'Код изменился. Обновите карту.' });
    const { graph, spans } = analyze(fresh);
    const needed = new Map<string, Set<number>>();
    for (const { id, file, line, end } of ranges) {
      if (!Object.hasOwn(fresh.files, file)) return reply.code(404).send({ error: 'Файл недоступен.' });
      if (id) {
        const node = spans.get(id)?.node;
        if (!node || node.file !== file || node.start !== line || node.end !== end)
          return reply.code(400).send({ error: 'Не удалось определить границы символа. Обновите карту.' });
        continue;
      }
      // Older clients request arbitrary lines. Reject overlapping symbols
      // rather than guessing which declaration the user selected.
      const matches = graph.nodes.filter(
        (n) => n.file === file && n.kind !== 'module' && n.start <= end && n.end >= line,
      );
      if (matches.length > 1 || matches.some((node) => !spans.has(node.id)))
        return reply.code(400).send({ error: 'Неоднозначный диапазон кода. Обновите Studio.' });
      if (!needed.has(file)) needed.set(file, new Set());
      needed.get(file)!.add(line).add(end);
    }
    const byFile = new Map<string, ReturnType<typeof offsets>>();
    for (const [file, lines] of needed) byFile.set(file, offsets(fresh.files[file], lines));
    const codes: string[] = [];
    let size = 0;
    for (const { id, file, line, end } of ranges) {
      const code = id
        ? symbolCode(fresh.files[file], spans.get(id)!)
        : fragment(fresh.files[file], byFile.get(file)!, line, end);
      if (code === undefined) return reply.code(400).send({ error: 'В файле нет указанных строк.' });
      size += code.length;
      if (size > 128_000)
        return reply.code(413).send({ error: 'Выберите меньше кода. Предел — 128 000 символов.' });
      codes.push(code);
    }
    fresh.scan.verify();
    return { projectId, codes };
  });
}
