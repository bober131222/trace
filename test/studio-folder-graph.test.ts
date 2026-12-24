import { expect, test, vi } from 'vitest';
import type { SymbolSpan } from '../src/graph.js';
import { symbolCode } from '../src/symbol-code.js';
import { readFolder, selectFolder } from '../ui/studio/src/folder-files.js';
import { analyzeFolder } from '../ui/studio/src/folder-graph.js';
import { projectIndex } from '../ui/studio/src/project-graph.js';

function file(path: string, text = '') {
  return Object.defineProperty(new File([text], path.split('/').at(-1)!), 'webkitRelativePath', {
    value: 'Game/' + path,
  });
}

test('Unreal modules map real include sites across Private and Public, never binaries or generated files', async () => {
  const hidden = [
    'Content/BP_Vehicle.uasset',
    'Content/NewMap.umap',
    'Source/Generated.h.generated.h',
    'Intermediate/build.cpp',
    'Binaries/unrelated.cpp',
    'Config/secret.py',
    'Source/private_key.h',
    'Source/credentials.cs',
    'Source/../EngineComponent.cpp',
    '.cache/app.rs',
    'node_modules/widget.vue',
  ].map((path) => file(path));
  const reads = hidden.map((entry) => vi.spyOn(entry, 'arrayBuffer'));
  const cpp = 'Source/Game/Private/EngineComponent.cpp';
  const header = 'Source/Game/Public/FuelTankComponent.h';
  const editor = 'Source/Editor/Private/Check.cpp';
  const source =
    '#include "EngineComponent.h"\r\n# include "FuelTankComponent.h" // comment\r\nvoid run() {}';
  const selection = selectFolder([
    file(cpp, source),
    file(header, '#include "CoreMinimal.h"'),
    file('Source/Game/Public/EngineComponent.h'),
    file('Source/Game/Game.Build.cs'),
    file(editor, '#include "FuelTankComponent.h"'),
    ...hidden,
  ]);
  const spans = new Map<string, SymbolSpan>();
  const graph = analyzeFolder(await readFolder(selection), spans);
  const index = projectIndex(graph);
  expect(selection.sourceFiles).toBe(5);
  expect(index.files.size).toBe(5);
  expect(index.calls).toBe(0);
  expect(index.imports).toBe(3);
  expect(index.files.get(header)?.incoming.map((e) => [e.from.file, e.line])).toEqual([
    [editor, 1],
    [cpp, 2],
  ]);
  expect(index.unknown).toBe(1);
  expect(index.partial).toBe(true);
  expect(graph.limitations).toEqual(expect.arrayContaining(['cpp_includes', 'file_structure']));
  const module = index.files.get(cpp)!.nodes[0];
  expect(module.end).toBe(3);
  expect(symbolCode(source, spans.get(module.id)!)).toEqual(source);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

test('literal includes exclude comments, raw strings, macro continuations, ambiguous names and traversal', () => {
  const graph = analyzeFolder(
    {
      'src/app.cpp': [
        '// #include "local.h"',
        '/* block',
        '#include "local.h"',
        '*/',
        'auto text = R"xyz(',
        '#include "local.h"',
        ')xyz";',
        '#define VALUE \\',
        '#include "local.h"',
        'const char *marker = "/*";',
        '#include "local.h"',
        '#include "shared.h"',
        '#include <engine/math.hpp>',
        '#include "../lib.h"',
        '#include "../../lib.h"',
        '#include <vector>',
        '#include MACRO',
      ].join('\n'),
      'src/local.h': '',
      'include/local.h': '',
      'include/engine/math.hpp': '',
      'module/Public/shared.h': '',
      'other/Public/shared.h': '',
      'lib.h': '',
    },
    new Map(),
  );
  const byId = new Map(graph.nodes.map((node) => [node.id, node.file]));
  expect(graph.edges.map((edge) => [edge.line, edge.to ? byId.get(edge.to) : edge.resolution])).toEqual([
    [11, 'src/local.h'],
    [12, 'unknown'],
    [13, 'include/engine/math.hpp'],
    [14, 'lib.h'],
    [15, 'unknown'],
    [16, 'external'],
  ]);
});

test('mixed folders keep TS alias resolution and source ranges separate from structural previews', async () => {
  const scripts = {
    'src/run.ts': "import { go } from '@/go'; go()",
    'src/go.ts': 'export function go() {}',
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
  };
  const names = ['app.py', 'main.go', 'lib.rs', 'App.java', 'App.cs', 'App.kt', 'main.swift', 'app.vue'];
  const mixed = selectFolder([
    ...Object.entries(scripts).map(([name, text]) => file(name, text)),
    ...names.map((name) => file(name, 'globalThis.__extraFileRan = true')),
    file('main.c', '#include <lib.h>'),
    file('include/lib.h'),
  ]);
  const plain = analyzeFolder(scripts, new Map());
  const spans = new Map<string, SymbolSpan>();
  const graph = analyzeFolder(await readFolder(mixed), spans);
  expect(plain.incomplete).toBe(false);
  expect(graph.nodes.slice(0, plain.nodes.length)).toEqual(plain.nodes);
  expect(graph.edges.slice(0, plain.edges.length)).toEqual(plain.edges);
  expect(projectIndex(graph)).toMatchObject({ calls: 1, imports: 2 });
  expect(new Set([...graph.nodes, ...graph.edges].map((n) => n.id)).size).toBe(
    graph.nodes.length + graph.edges.length,
  );
  for (const name of names) {
    expect(graph.nodes.filter((node) => node.file === name)).toMatchObject([
      { kind: 'module', file: name },
    ]);
  }
  expect(Object.hasOwn(globalThis, '__extraFileRan')).toBe(false);
});

test('repeated includes stay within the worker graph budget', () => {
  const graph = analyzeFolder({ 'main.c': '#include "x.h"\n'.repeat(40_001), 'x.h': '' }, new Map());
  expect(graph.nodes.length + graph.edges.length).toBe(40_000);
  expect(graph.limitations).toContain('graph_limit');
});
