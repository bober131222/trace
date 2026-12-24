import React, { useEffect, useRef } from 'react';
import { ArrowRight, Check, ChevronRight, MessageCircle, X, StickyNote } from 'lucide-react';
import { AgentAvatar } from './AgentAvatar';
import { linkName } from './decisions';
import { title } from './state';

export function Discussion({
  thread,
  change,
  plan,
  index,
  actor,
  model,
  missing,
  includeMissing,
  context,
  history,
  busy,
  locked,
  stop,
  ask,
  onFocus,
  showOption,
  current,
  onClose,
  conflict,
}) {
  const input = useRef();
  const end = useRef();
  useEffect(() => {
    if (!missing.length) input.current?.focus({ preventScroll: true });
  }, [thread.focus, missing.length]);
  useEffect(() => {
    if (thread.turns.length) end.current?.scrollIntoView({ block: 'nearest' });
  }, [thread.turns.length]);
  const { focus, turns } = thread;
  const linked = plan.edges.filter((e) => e.from === focus.from || e.to === focus.from);
  const question = thread.question.trim();
  return (
    <section className="discussion" aria-label="Обсуждение на холсте">
      <div className="line author">
        <AgentAvatar i={index} />
        <h2>{actor.name}</h2>
        <button className="icon" aria-label="Свернуть обсуждение" onClick={onClose}>
          <X />
        </button>
      </div>
      <div className="threadTarget">
        <small>{focus.to ? 'Обсуждаем связь' : 'Обсуждаем узел'}</small>
        <h3>{linkName(plan, focus)}</h3>
        {!focus.to && !!linked.length && (
          <details>
            <summary>Связи узла · {linked.length}</summary>
            {linked.map((e, i) => (
              <button className="row" key={i} disabled={locked} onClick={() => onFocus(e)}>
                {linkName(plan, e)}
                <ChevronRight />
              </button>
            ))}
          </details>
        )}
      </div>
      <div className="threadBody" aria-live="polite">
        {!turns.length && (
          <p>Спросите о рисках или предложите другой путь. Сравнить варианты можно до изменения плана.</p>
        )}
        {turns.map((t, i) => (
          <div key={i} className="turn">
            <p className="asked">{t.question}</p>
            <p>{t.message}</p>
            {t.tradeoff && <p className="tradeoff">{t.tradeoff}</p>}
            {t.problem && (
              <p className="tradeoff" role="alert">
                {t.problem}
              </p>
            )}
            {t.option && (
              <button
                className="soft"
                disabled={busy || conflict}
                aria-pressed={current === t}
                onClick={() => showOption(t)}
              >
                Вариант {t.number} · сравнить <ArrowRight />
              </button>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      {current ? (
        <small>Сравните схемы на холсте. Чтобы задать следующий вопрос, нажмите «К обсуждению».</small>
      ) : (
        <form
          className="askBox"
          onSubmit={(e) => {
            e.preventDefault();
            if (!locked && !missing.length && question) ask();
          }}
        >
          {missing.length > 0 ? (
            <>
              <small>В контексте нет выбранных для обсуждения узлов.</small>
              <button type="button" className="soft" disabled={locked} onClick={includeMissing}>
                Включить в контекст · {missing.map(title).join(', ')}
              </button>
            </>
          ) : (
            <>
              <details>
                <summary>В запросе · {context.length} узл.</summary>
                {context.map((n) => (
                  <small key={n.id}>
                    {title(n)} · {n.file || 'Без файла'}
                  </small>
                ))}
              </details>
              {actor.ids.length > (focus.to ? 2 : 1) && (
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={thread.wider}
                    onChange={(e) => change({ wider: e.target.checked, history: false })}
                  />
                  Все отмеченные узлы
                </label>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={thread.include}
                  onChange={(e) => change({ include: e.target.checked, history: false })}
                />
                С фрагментами кода
              </label>
              {history.length > 0 && (
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={thread.history}
                    onChange={(e) => change({ history: e.target.checked })}
                  />
                  Передать вопросы и ответы · {history.length}
                </label>
              )}
            </>
          )}
          <textarea
            aria-label="Вопрос на холсте"
            ref={input}
            value={thread.question}
            rows={3}
            maxLength={8192}
            disabled={locked}
            placeholder="Что произойдёт при сбое?"
            onChange={(e) => change({ question: e.target.value })}
          />
          {busy ? (
            <button type="button" className="soft" onClick={stop}>
              Остановить запрос
            </button>
          ) : (
            <button className="accent" disabled={locked || missing.length > 0 || !question || !model}>
              Проверить вопрос <ArrowRight />
            </button>
          )}
          <small>
            {model || 'Выберите модель в панели агента'} · Обсуждение хранится до изменения плана или смены
            профиля в этой вкладке.
          </small>
        </form>
      )}
    </section>
  );
}

export function Comparison({ item, plan, answer, onFlip, more, original, conflict, options, onPreview }) {
  const option = item;
  return (
    <div className="proposal comparison" onPointerDown={(e) => e.stopPropagation()}>
      <div className="line compareHead">
        <b>
          {item.number ? 'Вариант ' + item.number : 'Предложение'} · {item.author}
        </b>
        <div role="group" aria-label="Сравнить схемы" className="compareSwitch">
          <button aria-pressed={original} onClick={() => onFlip(true)}>
            Сейчас
          </button>
          {options?.length > 1 ? (
            options.map((t) => (
              <button
                key={t.number}
                aria-label={'Показать вариант ' + t.number}
                aria-pressed={!original && t === item.turn}
                disabled={conflict}
                onClick={() => onPreview(t)}
              >
                {t.number}
              </button>
            ))
          ) : (
            <button aria-pressed={!original} onClick={() => onFlip(false)}>
              Вариант
            </button>
          )}
        </div>
      </div>
      {conflict && <b role="alert">Схема или источник изменились. Отклоните вариант и повторите запрос.</b>}
      <div className="compareBody" key={item.number}>
        <p>{item.message}</p>
        {item.tradeoff && <p className="tradeoff">{item.tradeoff}</p>}
        <div className="edgeChanges">
          {option.removedLinks.map((e, i) => (
            <del key={i}>− {linkName(plan, e)}</del>
          ))}
          {option.added.map((e, i) => (
            <ins key={i}>+ {linkName(option.graph, e)}</ins>
          ))}
          {option.fresh.map((id) =>
            option.added.some((e) => e.from === id || e.to === id) ? null : (
              <ins key={id}>+ {linkName(option.graph, { from: id })}</ins>
            ),
          )}
        </div>
      </div>
      <div className="line compareActions">
        <button className="soft" onClick={() => answer(false)}>
          Отклонить
        </button>
        {more && (
          <button className="link" onClick={more}>
            <MessageCircle />К обсуждению
          </button>
        )}
        <button className="primary" disabled={original || conflict} onClick={() => answer(true)}>
          <Check />
          Применить
        </button>
      </div>
    </div>
  );
}

export function Receipt({ item, review, pin, close }) {
  return (
    <section className="receipt">
      <div className="line">
        <b>План изменён</b>
        <button className="icon" aria-label="Скрыть решение" onClick={close}>
          <X />
        </button>
      </div>
      <p>{item.message}</p>
      <button className="soft" onClick={review}>
        Сверить с кодом <ArrowRight />
      </button>
      <button className="link" onClick={pin}>
        <StickyNote />
        Сохранить вывод в заметке
      </button>
    </section>
  );
}
