import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { api } from './workspace';
import { readReply } from './personal';

export function PersonalOptions({ actor, update, locked }) {
  return (
    <>
      {actor.mode === 'codex' ? (
        <>
          <label>
            Модель Codex
            <input
              list="codex-models"
              disabled={locked}
              placeholder="По умолчанию в Codex"
              value={actor.codexModel ?? ''}
              maxLength={100}
              onChange={(e) => update({ codexModel: e.target.value })}
            />
            <datalist id="codex-models">
              <option value="gpt-6-luna">Luna</option>
              <option value="gpt-6.2-sol">Sol</option>
              <option value="gpt-6.3-astra">Astra</option>
            </datalist>
          </label>
          <label className="budget">
            Запросы за 24 ч
            <select
              aria-label="Запросы за 24 ч"
              disabled={locked}
              value={actor.requestLimit ?? 3}
              onChange={(e) => update({ requestLimit: Number(e.target.value) })}
            >
              {[1, 3, 5, 10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  До {n}
                </option>
              ))}
            </select>
          </label>
          <small>Выберите доступную модель или введите её ID из /model в Codex. Вход через ChatGPT.</small>
        </>
      ) : (
        <small>Выберите модель в своём чате. Скопируйте запрос и вставьте ответ сюда.</small>
      )}
      <label className="budget">
        Предел запроса
        <select
          aria-label="Предел запроса"
          disabled={locked}
          value={actor.limit || 4000}
          onChange={(e) => update({ limit: Number(e.target.value) })}
        >
          {[4000, 8000, 12000].map((n) => (
            <option value={n} key={n}>
              {n.toLocaleString('ru')} знаков
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
export function PersonalReview({ data, actor, send, preview }) {
  const codex = actor.mode === 'codex';
  const [auth, setAuth] = useState();
  const [error, warn] = useState('');
  const [answer, set] = useState('');
  const [copied, mark] = useState(false);
  const prompt = useRef();
  const [attempt, check] = useState(0);
  const limit = actor.limit || 4000,
    over = data.text.length > limit;
  const model = actor.codexModel?.trim() || 'default';
  const used = actor.usage.filter(
    (u) => u.model.startsWith('codex/') && Date.parse(u.at) > Date.now() - 86400000,
  ).length;
  const allowed = actor.requestLimit ?? 3;
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model);
  useEffect(() => {
    if (!codex || over) return;
    const ctrl = new AbortController();
    setAuth(null);
    api('studio/codex', undefined, ctrl.signal)
      .then(setAuth)
      .catch((e) => {
        if (!ctrl.signal.aborted) setAuth({ ready: false, message: e.message });
      });
    return () => ctrl.abort();
  }, [attempt, codex, over]);
  return (
    <>
      <p>
        {actor.name} · {data.selected.nodes.length} узл. · {data.text.length.toLocaleString('ru')} из{' '}
        {limit.toLocaleString('ru')} знаков
      </p>
      <textarea
        ref={prompt}
        aria-label="Текст запроса"
        className="mono"
        rows={7}
        readOnly
        value={data.text}
      />
      {over ? (
        <p role="alert">Превышен предел. Уберите часть узлов, выключите код или измените предел запроса.</p>
      ) : codex ? (
        <>
          <p>
            Один запрос в OpenAI через Codex · {model === 'default' ? 'модель по умолчанию' : model}.
            Проверьте текст на секреты. Служебные инструкции CLI и ответ тоже могут расходовать лимит.
            Оставшуюся квоту смотрите в Codex.
          </p>
          <p>
            Запуски этого агента за последние 24 ч · {used} из {allowed}. Это предел TRACE для проекта.
            Ошибки тоже учитываются.
          </p>
          {!valid && <p role="alert">Проверьте ID модели.</p>}
          <p role="status">{auth?.message || 'Проверяем вход в Codex…'}</p>
          {auth && !auth.ready && (
            <button className="soft" onClick={() => check(attempt + 1)}>
              Проверить вход ещё раз
            </button>
          )}
          <button
            disabled={!auth?.ready || !valid || used >= allowed}
            className="accent"
            onClick={() => send(model)}
          >
            Отправить в Codex
          </button>
        </>
      ) : (
        <>
          <p>
            Проверьте текст на секреты. Вставьте его в новый чат и выберите модель там. Расход учитывается в
            вашем чате, TRACE его не видит.
          </p>
          <div className="two">
            <button
              className="accent"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(data.text);
                  mark(true);
                  warn('');
                } catch {
                  prompt.current.select();
                  warn('Текст выделен. Скопируйте его вручную.');
                }
              }}
            >
              <Copy size={15} />
              {copied ? 'Скопировано' : 'Скопировать'}
            </button>
            <a className="chatLink" href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">
              ChatGPT <ArrowUpRight size={16} />
            </a>
          </div>
          <label>
            Ответ чата в JSON
            <textarea
              rows={4}
              maxLength={34000}
              value={answer}
              onChange={(e) => {
                set(e.target.value);
                warn('');
              }}
              placeholder="Вставьте ответ целиком"
            />
          </label>
          <button
            className="primary"
            disabled={!answer.trim()}
            onClick={() => {
              try {
                preview(readReply(answer, data));
              } catch (e) {
                warn(e.message);
              }
            }}
          >
            Показать на холсте
          </button>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </>
  );
}
