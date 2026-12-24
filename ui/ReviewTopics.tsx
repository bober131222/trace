import { useState, useRef, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronRight, FileCode2 } from 'lucide-react';
import type { ReviewTopic } from '../src/review-topics.js';
import './review-topics.css';

type Props = {
  topics: ReviewTopic[];
  stats: { added: number; removed: number } | null;
  count: number;
  storageKey?: string;
  sample?: { before:number; after:number };
  patch?: boolean;
  open: (file: string, focus?: ReviewTopic['focus']) => void;
  all: () => void;
  discuss?: (topic: ReviewTopic) => ReactNode;
  footer?: ReactNode;
  status?: ReactNode;
  decision?: () => void;
  evidence: (topic: ReviewTopic, index: number) => ReactNode;
};

const labels = {
  failed: 'Упал тест', criteria: 'Изменены условия', module: 'Изменения кода',
  test: 'Тесты', other: 'Сопутствующие правки',
};

function load(key: string | undefined, length: number): number[] {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved)) return [...new Set<number>(saved.filter(n => Number.isInteger(n) && n >= 0 && n < length))];
  } catch { /* Read-only browsing remains possible. */ }
  return [];
}

export function ReviewTopics({topics, stats, count, storageKey, open, all, discuss, footer, sample, patch, status, decision, evidence}: Props) {
  const [index, select] = useState(0);
  const [done, save] = useState(() => load(storageKey, topics.length));
  const [lost, warn] = useState(false);
  const [expand, show] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const topic = topics[index] ?? topics[0];
  if (!topic) return null;
  const {focus} = topic;
  const observed = sample && (topic.kind === 'failed' || topic.kind === 'criteria' || topic.kind === 'test') && sample.before !== sample.after;
  const amount = (n: number) => n.toLocaleString('ru')+' ₽';
  const files = [...new Set([...(focus ? [focus.file] : []), ...topic.files])];
  const next = index + 1;
  function switchTo(i: number, move = false) {
    select(i);
    show(false);
    if (move) requestAnimationFrame(() => heading.current?.focus());
  }
  function mark() {
    const values = done.includes(index) ? done.filter(i => i !== index) : [...done, index];
    save(values);
    if (storageKey) {
      try { localStorage.setItem(storageKey, JSON.stringify(values)); warn(false); }
      catch { warn(true); }
    }
  }
  return <section className="rt" aria-label="Автоматический разбор">
    <div className="rt-bar">
      <div className="rt-count"><strong>Файлы · {count}</strong>
        {stats && <span><b>+{stats.added.toLocaleString('ru')}</b> <b>−{stats.removed.toLocaleString('ru')}</b></span>}
      </div>
      <div className="rt-status">{status}</div>
      {decision && <button className="rt-decide" onClick={decision}>К решению</button>}
      <button onClick={all}>Все правки <ArrowRight size={16}/></button>
    </div>
    <div className="rt-body">
      <div className="rt-menu" role="group" aria-label="Темы ревью">
        <h2>Темы · отмечено <span>{done.length} / {topics.length}</span></h2>
        {topics.map(({title},i) =>
          <button key={i} aria-current={index === i ? 'step' : undefined} onClick={() => switchTo(i)}>
            <span>{done.includes(i) ? <Check size={17} aria-label="Просмотрено"/> : String(i+1).padStart(2,'0')}</span>
            {title}<ChevronRight size={16}/>
          </button>)}
      </div>
      <select className="rt-choice" aria-label="Тема ревью" value={index} onChange={e => switchTo(Number(e.target.value))}>
        {topics.map((t,i) => <option value={i} key={i}>{done.includes(i) ? '✓ ' : ''}{i+1} / {topics.length} · {t.title}</option>)}
      </select>
      <div>
        <article className="rt-story" aria-live="polite">
          <div className="rt-eyebrow"><strong>{labels[topic.kind]}</strong>
            <span>Тема {index+1} из {topics.length}</span></div>
          <h2 ref={heading} tabIndex={-1}>{observed
            ? topic.kind === 'failed' ? 'Покупатель заплатит за доставку' : 'Тест теперь принимает платную доставку'
            : topic.headline}</h2>
          <p>{observed
            ? <>Заказ на <b>{amount(sample.before)}</b> теперь стоит <b>{amount(sample.after)}</b>. {topic.kind === 'test' ? 'Изменилось только ожидание теста' : topic.headline}.</>
            : topic.detail}</p>
          {evidence(topic,index)}
          {topic.kind === 'failed' && <div className="rt-path">Связи в коде · возможный путь к ошибке</div>}
          {topic.steps.length > 0 && <div className="rt-steps" data-flow={topic.kind==='failed'}>
            {topic.steps.map(({label,value},i) =>
              <div key={i}><small>{label}</small><strong>{value}</strong></div>)}
          </div>}
          <p className="rt-check"><b>Что проверить</b> {observed
            ? 'Должна ли доставка оставаться бесплатной ровно при 2 000 ₽? Сверьте условие в коде и ожидание теста.'
            : topic.check}</p>
          <div className="rt-files">
            {(expand ? files : files.slice(0,4)).map(file =>
              <button key={file} title={file} onClick={() => open(file, file === focus?.file ? focus : undefined)}>
                <FileCode2 size={15}/>{file}{!patch && file===focus?.file && focus.line ? ':'+focus.line : ''}
              </button>)}
            {files.length>4 && <button aria-expanded={expand} onClick={()=>show(!expand)}>
              {expand ? 'Свернуть' : 'Ещё ' + (files.length-4)}
            </button>}
          </div>
          <div className="rt-actions">
            <button aria-pressed={done.includes(index)} onClick={mark}>
              {done.includes(index) && <Check size={15}/>}
              {done.includes(index) ? 'Просмотрено' : 'Отметить просмотренным'}
            </button>
            {discuss?.(topic)}
            {next < topics.length ? <button className="primary" onClick={()=>switchTo(next,true)}>
              Следующая тема <ArrowRight size={16}/>
            </button> : decision ? <button className="primary" onClick={decision}>Перейти к решению <ArrowRight size={16}/></button>
              : <button className="primary" onClick={all}>Открыть список файлов</button>}
          </div>
          {done.length === topics.length && <p className="rt-finished" role="status">Все темы отмечены вручную. {patch
            ? <>Тесты не запускались. <a href="https://github.com/bober131222/trace/blob/main/docs/project-review.md">Как проверить локально</a></>
            : 'Решение по коду сохраните отдельно.'}</p>}
          {lost && <p role="status">Браузер не сохранил отметки. Они исчезнут после обновления.</p>}
        </article>
        <div className="rt-caption">{footer}</div>
      </div>
    </div>
  </section>;
}
