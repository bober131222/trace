import { analyzeGraph, type SymbolSpan } from '../../../src/graph-core.js';
import { readFolder, type selectFolder } from './folder-files.js';

self.onmessage = async ({ data }: MessageEvent<ReturnType<typeof selectFolder>>) => {
  try {
    const { project, sourceFiles, limits } = data;
    const files = await readFolder(data);
    const spans = new Map<string, SymbolSpan>();
    const encoder = new TextEncoder();
    const graph = analyzeGraph(files, (text) => encoder.encode(text).length, spans);
    if (!graph.nodes.length)
      throw Error('Не удалось построить карту. Попробуйте выбрать меньшую папку с кодом.');
    graph.limitations = [...new Set([...graph.limitations, ...limits])].sort();
    graph.incomplete = !!graph.limitations.length;
    // Configuration belongs to the compiler, never to source previews or agents.
    delete files['tsconfig.json'];
    delete files['jsconfig.json'];
    const fingerprint = crypto.getRandomValues(new Uint32Array(4)).join('-');
    self.postMessage({ graph, files, spans, sourceFiles, project, fingerprint });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Не удалось прочитать папку.' });
  }
};
