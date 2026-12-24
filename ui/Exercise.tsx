import { useState } from 'react';
import { ExerciseReview, guidance, labels, useExerciseReview } from './ExerciseReview.js';
import { TraceBrand } from './TraceBrand.js';
import type { ShowcaseStep } from '../scripts/showcase-data.js';
import { CashbackProbe } from './CashbackProbe.js';
import { ReviewReport } from './ReviewReport.js';

// Only this exact build-time fixture is bundled. No project picker, upload, or live API.
const source = import.meta.glob<string>('../.trace/showcase-data.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const steps: ShowcaseStep[] = JSON.parse(source['../.trace/showcase-data.json']);
export function Exercise() {
  const review = useExerciseReview();
  const [input, setInput] = useState('1000');
  const [index, select] = useState(() => {
    const value = new URLSearchParams(location.search).get('exercise');
    return value && /^[0-3]$/.test(value) ? Number(value) : 2;
  });
  function show(next: number) {
    const url = new URL(location.href);
    url.searchParams.set('exercise', String(next));
    history.replaceState(null, '', url);
    select(next);
    window.scrollTo(0, 0);
  }
  const { report, files } = steps[index];
  return (
    <div className="rv rv-demo">
      <header className="top">
        <div className="wrap">
          <a className="brand" href="./" aria-label="На главную TRACE"><TraceBrand /></a>
          <div className="project"><strong>cashback-service</strong></div>
          <div className="live">Учебный проект</div>
          <a className="rv-switch" href={'?view=studio&exercise=' + index}>Studio</a>
          <a className="rv-switch" href="?view=plans" aria-label="План и вызовы">
            <span>План<span className="rv-plan-detail"> и вызовы</span></span>
          </a>
          <a className="rv-switch" href="?view=studio&github=1">
            Карта GitHub
          </a>
          <a className="rv-switch" href="https://github.com/bober131222/trace/blob/main/docs/project-review.md">
            Локальное ревью
          </a>
        </div>
      </header>
      <main className="wrap">
        <div className="rv-head">
          <div>
            <div className="rv-context">Ревью · 0{index + 1} / 04</div>
            <h1>{report.title}</h1>
            <p className="exercise-guidance">{guidance[index]}</p>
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
          probe={(open) => <CashbackProbe {...{ index, open, input, setInput }} />}
          exercise={
            <ExerciseReview
              {...review}
              index={index}
              show={show}
              canApprove={report.testRun.status === 'passed' && !report.criteria?.changed}
            />
          }
        />
      </main>
    </div>
  );
}
