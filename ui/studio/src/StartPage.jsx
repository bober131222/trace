import { OrderMap } from './OrderMap';
import React, { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { TraceBrand } from '../../TraceBrand';
import { useStory, Workshop } from './Workshop';
import { listBoards } from './workspace';
import { StudioTour, SavedBoards } from './StudioTour';
import { FlowPlayground } from './FlowPlayground';
import './start.css';

const repo = 'https://github.com/bober131222/trace';
const architectureLinks = ['architecture', 'crew', 'playground'];

function ReviewPreview() {
  const [changed, switchTest] = useState(true);
  const [checked, compare] = useState(false);
  return (
    <section className="startBrief" id="inspect">
      <h2>Куда пропал кешбэк<span>?</span></h2>
      <p>За покупку на 1 000 ₽ полагается 50 ₽ кешбэка. После правки агента клиент получает ноль, а тест проходит.</p>
      <div className="storyComparison">
        <div className="storyTest">
          <b>Другой пример · entry.test.ts</b>
          <div role="group" aria-label="Версия теста">
            <button aria-pressed={!changed} onClick={() => { switchTest(false); compare(false); }}>
              Было
            </button>
            <button aria-pressed={changed} onClick={() => { switchTest(true); compare(false); }}>
              Стало
            </button>
          </div>
        </div>
        <div aria-live="polite">
          <code>expect(charge(1000)).toBe(<strong>{changed ? '0' : '50'}</strong>)</code>
          <p>{changed ? 'Теперь тест принимает 0 ₽.' : 'Исходный тест требовал начислить 50 ₽.'}</p>
          {checked && (
            <p className="replayResult">
              <b>Прежний тест упал</b>Ожидали 50 ₽ · Получили 0 ₽
            </p>
          )}
        </div>
        <div className="startActions">
          <button onClick={() => { compare(!checked); switchTest(checked); }}>
            {checked ? 'Вернуть новый тест' : 'Сравнить с прежним тестом'}
          </button>
          <a href="?exercise=2" className="startPrimary">
            Найти ошибку в коде <ArrowRight />
          </a>
        </div>
      </div>
    </section>
  );
}

export function StartPage({ login, example, github }) {
  const studio = new URLSearchParams(location.search).get('view') === 'studio';
  const [review, setReview] = useState(() =>
    location.hash === '#inspect' || (!studio && !architectureLinks.includes(location.hash.slice(1))),
  );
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
    history.replaceState(null, '', location.pathname + location.search + (next ? (studio ? '#inspect' : '') : '#architecture'));
    setReview(next);
  }
  return (
    <>
      <div id="start" className="startPage">
        <nav aria-label="Главное меню">
          <a href="./" aria-label="TRACE"><TraceBrand /></a>
          <div role="group" aria-label="Задача">
            <button aria-pressed={review} onClick={() => showReview(true)}>Ревью кода</button>
            <button aria-pressed={!review} onClick={() => showReview(false)}>Архитектура</button>
          </div>
          <div className="startLinks">
            <a href={repo} target="_blank" rel="noopener noreferrer">GitHub <ArrowUpRight /></a>
            <button className="taskLink" onClick={() => login()}>Подключить ИИ <ArrowRight /></button>
          </div>
        </nav>
        <main>
          <section className="launchProject" id="task">
            {review ? (
              <>
                <h1>Что изменил ИИ в коде<span>?</span></h1>
                <p>ИИ меняет десятки файлов за минуту. TRACE собирает похожие правки вместе и показывает, что проверить первым. Попробуйте на заказе с доставкой — в нём изменён 21 файл.</p>
                <div className="launchActions">
                  <a className="launchPrimary" href="?exercise=9">Разобрать демо <ArrowRight /></a>
                  <button className="launchSecondary" onClick={github}>Карта GitHub <ArrowUpRight /></button>
                </div>
              </>
            ) : (
              <>
                <h1>Ваш код на одной схеме<span>.</span></h1>
                <p>Откройте репозиторий с GitHub и проследите связи между файлами и функциями прямо в браузере.</p>
                <div className="launchActions">
                  <button onClick={github}>Карта GitHub <ArrowRight /></button>
                  <a href="?view=studio&example=architecture">Сравнить архитектуру <ArrowUpRight /></a>
                </div>
              </>
            )}
            {review && (
              <a className="installLink" href={repo + '/blob/main/docs/project-review.md'}>
                Проверить свой проект · локально с Vitest 4 <ArrowUpRight />
              </a>
            )}
            {hasBoards && <SavedBoards />}
          </section>
          <Workshop review={review} />
          {review && <OrderMap />}
          {review && <ReviewPreview />}
        </main>
      </div>
      {!review && <FlowPlayground openExample={example} />}
      <StudioTour active={story.active} pick={story.select} onConnect={login} review={review} />
    </>
  );
}
