import { expect, test, vi } from 'vitest';
import { analyzeGraph, type Graph, type SymbolSpan } from '../src/graph-core.js';
import { buildGraph } from '../src/graph.js';
import { maxFile, maxSources, maxTotal } from '../src/project-paths.js';
import { readFolder, selectFolder } from '../ui/studio/src/folder-files.js';

function entry(path: string, contents: string | ArrayBuffer = '', root = 'Example') {
  const file = new File([contents], path.split('/').at(-1)!);
  return Object.defineProperty(file, 'webkitRelativePath', { value: root + '/' + path });
}

test('the picker discards secrets, unrelated data and generated files before reading any bytes', async () => {
  const blocked = [
    'src/credentials.ts',
    'secret.ts',
    'private_keys/entry.js',
    'app/tokens.ts',
    'config/apiKey.js',
    'src/accessToken.ts',
    '.env.development.ts',
    'hidden/.trace/map.ts',
    '.git/hooks/start.ts',
    'node_modules/lib/index.js',
    'nested/build/bundle.js',
    'coverage/script.js',
    'dist/output.js',
    'script.min.js',
    'src/../app.ts',
    'bad\\path.ts',
    'data.json',
  ].map((path) => entry(path, 'do not read'));
  const reads = blocked.map((file) => vi.spyOn(file, 'arrayBuffer'));
  const selection = selectFolder([...blocked, entry('src/app.ts', 'export {}')]);
  expect(selection.project).toBe('Example');
  expect(selection.sourceFiles).toBe(1);
  expect(selection.limits.has('excluded_files')).toBe(true);
  expect(await readFolder(selection)).toEqual({ 'src/app.ts': 'export {}' });
  for (const read of reads) expect(read).not.toHaveBeenCalled();
  expect(() => selectFolder(blocked)).toThrow(/нет доступных/);
});

test('a malformed folder cannot merge two roots or silently overwrite source files', () => {
  expect(() => selectFolder([entry('a.js'), entry('b.js', '', 'Other')])).toThrow(/одну папку/);
  expect(() => selectFolder([entry('a.js'), entry('a.js')])).toThrow(/повторяющиеся/);
  expect(() => selectFolder([new File([''], 'a.js')])).toThrow(/папку/);
});

test('size and source limits retain honest counts, independent of directory order', () => {
  const sources = Array.from({ length: maxSources + 2 }, (_, i) => entry('src/f' + i + '.ts'));
  const selection = selectFolder([...sources, entry('tsconfig.json', '{}')]);
  expect(selection.sourceFiles).toBe(maxSources + 2);
  expect(selection.entries.length).toBe(maxSources + 1);
  expect(selection.limits.has('file_limit')).toBe(true);
  expect(selection.entries.slice(1).map(([k]) => k)).toEqual(
    selectFolder(sources.reverse()).entries.map(([k]) => k),
  );
  const sized = (name: string, size: number) => Object.defineProperty(entry(name), 'size', { value: size });
  const capped = selectFolder([
    sized('big.js', maxFile + 1),
    ...Array.from({ length: maxTotal / maxFile }, (_, i) => sized(i + '.ts', maxFile)),
    entry('z.ts', 'export {}'),
  ]);
  expect(capped.limits.has('file_limit')).toBe(true);
  expect(capped.entries.map(([path]) => path)).not.toContain('big.js');
  expect(capped.entries.map(([path]) => path)).not.toContain('z.ts');
  expect(capped.entries.reduce((sum, [, f]) => sum + f.size, 0)).toBe(maxTotal);
});

test('invalid UTF-8 and binary inputs are marked as exclusions, without replacing source bytes', async () => {
  const selection = selectFolder([
    entry('encoding.ts', new Uint8Array([0xff, 0xfe]).buffer),
    entry('binary.ts', 'text\0'),
    entry('valid.ts', '\ufeff// Привет'),
  ]);
  expect(await readFolder(selection)).toEqual({ 'valid.ts': '\ufeff// Привет' });
  expect(selection.limits.has('excluded_files')).toBe(true);
});

test('browser and server share TypeScript aliases, spans, line numbers and resolution without executing code', async () => {
  const picked = selectFolder([
    entry('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } })),
    entry('src/view.tsx', "import {send} from '@/mail';\nexport function save(){ send(); send() }"),
    entry('src/mail.ts', "globalThis.__traceFolderRan = true;\nexport function send(){ return 'ok' }"),
  ]);
  const files = await readFolder(picked);
  const serverSpans = new Map<string, SymbolSpan>();
  const server = buildGraph(files, serverSpans);
  const browserSpans = new Map<string, SymbolSpan>();
  const browser = analyzeGraph(files, (s) => new TextEncoder().encode(s).length, browserSpans);
  const normalize = (graph: Graph) => {
    const position = (id: string | null) => graph.nodes.findIndex((node) => node.id === id);
    return {
      ...graph,
      nodes: graph.nodes.map(({ id, digest, ...node }) => node),
      edges: graph.edges.map(({ id, digest, from, to, ...edge }) => ({
        ...edge,
        from: position(from),
        to: position(to),
      })),
    };
  };
  expect(Object.hasOwn(globalThis, '__traceFolderRan')).toBe(false);
  expect(browser.incomplete).toBe(false);
  expect(browser.edges.filter((e) => e.kind === 'call')).toHaveLength(2);
  expect(new Set([...browser.nodes, ...browser.edges].map((n) => n.id)).size).toBe(7);
  expect(normalize(browser)).toEqual(normalize(server));
  expect([...browserSpans.values()].map(({ node, ...span }) => span)).toEqual(
    [...serverSpans.values()].map(({ node, ...span }) => span),
  );
  for (const node of browser.nodes) expect(browserSpans.get(node.id)?.node).toEqual(node);
  expect(server.nodes.every((n) => /^[a-f0-9]{64}$/.test(n.id) && n.digest.length === 64)).toBe(true);
});

test('source discovery is independent of extension and skips non-code payloads and private keys', async () => {
  const sources = [
    'Makefile',
    'src/run',
    'build.gradle',
    'ui/app.css',
    'index.html',
    'transform.customDSL',
    'foo.erl',
    'script.R',
    'main.zig',
    'db.sql',
    'jobs.sh',
    'project.uproject',
    'unknown.新',
    '__proto__',
  ];
  const reject = [
    'id_ed25519',
    'keys/cert.pem',
    'user.p12',
    'output.jar',
    'frame.webp',
    'credentials.work',
    'cache/test.dsl',
  ].map((path) => entry(path, 'sensitive'));
  const reads = reject.map((f) => vi.spyOn(f, 'arrayBuffer'));
  const selection = selectFolder([
    ...sources.map((path) => entry(path, 'first\nsecond')),
    ...reject,
    entry('bad.xyz', '\0abc'),
    entry('large.lfs', 'version https://git-lfs.github.com/spec/v1\noid sha256:zzz'),
    entry('hidden.format', '-----BEGIN OPENSSH PRIVATE KEY-----\n'),
  ]);
  const files = await readFolder(selection);
  expect(Object.keys(files).sort()).toEqual([...sources].sort());
  expect(files.__proto__).toBe('first\nsecond');
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

test('nested compiler configs make alias resolution partial and stay outside the source snapshot', async () => {
  const nested = entry('app/tsconfig.json', '{"compilerOptions":{"paths":{"@app/*":["src/*"]}}}');
  const read = vi.spyOn(nested, 'arrayBuffer');
  const selection = selectFolder([
    nested, entry('app/src/a.ts', "import {hello} from '@app/lib'; hello();"),
    entry('app/src/lib.ts', 'export function hello() {}'),
  ]);
  expect(selection.limits).toEqual(new Set(['partial_config']));
  expect(Object.keys(await readFolder(selection))).toEqual(['app/src/a.ts', 'app/src/lib.ts']);
  expect(read).not.toHaveBeenCalled();
  expect(selectFolder([entry('app/src/a.ts'), entry('jsconfig.json', '{}')]).limits.size).toBe(0);
});
