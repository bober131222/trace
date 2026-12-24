import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { TraceBrand } from '../../TraceBrand';
import { useStory, Workshop } from './Workshop';
import { listBoards } from './workspace';
import { StudioTour, SavedBoards } from './StudioTour';
import { FlowPlayground } from './FlowPlayground';
import './start.css';

const repo = 'https://github.com/bober131222/trace';

function ReviewPreview() {
  const [changed, switchTest] = useState(true);
  return (
    <div className="storyComparison">
      <div className="storyTest">
        <b>Покупка на 1 000 ₽</b>
        <div role="group" aria-label="Версия теста">
          <button aria-pressed={!changed} onClick={() => switchTest(false)}>
            Было
          </button>
          <button aria-pressed={changed} onClick={() => switchTest(true)}>
            Стало
          </button>
        </div>
      </div>
      <div aria-live="polite">
        <code>
          expect(charge(1000)).toBe(<strong>{changed ? '0' : '50'}</strong>)
        </code>
        <p>
          {changed
            ? 'Тест прошёл. Теперь он допускает 0 ₽ кешбэка.'
            : 'Прежний тест падает. Он по-прежнему требует 50 ₽.'}
        </p>
      </div>
      <div className="startActions">
        <a href={repo + '#установка'}>
          Проверить свой проект <ArrowUpRight />
        </a>
        <a href="?exercise=2" className="startPrimary">
          Разобрать изменения <ArrowRight />
        </a>
      </div>
    </div>
  );
}

export function StartPage({ draft, edit, proceed, transferred, returning }) {
  const task = useRef(null);
  function focusTask() {
    task.current?.focus({ preventScroll: true });
    task.current?.scrollIntoView({ block: 'center' });
  }
  useEffect(() => {
    if (transferred || returning) {
      focusTask();
      return;
    }
    // The browser may already have looked for its anchor before the module loaded.
    const id = location.hash.slice(1);
    if (!['playground', 'crew', 'inspect', 'services', 'workshop', 'task'].includes(id)) return;
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, []);
  const [review, setReview] = useState(false);
  const story = useStory();
  function showReview(next) {
    window.scrollTo(0, 0);
    story.select(-1);
    setReview(next);
  }
  const [hasBoards] = useState(() => listBoards().length > 0);
  const next = () => proceed(draft.trim());
  return (
    <>
      <div id="start" className="startPage">
        <nav aria-label="Главное меню">
          <a href="./" aria-label="TRACE">
            <TraceBrand />
          </a>
          <div role="group" aria-label="Задача">
            <button aria-pressed={!review} onClick={() => showReview(false)}>
              Архитектура
            </button>
            <button aria-pressed={review} onClick={() => showReview(true)}>
              Ревью кода
            </button>
          </div>
          <div className="startLinks">
            <a href={repo} target="_blank" rel="noopener noreferrer">
              GitHub <ArrowUpRight />
            </a>
            <button
              className="taskLink"
              onClick={() => {
                if (review) {
                  showReview(false);
                  requestAnimationFrame(focusTask);
                } else focusTask();
              }}
            >
              Своя схема <ArrowRight />
            </button>
          </div>
        </nav>
        <main>
          {!review && <Workshop story={story} />}
          <section className={review ? 'startBrief reviewBrief' : 'startBrief'} id="task">
            {review ? (
              <h1>
                Тесты прошли.
                <br />А код верный<span>?</span>
              </h1>
            ) : (
              <h2>
                Вы описываете. TRACE рисует<span>.</span>
              </h2>
            )}
            <p>
              {review
                ? 'Сравните, что проверял тест до правки и что он пропускает теперь.'
                : 'Агент предложит схему приложения. Вы решите, какие связи оставить.'}
            </p>
            {review ? (
              <ReviewPreview />
            ) : (
              <form
                className="startComposer"
                onSubmit={(e) => {
                  e.preventDefault();
                  next();
                }}
              >
                <textarea
                  ref={task}
                  name="idea"
                  rows={2}
                  maxLength={2000}
                  aria-label="Задача для архитектора"
                  placeholder="Опишите задачу или начните с пустой схемы…"
                  value={draft}
                  onChange={(e) => edit(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      next();
                    }
                  }}
                />
                <div className="startActions">
                  <button type="button" onClick={() => proceed(undefined)}>
                    Открыть пример
                  </button>
                  <button type="submit" className="startPrimary">
                    Выбрать агента <ArrowRight />
                  </button>
                </div>
              </form>
            )}
            <div className="startFoot">
              {review ? (
                <span>Учебный проект · Без подключения к ИИ</span>
              ) : (
                <>
                  {transferred && (
                    <span>По ссылке перенесён только выбор сервиса. Введите задачу здесь.</span>
                  )}
                  {hasBoards && <SavedBoards />}
                  <span>Запрос уйдёт агенту только после вашего подтверждения.</span>
                  <div className="tourLinks">
                    <a href="#playground">Попробовать без ИИ ↓</a>
                    <a href="?view=studio&example=architecture">Сравнить архитектуру</a>
                    <a href="#services">Как подключиться</a>
                  </div>
                </>
              )}
            </div>
          </section>
        </main>
      </div>
      <FlowPlayground />
      <StudioTour active={story.active} pick={story.select} onConnect={(id) => proceed(draft.trim(), id)} />
    </>
  );
}
