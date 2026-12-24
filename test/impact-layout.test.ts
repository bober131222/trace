import { expect, test } from 'vitest';
import { buildGraph } from '../src/graph.js';
import { impact } from '../src/impact.js';
import { impactLayout } from '../ui/ImpactMap.js';

test.each([
  ['charge', 'cashback', 'decline'],
  ['grade', 'classify', 'reject'],
])(
  'shows the test, %s and both branches in one viewport, with imports in a separate layer',
  (entry, normal, extra) => {
    const files = {
      'entry.test.ts': `import {test, expect} from 'vitest'; import {${entry}} from './entry'; test('boundary',()=>expect(${entry}(1)).toBe(1))`,
      'entry.ts': `import {${normal},${extra}} from './rules'; export function ${entry}(n:number){return ${normal}(n)}`,
      'rules.ts': `export function ${normal}(n:number){return n} export function ${extra}(){return 0}`,
    };
    const before = buildGraph(files);
    const after = buildGraph({
      ...files,
      'entry.ts': files['entry.ts'].replace('{return', '{if(n<1)return ' + extra + '();return'),
    });
    const diff = impact(before, after);
    const diagram = impactLayout(diff, 'calls', 740);
    const pos = (name: string) => diagram.points.get(diagram.nodes.find((n) => n.name === name)!.id)!;
    expect(diagram.width).toBe(740);
    expect(diagram.height).toBeLessThan(260);
    expect(diagram.nodes).toHaveLength(4);
    expect(diagram.edges.every((e) => e.kind === 'call')).toBe(true);
    expect(pos('<anonymous>').x).toBeLessThan(pos(entry).x);
    expect(pos(entry).x).toBeLessThan(pos(normal).x);
    expect(pos(normal).x).toBe(pos(extra).x);
    expect(pos(extra).y - pos(normal).y).toBeGreaterThan(86);
    for (const width of [294, 364, 490]) {
      const mobile = impactLayout(diff, 'calls', width);
      const points = mobile.nodes.map(n => mobile.points.get(n.id)!);
      expect(mobile.width).toBeLessThanOrEqual(width);
      expect(mobile.cardWidth).toBeGreaterThanOrEqual(132);
      expect(points[0].y).toBeLessThan(points[1].y);
      expect(points[1].y).toBeLessThan(points[2].y);
      for (const point of points) {
        expect(point.x - mobile.cardWidth / 2).toBeGreaterThanOrEqual(0);
        expect(point.x + mobile.cardWidth / 2).toBeLessThanOrEqual(mobile.width);
        expect(point.y + 38).toBeLessThanOrEqual(mobile.height);
      }
    }
    const modules = impactLayout(diff, 'modules', 740);
    expect(modules.nodes).toHaveLength(3);
    expect(modules.edges.filter((e) => e.to)).toHaveLength(2);
    expect(modules.edges.every((e) => e.kind !== 'call')).toBe(true);
  },
);

test('cycles and removed methods produce finite, stable positions on the shared layout', () => {
  const path = 'nested/' + 'x'.repeat(200) + '.ts';
  const before = buildGraph({ [path]: 'function a(){b()} function b(){a()}' });
  const after = buildGraph({ [path]: 'function a(){}' });
  const graph = impact(before, after);
  const old = impactLayout(graph, 'calls', 800);
  const reordered = impactLayout({ ...graph, nodes: [...graph.nodes].reverse() }, 'calls', 800);
  expect(old.points).toEqual(reordered.points);
  expect(old.nodes.find((n) => n.name === 'b')?.state).toBe('removed');
  expect(old.nodes).toHaveLength(2);
  expect(new Set([...old.points.values()].map((point) => point.x)).size).toBe(2);
});
