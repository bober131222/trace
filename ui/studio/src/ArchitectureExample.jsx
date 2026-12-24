import React, { useState, useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import { TraceBrand } from '../../TraceBrand';
import { AgentAvatar } from './AgentAvatar';
import { Overview } from './Overview';
import { ProjectMap } from './ProjectMap';
import { ReviewMap } from './ReviewMap';
import { projectIndex } from './project-graph';
import { additions, compare, demo } from './state';
import { locationFor } from './decisions';
import samples from './iterations.json';
import './architecture-example.css';

// This public view uses the very same comparison as the local editor.
// The two plans and the code snapshots are teaching data. No provider
// credentials, agent replies or user boards are synthesized.
const queued = additions(demo, {
  nodes: [{ id: 'enqueue', kind: 'queue', name: 'enqueue', file: 'queue/jobs.ts' }],
  edges: [
    { from: 'signup', to: 'enqueue' },
    { from: 'enqueue', to: 'mail' },
  ],
  removeEdges: [{ from: 'signup', to: 'mail' }],
});
const plans = [demo, queued];
const labels = ['Варианты', 'Сверка', 'Обзор'];
const pages = ['plans', 'review', 'map'];

function Choice({ names, value, change, label }) {
  return (
    <div className="lessonChoice" role="group" aria-label={label}>
      {names.map((name, i) => (
        <button key={i} aria-pressed={i === value} onClick={() => change(i)}>
          {name}
        </button>
      ))}
    </div>
  );
}

export function ArchitectureExample() {
  const params = new URLSearchParams(location.search);
  const [step, view] = useState(Math.max(0, pages.indexOf(params.get('step'))));
  const [choice, choose] = useState(params.get('plan') === 'direct' ? 0 : 1);
  const [attempt, load] = useState(params.get('sample') === 'fixed' ? 1 : 0);
  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.set('step', pages[step]);
    url.searchParams.set('plan', choice ? 'queue' : 'direct');
    url.searchParams.set('sample', attempt ? 'fixed' : 'first');
    history.replaceState(null, '', url);
  }, [step, choice, attempt]);
  const [selected, select] = useState('services/signup.ts');
  const [locationCode, open] = useState(null);
  const plan = plans[choice],
    snapshot = samples[attempt];
  const index = projectIndex(plan);
  const file = index.files.get(selected) ?? index.files.get('services/signup.ts');
  const rows = compare(plan, snapshot);
  const count = rows.filter((row) => row.state === 'matched').length;
  function show(next) {
    view(next);
    open(null);
  }
  return (
    <div className="architectureExample">
      <nav>
        <a href="./" aria-label="Главная TRACE">
          <TraceBrand />
        </a>
        <Choice names={labels} value={step} change={show} label="Этапы разбора" />
        <a href="?view=studio&example=signup" className="startAgent">
          Обсудить с ИИ <ArrowRight />
        </a>
      </nav>
      <div className="exampleBody">
        <small>Учебный проект · accounts-api · без запросов к ИИ</small>
        {step === 0 ? (
          <>
            <h1>
              Что будет, если почта недоступна<span>?</span>
            </h1>
            <p>Пользователь уже сохранён. Должна ли регистрация ждать отправки письма?</p>
            <Choice
              names={['Прямой вызов', 'Через очередь']}
              value={choice}
              change={choose}
              label="Выбрать план"
            />
            <div className="lessonComment">
              <AgentAvatar i={0} />
              <p>
                {choice === 0
                  ? 'signup ждёт sendEmail до создания сессии. Если отправка завершится ошибкой, пользователь останется в базе без сессии.'
                  : 'signup передаёт задание в очередь. Отправку можно повторить отдельно. Нужно защититься от повторной доставки.'}
              </p>
            </div>
            <Overview
              title="Выбранный план"
              index={index}
              files={[...index.files.values()]}
              file={file}
              layer="call"
              go={select}
            />
            <div className="exampleNext">
              <div>
                <strong>{file.path}</strong>
                <p>
                  Входящие · {file.incoming.length}　Исходящие · {file.outgoing.length}
                </p>
              </div>
              <button
                className="accent"
                onClick={() => {
                  load(0);
                  show(1);
                }}
              >
                Сверить с кодом <ArrowRight />
              </button>
            </div>
          </>
        ) : (
          <>
            <h1>{step === 1 ? 'Что изменилось в коде?' : 'Как связаны файлы?'}</h1>
            <p>
              {step === 1
                ? 'Сопоставьте утверждённые связи с двумя снимками кода. Выберите связь, чтобы увидеть место вызова.'
                : 'Выберите файл или найдите функцию. Подробности и места вызовов откроются под схемой.'}
            </p>
            <Choice
              names={['Попытка 1', 'Исправление']}
              label="Снимок кода"
              value={attempt}
              change={(i) => {
                load(i);
                open(null);
              }}
            />
            {step === 1 ? (
              <>
                <div className="exampleNext">
                  <strong>План · {choice ? 'через очередь' : 'прямой вызов'}</strong>
                  <span>
                    Совпало {count} из {rows.length} связей
                  </span>
                </div>
                <ReviewMap
                  key={attempt}
                  onSelectionChange={() => open(null)}
                  rows={rows}
                  site={(row) => locationFor(snapshot, row)}
                  onOpen={(loc) => {
                    open(loc);
                    requestAnimationFrame(() =>
                      document.querySelector('.exampleCode')?.scrollIntoView({ block: 'nearest' }),
                    );
                  }}
                />
                {locationCode && (
                  <div className="exampleCode">
                    <strong>
                      {locationCode.file} · {locationCode.line}
                    </strong>
                    <pre>
                      {locationCode.code.split('\n').map((line, i) => (
                        <span key={i} className={i + 1 === locationCode.line ? 'hot' : ''}>
                          {i + 1} {line}
                          {'\n'}
                        </span>
                      ))}
                    </pre>
                  </div>
                )}
                <div className="exampleNext">
                  <p>
                    В обоих снимках очередь имитируется синхронно. Отказ почты и повторные отправки нужно
                    проверить тестами.
                  </p>
                  <button className="soft" onClick={() => show(2)}>
                    Карта проекта <ArrowRight />
                  </button>
                </div>
              </>
            ) : (
              <ProjectMap key={attempt} fallback={snapshot} overview={(props) => <Overview {...props} />} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
