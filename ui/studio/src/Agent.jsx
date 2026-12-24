import { StudioIntro } from './StudioIntro';
import { reviewLink } from './exercise';
import { RequestDetails } from './RequestDetails';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Cpu,
  Download,
  Fingerprint,
  LockKeyhole,
  RefreshCw,
  Terminal,
  X,
  Waypoints,
  Command,
  Box,
} from 'lucide-react';
import { api, showcase } from './workspace';
import {
  providers,
  usageLink,
  isProvider,
  inspect,
  connectWindow,
  modelsOnly,
  execute,
  receiveWebsite,
} from './connection';
import './agent.css';

const icons = { chatgpt: Waypoints, codex: Terminal, claude: Command, ollama: Cpu };
const home = 'https://bober131222.github.io/trace/?view=studio';
const repo = 'https://github.com/bober131222/trace';
export function ManageUsage() {
  return (
    <a href={usageLink} target="_blank" rel="noopener noreferrer">
      Лимиты ChatGPT <ArrowUpRight size={13} />
    </a>
  );
}

function Frame({ children, back = true, close, intro = false }) {
  return (
    <div className="setup">
      <div className="setupBar">
        <a href={back ? reviewLink : home}>
          <span>
            <Box size={18} />
          </span>{' '}
          TRACE <em>/</em> Studio
        </a>
        {close ? (
          <button onClick={close} aria-label="Закрыть">
            <X size={18} />
          </button>
        ) : back ? (
          <a href={reviewLink}>
            К ревью <ArrowUpRight size={14} />
          </a>
        ) : (
          <small>127.0.0.1</small>
        )}
      </div>
      <div className={'setupStage' + (intro ? ' welcomeStage' : '')}>
        {intro && <StudioIntro />}
        <div className="setupCard">{children}</div>
      </div>
    </div>
  );
}

function Account({ provider, done, remote = false, back }) {
  const [session, set] = useState();
  const [busy, wait] = useState(false),
    [error, warn] = useState('');
  const [choice, pick] = useState(''),
    [fallback, link] = useState('');
  const [welcome, greet] = useState(false);
  const action = useRef(null);
  const first = provider === 'chatgpt';
  const cli = provider === 'codex';
  const label = providers[provider];
  const browserLogin = first || cli;
  const valid = session?.ready && session.models?.length > 0;
  const chosen = session?.models?.find((m) => m.id === choice);
  function finish(data) {
    set(data);
    if (!data.pending) link('');
    if (data.ready && first) {
      try {
        if (!localStorage.getItem('trace-plan-confirmed')) greet(true);
      } catch {
        greet(true);
      }
    }
  }
  async function run(fn) {
    action.current?.abort();
    const ctrl = (action.current = new AbortController());
    warn('');
    wait(true);
    try {
      await fn(ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) warn(e.message);
    } finally {
      if (!ctrl.signal.aborted) wait(false);
    }
  }
  const refresh = () => run(async (signal) => finish(await inspect(provider, signal)));
  useEffect(() => {
    refresh();
    return () => action.current?.abort();
  }, []);
  useEffect(() => {
    if (!session?.pending || busy || error) return;
    const t = setTimeout(refresh, 1400);
    return () => clearTimeout(t);
  }, [session, busy, error]);
  function login(account) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    run(async (signal) => {
      try {
        const result = await api('studio/' + provider + '/login', account ? { account } : {}, signal);
        const url = new URL(result.url);
        if (
          !['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin) ||
          url.username ||
          url.password
        )
          throw Error('Проверьте адрес входа в OpenAI.');
        if (tab && !tab.closed) tab.location.replace(url.href);
        else link(url.href);
        set({
          pending: true,
          message: 'Завершите вход в OpenAI. Список моделей загрузится автоматически.',
        });
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  }
  function stop() {
    run(async (signal) => {
      const result = await api('studio/' + provider + '/cancel', {}, signal);
      if (result.ok) {
        link('');
        set(null);
        finish(await inspect(provider, signal));
      }
    });
  }
  function logout() {
    run(async (signal) => {
      const result = await api('studio/chatgpt/logout', {}, signal);
      set(null);
      pick('');
      greet(false);
      if (!result.revoked) warn(result.message);
      finish(await inspect(provider, signal));
    });
  }
  if (welcome)
    return (
      <>
        <Badge id="chatgpt" />
        <h1>Вы используете план ChatGPT</h1>
        <p>
          Запросы агента в TRACE используют лимиты вашего плана или баланс кредитов. Управлять расходом
          можно в настройках ChatGPT.
        </p>
        <ManageUsage />
        <button
          className="accent"
          onClick={() => {
            try {
              localStorage.setItem('trace-plan-confirmed', '1');
            } catch {}
            greet(false);
          }}
        >
          Понятно
        </button>
      </>
    );
  return (
    <>
      <Badge id={provider} />
      <h1>{valid ? (remote ? 'Агент готов' : 'Выберите модель') : label.name}</h1>
      {remote && (
        <p>
          Запрос от <strong>bober131222.github.io</strong>. Разрешите подключение, только если сами открыли
          Studio.
        </p>
      )}
      {busy && !session?.pending && <p role="status">Проверяем подключение…</p>}
      {session?.message && <p role="status">{session.message}</p>}
      {error && <p role="alert">{error}</p>}
      {first && session?.active && (
        <small>{session.accounts?.find((a) => a.id === session.active)?.label}</small>
      )}
      {first && <ManageUsage />}
      {session?.pending ? (
        <>
          {fallback && (
            <a target="_blank" rel="noopener noreferrer" href={fallback}>
              Открыть вход в OpenAI ↗
            </a>
          )}
          <button className="soft" onClick={stop}>
            Отменить вход
          </button>
          {error && (
            <button className="soft" onClick={refresh}>
              Проверить вход
            </button>
          )}
        </>
      ) : (
        <>
          {valid && (
            <>
              {remote ? (
                <p>
                  На сайт передадим список моделей. Каждый запрос потребует отдельного подтверждения в этом
                  окне.
                </p>
              ) : (
                <ModelSelect models={session.models} value={chosen?.id || ''} change={pick} />
              )}
              <small>{label.cost}</small>
              <button
                className="accent"
                disabled={busy || (!remote && !chosen)}
                onClick={() =>
                  done({
                    provider,
                    revision: first ? session.revision : undefined,
                    accountId: first && !remote ? session.active : undefined,
                    accountLabel:
                      first && !remote
                        ? session.accounts?.find((a) => a.id === session.active)?.label
                        : undefined,
                    models: modelsOnly(session.models),
                    model: chosen?.id,
                  })
                }
              >
                {remote ? 'Передать список моделей' : 'Открыть Studio'} <ArrowRight size={16} />
              </button>
            </>
          )}
          {!valid &&
            !busy &&
            browserLogin &&
            session &&
            session.installed !== false &&
            (!session.active || first) && (
              <button className="whiteLogin" onClick={() => login()}>
                <Fingerprint size={18} />
                Продолжить с ChatGPT
              </button>
            )}
          {first && session?.active && (
            <button disabled={busy} className="soft" onClick={logout}>
              Выйти из ChatGPT в TRACE
            </button>
          )}
          {first && session?.accounts?.length > 0 && (
            <details>
              <summary>Другой аккаунт</summary>
              {session.accounts.map((a) => (
                <button key={a.id} disabled={busy} onClick={() => login(a.id)}>
                  {a.label}
                </button>
              ))}
              <button disabled={busy} onClick={() => login('new')}>
                Добавить аккаунт
              </button>
            </details>
          )}
          {!valid && !busy && (
            <a href={repo + '/blob/main/docs/studio.md'} target="_blank" rel="noopener noreferrer">
              Как подключить агента <ArrowUpRight size={14} />
            </a>
          )}
          <div className="line">
            <button disabled={busy} onClick={back}>
              {remote ? 'Отмена' : 'Другой агент'}
            </button>
            <button disabled={busy} onClick={refresh}>
              <RefreshCw size={14} /> Обновить
            </button>
          </div>
        </>
      )}
    </>
  );
}
function Badge({ id }) {
  const Icon = icons[id];
  return (
    <div className={'providerMark ' + id}>
      <Icon size={22} />
    </div>
  );
}
export function ModelSelect({ models, value, change, disabled = false }) {
  return (
    <label>
      Модель
      <select
        aria-label="Модель"
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        <option disabled value="">
          Выберите модель
        </option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Setup({ done, close, previous }) {
  const [provider, choose] = useState(isProvider(previous?.provider) ? previous.provider : 'chatgpt');
  const [step, stage] = useState('choose');
  const [catalog, save] = useState({}),
    [choice, pick] = useState('');
  const [port, address] = useState(previous?.port ?? '4317');
  const [error, warn] = useState('');
  const active = useRef();
  useEffect(() => () => active.current?.abort(), []);
  const back = () => {
    stage('choose');
    pick('');
    warn('');
  };
  async function begin() {
    if (!showcase) return stage('local');
    stage('wait');
    warn('');
    const ctrl = (active.current = new AbortController());
    try {
      const response = await connectWindow({ type: 'connect', provider }, port, ctrl.signal);
      const models = modelsOnly(response.models);
      if (!models.length) throw Error('Не удалось получить список моделей.');
      save({ models, revision: response.revision });
      stage('select');
    } catch (e) {
      if (!ctrl.signal.aborted) {
        stage('choose');
        warn(e.message);
      }
    }
  }
  return (
    <Frame intro={showcase && !close && step === 'choose'} close={step === 'choose' ? close : undefined}>
      {step === 'local' ? (
        <Account provider={provider} done={done} back={back} />
      ) : step === 'wait' ? (
        <>
          <Badge id={provider} />
          <h1>Открыт локальный TRACE</h1>
          <p>
            Завершите подключение в открывшемся окне. Если браузер не смог открыть 127.0.0.1, запустите
            TRACE на этом компьютере.
          </p>
          <button
            className="soft"
            onClick={() => {
              active.current?.abort();
              back();
            }}
          >
            Вернуться
          </button>
        </>
      ) : step === 'select' ? (
        <>
          <Badge id={provider} />
          <h1>Выберите модель</h1>
          <p>
            {providers[provider].name} · {providers[provider].cost}
          </p>
          <ModelSelect models={catalog.models} value={choice} change={pick} />
          <button
            className="accent"
            disabled={!choice}
            onClick={() => done({ provider, ...catalog, model: choice, port })}
          >
            Открыть Studio <ArrowRight size={16} />
          </button>
          <button className="soft" onClick={back}>
            Другой агент
          </button>
        </>
      ) : (
        <>
          <h1>Подключите агента</h1>
          <p>
            Для работы на холсте выберите агента и модель. В контекст войдут только отмеченные вами узлы.
          </p>
          <div className="providerChoices">
            {Object.entries(providers).map(([id, item]) => (
              <button
                key={id}
                aria-pressed={provider === id}
                onClick={() => {
                  choose(id);
                  warn('');
                }}
              >
                <Badge id={id} />
                <span>
                  <b>{item.name}</b>
                  <small>{item.detail}</small>
                </span>
                <i>{provider === id && <Check size={13} />}</i>
              </button>
            ))}
          </div>
          {showcase && (
            <div className="guide">
              <b>На этом компьютере должен работать TRACE</b>
              <p>
                Для первого запуска{' '}
                <a href={repo + '/archive/refs/heads/main.zip'}>
                  скачайте ZIP <Download size={12} />
                </a>{' '}
                и распакуйте его. В папке TRACE выполните команду с Node.js 22.13+ и npm.
              </p>
              <code>node scripts/connect.mjs</code>
              <details>
                <summary>Порт подключения · {port}</summary>
                <input
                  aria-label="Порт TRACE"
                  type="number"
                  min="1"
                  max="65535"
                  value={port}
                  onChange={(e) => address(e.target.value)}
                />
              </details>
            </div>
          )}
          {provider === 'claude' && (
            <small>
              Нужны установленный Claude Code и ANTHROPIC_API_KEY в окружении TRACE. Оплата отдельно от Pro
              и Max.
            </small>
          )}
          {error && <p role="alert">{error}</p>}
          <button className={provider === 'chatgpt' ? 'whiteLogin' : 'accent'} onClick={begin}>
            {provider === 'chatgpt' ? 'Продолжить с ChatGPT' : 'Подключить ' + providers[provider].name}
            <ArrowRight size={16} />
          </button>
          <small className="safeHint">
            <LockKeyhole size={13} />
            Ключи и токены хранятся на вашем устройстве
          </small>
        </>
      )}
    </Frame>
  );
}

function Approval({ job, signal, send }) {
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const { provider, model } = job;
  const stop = useRef();
  const [identity, identify] = useState(null);
  const [usage, record] = useState();
  useEffect(() => {
    if (provider !== 'chatgpt') return;
    const ctrl = new AbortController();
    inspect(provider, AbortSignal.any([ctrl.signal, signal]))
      .then((session) => {
        if (
          !session.ready ||
          session.pending ||
          session.revision !== job.revision ||
          !session.models.some((m) => m.id === model)
        ) {
          throw Error('Подключение ChatGPT изменилось. Войдите заново и проверьте модель.');
        }
        identify(
          session.accounts?.find((a) => a.id === session.active)?.label || 'Текущий аккаунт ChatGPT',
        );
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) warn(e.message);
      });
    return () => ctrl.abort();
  }, [provider, job.revision, signal, model]);
  async function submit() {
    if (stop.current) return;
    const ctrl = (stop.current = new AbortController());
    wait(true);
    try {
      const both = AbortSignal.any([signal, ctrl.signal]);
      const { projectId } = await api('workspace', undefined, both);
      const result = await execute(job, projectId, both, (receipt) => {
        record(receipt);
        send({ receipt });
      });
      send({ result });
    } catch (e) {
      warn(e.message);
      wait(false);
    }
  }
  return (
    <>
      <Badge id={provider} />
      <h1>Подтвердите запрос</h1>
      <p>
        От bober131222.github.io · {providers[provider].name} · {model}
      </p>
      <small>{providers[provider].cost} Ответ и счётчики токенов получит открытая вкладка сайта.</small>
      {provider === 'chatgpt' && !error && <b>{identity || 'Проверяем аккаунт…'}</b>}
      <RequestDetails request={provider === 'ollama' ? job.request : undefined} prompt={job.prompt} />
      {error && usage && (
        <small>
          Токены · вход {usage.input ?? '—'} / выход {usage.output ?? '—'}
        </small>
      )}
      {provider !== 'ollama' && (
        <small>Предел этого профиля · {String(job.requestLimit)} запусков за 24 ч</small>
      )}
      {error && <p role="alert">{error}</p>}
      {error && provider === 'chatgpt' && <ManageUsage />}
      {!error && (
        <button
          disabled={busy || (provider === 'chatgpt' && !identity)}
          className="accent"
          onClick={submit}
        >
          {busy ? 'Ждём ответ…' : 'Отправить агенту'}
        </button>
      )}
      <button
        className="soft"
        onClick={() => {
          stop.current?.abort();
          send({ error: error || 'Запрос отменён.' });
        }}
      >
        {error ? 'Вернуться в Studio' : 'Отменить'}
      </button>
    </>
  );
}
export function Connector() {
  const [connection, open] = useState();
  useEffect(() => {
    const ctrl = new AbortController();
    receiveWebsite(open, ctrl.signal);
    return () => ctrl.abort();
  }, []);
  return (
    <Frame back={false}>
      {!connection ? (
        <>
          <Badge id="codex" />
          <h1>TRACE запущен</h1>
          <p>Подключайте агента из открытой Studio. Это окно можно закрыть.</p>
          <a href={home}>
            Открыть Studio <ArrowUpRight size={14} />
          </a>
        </>
      ) : connection.job.type === 'ask' ? (
        <Approval {...connection} />
      ) : (
        <Account
          provider={connection.job.provider}
          remote
          back={() => connection.send({ error: 'Подключение отменено.' })}
          done={({ models, revision }) => connection.send({ models, revision })}
        />
      )}
    </Frame>
  );
}
