import { useState } from 'react';
import { GitFork, FolderGit2, ArrowRight, CirclePlay } from 'lucide-react';
import type { ShowcaseStep } from '../scripts/showcase-data.js';
import { ReviewReport } from './ReviewReport.js';

// Only this exact build-time fixture is bundled. No project picker, upload, or live API.
const source = import.meta.glob<string>('../.trace/showcase-data.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const steps: ShowcaseStep[] = JSON.parse(source['../.trace/showcase-data.json']);
const labels = ['Исходный тест', 'Ошибка на границе', 'Тест изменён', 'Исправление'];
const guidance = [
  'За покупку ровно на 1 000 ₽ положено 50 ₽ кешбэка. Исходный тест зафиксирован.',
  'Выберите новую стрелку к decline(). При сумме ровно 1 000 ₽ код отказывает в начислении.',
  'Сравните два ожидания. Тест теперь принимает 0 ₽. Посмотрите, какая ветка появилась в charge().',
  'Снова ожидаем 50 ₽. Отказ срабатывает только при сумме ниже порога. Прежнее условие сохранилось.',
];
export function Exercise() {
  const [index, show] = useState(() => {
    const value = new URLSearchParams(location.search).get('exercise');
    return value && /^[0-3]$/.test(value) ? Number(value) : 2;
  });
  const { report, files } = steps[index];
  return (
    <div className="rv rv-demo">
      <header className="top">
        <div className="wrap">
          <div className="brand">
            <GitFork />
            TRACE
          </div>
          <div className="project">
            <FolderGit2 />
            cashback-service
          </div>
          <div className="live">Учебный проект</div>
          <a className="rv-switch" href={'?view=studio&exercise=' + index}>Studio</a>
          <a className="rv-switch" href="?view=plans">
            План и вызовы
          </a>
          <a className="rv-switch" href="https://bober131222.github.io/trace/video.html">
            <CirclePlay />
            Скринкаст
          </a>
          <a className="rv-switch" href="https://github.com/bober131222/trace#установка">
            Установить TRACE
          </a>
        </div>
      </header>
      <main className="wrap">
        <div className="rv-head">
          <div>
            <div className="rv-context">Упражнение · 0{index + 1} / 04</div>
            <h1>{report.title}</h1>
          </div>
          <div className="rv-tools">
            {labels.map((label, i) => (
              <button
                key={i}
                aria-pressed={i === index}
                className={index === i ? 'primary' : ''}
                onClick={() => show(i)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <ReviewReport
          key={index}
          report={report}
          files={files}
          query=""
          locked
          updating={false}
          act={async () => false}
          exercise={
            <section className="rv-panel rv-box">
              <h2>Что проверить</h2>
              <p>{guidance[index]}</p>
              <button className="primary" onClick={() => show((index + 1) % 4)}>
                {index === 3 ? 'К исходному тесту' : labels[index + 1]}
                <ArrowRight />
              </button>
              <p>
                Это сохранённые результаты локального Vitest. Браузер показывает готовые снимки. Загрузки кода
                и подключения к агенту здесь нет.
              </p>
            </section>
          }
        />
      </main>
    </div>
  );
}
