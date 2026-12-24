import { createHash } from 'node:crypto';
import { analyzeGraph, type Graph, type SymbolSpan } from './graph-core.js';

export type { Graph, GraphEdge, GraphNode, SymbolSpan } from './graph-core.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function buildGraph(files: Record<string, string>, spans?: Map<string, SymbolSpan>): Graph {
  return analyzeGraph(files, Buffer.byteLength, spans, hash);
}
