import type { Plan } from '../../../src/plan.js';

export type SavedBoard = {
  nodes: Array<{ id: string; name: string; kind: string; file: string }>;
  edges: Array<{ from: string; to: string }>;
  partial?: boolean;
};

export function toExpected(
  nodes: SavedBoard['nodes'],
  edges: SavedBoard['edges'],
): Required<Pick<Plan, 'expectedEdges'>>;
