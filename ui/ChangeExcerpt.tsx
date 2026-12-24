import { useState, useEffect, useMemo } from 'react';
import { request } from './client.js';
import { changes } from './Source.js';
import type { ReviewTopic } from '../src/review-topics.js';
import type { fileDiff } from '../src/report.js';

type Diff = Awaited<ReturnType<typeof fileDiff>>;
type Line = { sign:string; text:string };

// Only show the changed block containing the focus. Never pair unrelated
// hunks, or hide a gap between removed and added lines.
function excerpt(rows: Line[], at: number) {
  if (at < 0 || !rows[at]?.sign) return [];
  let start = at, end = at + 1;
  while (start && rows[start-1].sign) start--;
  while (end < rows.length && rows[end].sign) end++;
  const block = end - start <= 4 ? rows.slice(start,end) : [rows[at]];
  return block.filter(r=>r.text.trim()).map(r=>({...r,text:r.text.trim()}));
}

function View({rows}: {rows: Line[]}) {
  if (!rows.length) return null;
  return <div className="rt-excerpt" aria-label="Фрагмент правки">
    {rows.map(({sign,text},i)=><div key={i} data-sign={sign}>
      <span>{sign === '+' ? 'Стало' : 'Было'}</span><code>{text.length > 150 ? text.slice(0,147)+'…' : text}</code>
    </div>)}
  </div>;
}

export function PatchExcerpt({lines, line}: {lines:string[]; line?:number}) {
  const rows = lines.map(s=>({sign:/^[+-]/.test(s) ? s[0] : '',text:s.slice(1)}));
  return <View rows={excerpt(rows,line ? line-1 : rows.findIndex(r=>r.sign))}/>;
}

export function ChangeExcerpt({files, query, topic}: {files?:Record<string,Diff>; query:string; topic:ReviewTopic}) {
  const focus = topic.focus;
  const file = focus?.file;
  const [reply, set] = useState<Diff>();
  useEffect(()=>{
    if (files || !file) return;
    let stale = false;
    request<Diff>('diff?' + query + '&file=' + encodeURIComponent(file))
      .then(data=>{ if (!stale) set(data); }).catch(()=>{ /* Full viewer handles errors. */ });
    return ()=>{ stale = true; };
  },[files,query,file]);
  const diff = files && file && Object.hasOwn(files,file) ? files[file] : reply;
  const rows = useMemo(()=>{
    if (!focus || !diff || diff.file !== file) return [];
    const result = changes(diff.before ?? '',diff.after ?? '');
    if (result.fallback) return [];
    const at = result.rows.findIndex(r=>focus.line ? (focus.before ? r.old : r.current) === focus.line : !r.old || !r.current);
    return excerpt(result.rows.map(r=>({sign:!r.old ? '+' : !r.current ? '-' : '',text:r.text})),at);
  },[diff,file,focus]);
  return <View rows={rows}/>;
}
