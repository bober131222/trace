import { expect, test } from 'vitest';
import { analyzeFolder } from '../ui/studio/src/folder-graph.js';

function analyze(files: Record<string, string>) {
  const graph = analyzeFolder(files, new Map());
  expect(graph.limitations).toEqual(['python_imports']);
  expect(graph.incomplete).toBe(true);
  const names = new Map(graph.nodes.map((n) => [n.id, n.file]));
  return graph.edges.map((edge) => [edge.file, edge.line, edge.to ? names.get(edge.to) : edge.resolution]);
}

test('Python imports resolve source roots, packages, aliases and relative imports with physical line numbers', () => {
  const main = 'src/app/views/home.py';
  const actions = 'src/app/actions.py';
  expect(
    analyze({
      [main]: [
        'import app.actions as commands, app.views.model',
        'from app.actions import (submit, clear as reset,)',
        'from .. import actions',
        'from .model import Model',
        'from app.views import model as local',
        '    import app.views # comment',
        'from ..actions import *',
      ].join('\r\n'),
      [actions]: '',
      'src/app/views/model.py': '',
      'src/app/views/__init__.py': '',
    }),
  ).toEqual([
    [main, 1, actions],
    [main, 1, 'src/app/views/model.py'],
    [main, 2, actions],
    [main, 3, actions],
    [main, 4, 'src/app/views/model.py'],
    [main, 5, 'src/app/views/model.py'],
    [main, 6, 'src/app/views/__init__.py'],
    [main, 7, actions],
  ]);
});

test('Python comments, triple-quoted strings, escaped quotes and dynamic imports create no links', () => {
  expect(
    analyze({
      'app.py': [
        '# import target',
        's = "import target"',
        'r"""docstring',
        'import target',
        '"""',
        "a = '''text",
        'from target import x',
        "'''",
        's = "abc\\\\" # """',
        '__import__("target")',
        'importlib.import_module("target")',
        'import target # """',
      ].join('\n'),
      'target.py': '',
    }),
  ).toEqual([['app.py', 12, 'target.py']]);
});

test('Python module ambiguity and missing packages never become guessed local dependencies', () => {
  expect(
    analyze({
      'pkg/main.py':
        'import common, lib, duplicate, missing, sibling, lib.api\nfrom ... import lib\nfrom . import sibling',
      'src/common.py': '',
      'common.py': '',
      'lib.py': '',
      'lib/__init__.py': '',
      'lib/api.py': '',
      'duplicate.pyi': '',
      'duplicate.py': '',
      'pkg/sibling.py': '',
      'other/missing.py': '',
    }),
  ).toEqual([
    ...Array.from({ length: 6 }, () => ['pkg/main.py', 1, 'unknown']),
    ['pkg/main.py', 3, 'pkg/sibling.py'],
  ]);
});
