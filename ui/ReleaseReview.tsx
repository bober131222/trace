import { useRef, useState, useLayoutEffect } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { PatchExcerpt } from './ChangeExcerpt.js';
import { TraceBrand } from './TraceBrand.js';
import { ReviewTopics } from './ReviewTopics.js';
import type { releaseExample } from '../scripts/release-example.js';

const raw = import.meta.glob<string>('../.trace/release-review.json', {
  query: '?raw', import: 'default', eager: true,
});
const {files, topics, stats, tags}: ReturnType<typeof releaseExample> = JSON.parse(raw['../.trace/release-review.json']);
export function ReleaseReview() {
  const [selection, select] = useState({index:0, row:0});
  const {index,row} = selection;
  useLayoutEffect(()=>{
    const active = dialog.current?.querySelector('[aria-current=true]');
    active?.scrollIntoView({block:'center'});
  },[selection]);
  const dialog = useRef<HTMLDialogElement>(null);
  const file = files[index];
  function open(name: string, line = 0) {
    select({index:files.findIndex(f => f.file === name),row:line});
    dialog.current?.showModal();
  }
  return <div className="rv rt-release">
    <header className="top"><div className="wrap">
      <a className="brand" href="./" aria-label="На главную TRACE"><TraceBrand/></a>
      <a href="?exercise=9" className="rv-switch"><ArrowLeft size={16}/> Демо с тестами</a>
    </div></header>
    <main className="wrap">
      <div className="rv-context">bober131222/trace · {tags.join(' → ')}</div>
      <h1>Что изменилось в TRACE</h1>
      <ReviewTopics patch topics={topics} stats={stats} count={files.length} storageKey={'trace:topics:v2:'+tags.join('-')}
        status="Сравнение версий · без запуска тестов"
        evidence={topic => {
          const file = files.find(f=>f.file === (topic.focus?.file ?? topic.files[0]));
          return file && <PatchExcerpt lines={file.lines} line={topic.focus?.line} />;
        }}
        open={(file,focus)=>open(file,focus?.line)} all={() => open(files[0].file)}
        footer={<>Авторазбор <a href={'https://github.com/bober131222/trace/compare/'+tags.join('...')}>разницы двух релизов</a> по строкам и путям файлов.
          Тесты здесь не запускаются. Отметки хранятся в этом браузере.</>} />
    </main>
    <dialog ref={dialog} className="rt-dialog" aria-label="Правки релиза">
      <div><select value={index} onChange={e=>select({index:Number(e.target.value),row:0})} aria-label="Файл релиза">
        {files.map((f,i)=><option key={i} value={i}>{f.file} · +{f.added} −{f.removed}</option>)}
      </select><button aria-label="Закрыть" onClick={()=>dialog.current?.close()}><X size={18}/></button></div>
      <pre key={file.file} tabIndex={0}>{file.lines.map((s,i)=>
        <span key={i} aria-current={row===i+1 || undefined} data-sign={s[0]}>{s+'\n'}</span>)}</pre>
    </dialog>
  </div>;
}
