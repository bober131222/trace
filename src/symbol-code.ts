import type { SymbolSpan } from './graph.js';

// TypeScript and String.slice both count UTF-16 code units. Never expand a
// selected symbol to whole lines or implicitly include a child declaration.
export function symbolCode(text: string, span: SymbolSpan) {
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
