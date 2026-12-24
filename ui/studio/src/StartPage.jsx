import React, { useEffect, useState } from 'react';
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
  const [checked, compare] = useState(false);
  return (
    <section className="startBrief reviewBrief" id="inspect">
      <h1>
        Что изменил
        <br />
        ваш агент<span>?</span>
      </h1>
      <p>Проверьте, как изменилась логика кода и какие ошибки теперь пропускают тесты.</p>
      <div className="storyComparison">
        <div className="storyTest">
          <b>Демо · entry.test.ts</b>
          <div role="group" aria-label="Версия теста">
            <button aria-pressed={!changed} onClick={() => switchTest(false)}>
              Было
            </button>
            <button
              aria-pressed={changed}
              onClick={() => {
                switchTest(true);
                compare(false);
              }}
            >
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
              ? 'После правки тест принимает 0 ₽ кешбэка за покупку на 1 000 ₽.'
              : 'До правки тест требовал начислить 50 ₽ за ту же покупку.'}
          </p>
          {checked && (
            <p className="replayResult">
              <b>Прежний тест упал</b>Ожидали 50 ₽ · Получили 0 ₽
            </p>
          )}
        </div>
        <div className="startActions">
          <button
            onClick={() => {
              compare(!checked);
              switchTest(checked);
            }}
          >
            {checked ? 'Вернуть новый тест' : 'Сравнить с прежним тестом'}
          </button>
          <a href="?exercise=2" className="startPrimary">
            Разобрать изменения <ArrowRight />
          </a>
        </div>
      </div>
      <a className="installLink" href={repo + '/blob/main/docs/install.md'}>
        Проверить свой проект <ArrowUpRight />
      </a>
    </section>
  );
}

export function StartPage({ login, example, github }) {
  const [review, setReview] = useState(location.hash === '#inspect');
  const story = useStory();
  const [hasBoards] = useState(() => listBoards().length > 0);
  useEffect(() => {
    const id = location.hash.slice(1);
    if (!['playground', 'crew', 'inspect', 'services', 'workshop', 'task'].includes(id)) return;
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, []);
  function showReview(next) {
    window.scrollTo(0, 0);
    history.replaceState(null, '', location.pathname + location.search + (next ? '#inspect' : ''));
    story.select(-1);
    setReview(next);
  }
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
            <button className="taskLink" onClick={() => login()}>
              Подключить ИИ <ArrowRight />
            </button>
          </div>
        </nav>
        <main>
          {review ? (
            <ReviewPreview />
          ) : (
            <>
              <section className="launchProject" id="task">
                <h1>
                  Ваш код на одной схеме<span>.</span>
                </h1>
                <p>
                  Откройте репозиторий с GitHub и проследите связи между файлами и функциями прямо в
                  браузере.
                </p>
                <div className="launchActions">
                  <button onClick={github}>
                    Открыть проект <ArrowRight />
                  </button>
                  <a href="?view=studio&example=architecture">
                    Сравнить архитектуру <ArrowUpRight />
                  </a>
                </div>
                {hasBoards && <SavedBoards />}
              </section>
              <Workshop />
            </>
          )}
        </main>
      </div>
      {!review && <FlowPlayground openExample={example} />}
      <StudioTour active={story.active} pick={story.select} onConnect={login} review={review} />
    </>
  );
}
