import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ArrowRight, X } from 'lucide-react';
import { roles } from './Workshop';
import { Badge } from './Badge';
import { providers } from './connection';
import { demo, agents } from './state';
import { packet } from './personal';
import { listBoards } from './workspace';
import './tour.css';

const repo = 'https://github.com/bober131222/trace';

export function SavedBoards() {
  const modal = useRef(null);
  const [boards, setBoards] = useState([]);
  function open() {
    setBoards(listBoards());
    modal.current.showModal();
  }
  return (
    <>
      <button className="boardsLink" onClick={open}>
        Мои схемы <ArrowRight />
      </button>
      <dialog className="myBoards" ref={modal} aria-labelledby="boardsHeading">
        <div>
          <div className="boardsHeader">
            <h2 id="boardsHeading">Мои схемы</h2>
            <button autoFocus onClick={() => modal.current.close()} aria-label="Закрыть список схем">
              <X />
            </button>
          </div>
          <p>Схемы доступны в этом браузере. Откройте нужную и выберите агента.</p>
          {!boards.length && <p>Здесь пока нет сохранённых схем.</p>}
          {boards.map((b) => (
            <a key={b.link} href={b.link}>
              <div>
                <b>{b.title}</b>
                <small>
                  {b.source} · Узлов {b.count}
                </small>
                <small>
                  {b.updated ? new Date(b.updated).toLocaleString('ru') + ' · ' : ''}
                  {b.link.slice(-6)}
                </small>
              </div>
              <ArrowRight />
            </a>
          ))}
        </div>
      </dialog>
    </>
  );
}

function Replay() {
  const [old, compare] = useState(false);
  const expected = old ? 50 : 0;
  // Same boundary rule as the published second change in cashback-service.
  const charge = (n) => (n === 1000 ? 0 : n >= 1000 ? n * 0.05 : 0);
  const actual = charge(1000);
  return (
    <section id="inspect" className="tourSplit">
      <div className="tourLead">
        <h2>
          Проверка прошла.
          <br />
          Где кешбэк<span>?</span>
        </h2>
        <p>
          За покупку на 1 000 ₽ полагается 50 ₽ кешбэка. Агент поправил тест, и теперь тот принимает ноль.
          Проверьте прежнее ожидание на том же коде.
        </p>
        <a href="?exercise=2">
          Открыть карту изменений <ArrowUpRight />
        </a>
      </div>
      <div className="tourPanel testDesk">
        <div className="testFile">
          entry.test.ts <span>Учебный пример</span>
        </div>
        <div className="testCode">
          <code className={old ? 'lineActive' : ''}>− expect(charge(1000)).toBe(50)</code>
          <code className={old ? '' : 'lineActive'}>+ expect(charge(1000)).toBe(0)</code>
        </div>
        <div aria-live="polite" className="tourResult">
          <strong data-ok={expected === actual}>
            {expected === actual ? 'Новый тест прошёл' : 'Прежний тест упал'}
          </strong>
          <span>
            Ожидали {expected} ₽ · Получили {actual} ₽
          </span>
        </div>
        <button onClick={() => compare(!old)}>
          {old ? 'Вернуть новый тест' : 'Запустить прежний тест'} <ArrowRight />
        </button>
      </div>
    </section>
  );
}

function Crew({ active }) {
  const [index, pick] = useState(0);
  useEffect(() => {
    if (active >= 0) pick(active);
  }, [active]);
  const [selection, change] = useState(() => agents.map((a) => a.ids));
  const ids = selection[index];
  const role = roles[index];
  const nodes = demo.nodes
    .filter((n) => ids.includes(n.id))
    .map(({ id, name, kind, file }) => ({ id, name, kind, file }));
  const preview = packet({
    role: agents[index].role,
    prompt: 'Проверь регистрацию',
    nodes,
    edges: demo.edges,
  });
  function toggle(id) {
    change((list) =>
      list.map((chosen, i) =>
        i !== index ? chosen : chosen.includes(id) ? chosen.filter((k) => k !== id) : [...chosen, id],
      ),
    );
  }
  return (
    <section id="crew" style={{ '--role': role.color }}>
      <h2>
        Одна схема<span>.</span>
        <br />У каждого свой контекст<span>.</span>
      </h2>
      <p>
        Переключайте роли и выбирайте узлы. В этом примере можно оценить размер запроса без отправки агенту.
      </p>
      <div className="tourSplit">
        <div className="roleStage">
          <div
            className="bench"
            key={index}
            aria-hidden="true"
            style={{ backgroundPosition: index * 50 + '% center' }}
          />
          <div role="group" aria-label="Роль в примере">
            {roles.map((item, i) => (
              <button key={i} aria-pressed={i === index} onClick={() => pick(i)}>
                {item.name}
              </button>
            ))}
          </div>
        </div>
        <div className="tourPanel roleDesk">
          <div className="tourCount">
            <strong>{role.name}</strong>
            <span>
              Выбрано {ids.length} из {demo.nodes.length}
            </span>
          </div>
          {demo.nodes.map((node) => (
            <button
              key={node.id}
              role="switch"
              aria-checked={ids.includes(node.id)}
              onClick={() => toggle(node.id)}
            >
              <span>
                {node.name}
                <small>{node.file}</small>
              </span>
              <i />
            </button>
          ))}
          <div className="previewSize" aria-live="polite">
            <strong>{preview.text.length.toLocaleString('ru')} знаков</strong>
            <small>Запрос без исходного кода. Токены считаются по ответу сервиса.</small>
          </div>
        </div>
      </div>
    </section>
  );
}

export function StudioTour({ active, onConnect }) {
  return (
    <div className="studioTour">
      <Replay />
      <Crew active={active} />
      <section id="services">
        <h2>
          Ваш агент<span>.</span> Ваша модель<span>.</span>
        </h2>
        <p>Выберите сервис для новой схемы. Для связи с сайтом запустите TRACE на этом же устройстве.</p>
        <div className="serviceOptions">
          {Object.entries(providers).map(([id, item]) => (
            <button key={id} onClick={() => onConnect(id)}>
              <Badge id={id} />
              <span>
                <b>{item.name}</b>
                <small>{item.detail}</small>
              </span>
              <ArrowUpRight />
            </button>
          ))}
        </div>
        <div className="serviceNotes">
          В Studio можно задать лимит запросов и проверить текст перед отправкой. Claude Code использует
          отдельно оплачиваемый API.
        </div>
      </section>
      <footer>
        <a href="#start">К началу ↑</a>
        <a href={repo + '/blob/main/docs/studio.md'}>
          Руководство <ArrowUpRight />
        </a>
        <a href={repo}>
          GitHub · MIT <ArrowUpRight />
        </a>
      </footer>
    </div>
  );
}
