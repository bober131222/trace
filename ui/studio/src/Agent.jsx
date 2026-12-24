import { GitHubPicker } from './GitHubPicker';
import { StartPage } from './StartPage';
import { StudioIntro, CableArt } from './StudioIntro';
import { reviewLink, exercise, comparePrevious } from './exercise';
import { RequestDetails } from './RequestDetails';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, RefreshCw, X, Copy, Check } from 'lucide-react';
import { TraceBrand } from '../../TraceBrand';
import { ProjectPicker } from './ProjectPicker';
import { Badge } from './Badge';
export { Badge };
import { api, showcase, currentBoardLink } from './workspace';
import {
  providers,
  usageLink,
  isProvider,
  inspect,
  connectWindow,
  ConnectorUnavailable,
  validPort,
  modelsOnly,
  execute,
  receiveWebsite,
} from './connection';
import './agent.css';

const home = 'https://bober131222.github.io/trace/?view=studio';
const repo = 'https://github.com/bober131222/trace';
export function ManageUsage() {
  return (
    <a href={usageLink} target="_blank" rel="noopener noreferrer">
      Лимиты ChatGPT <ArrowUpRight size={13} />
    </a>
  );
}

export function Frame({ children, back = true, close, intro = false, resume, backHome, project }) {
  return (
    <div className="setup">
      <div className="setupBar">
        <a href={back ? (showcase ? './' : reviewLink) : home}>
          <TraceBrand />
          <em>/</em> Studio
        </a>
        {close ? (
          <button onClick={close} aria-label="Закрыть">
            <X size={18} />
          </button>
        ) : backHome ? (
          <button className="backToStart" type="button" onClick={backHome}>
            <ArrowLeft />
            На главную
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
        {intro && <StudioIntro project={project} resume={resume} />}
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
                <Badge id="chatgpt" />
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
function CopyButton({ value, label, compact = false }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status || (!compact && status === 'Скопируйте вручную')) return;
    const id = setTimeout(() => setStatus(''), 2400);
    return () => clearTimeout(id);
  }, [status, compact]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('Скопировано');
    } catch {
      setStatus('Скопируйте вручную');
    }
  }
  return (
    <>
      <button
        type="button"
        className={'copyAction' + (compact ? ' compactCopy' : '')}
        onClick={copy}
        aria-label={label}
        title={label}
      >
        {status === 'Скопировано' ? <Check /> : <Copy />}
        {!compact && <span>{label}</span>}
      </button>
      <span className="copyStatus" role="status">
        {status}
      </span>
      {!compact && status === 'Скопируйте вручную' && (
        <input
          aria-label="Ссылка на Studio"
          value={value}
          readOnly
          autoFocus
          onFocus={(e) => {
            e.target.select();
            e.target.scrollIntoView({ block: 'nearest' });
          }}
        />
      )}
    </>
  );
}

function Guide({ port, address, provider, resume, project, github, repair = false }) {
  const command = 'node scripts/connect.mjs' + (+port === 4317 ? '' : ' --port ' + Number(port));
  const alternative = +port === 4318 ? '4317' : '4318';
  const [help, setHelp] = useState(repair);
  const target = new URL(home);
  // A GitHub project must be reopened on the target device. Do not copy its
  // name, a private repository URL, or credentials into the link.
  if (github) target.searchParams.set('github', '1');
  else {
    if (exercise !== null) target.searchParams.set('exercise', String(exercise));
    if (comparePrevious) target.searchParams.set('base', 'previous');
    target.searchParams.set('provider', provider);
    if (!project && !resume && exercise === null) target.searchParams.set('example', 'signup');
  }
  return (
    <div className="guide">
      <div className="phoneLink">
        <p>
          {github
            ? 'Ссылка откроет выбор GitHub. Откройте репозиторий заново.'
            : resume
              ? 'На компьютер перейдёт только выбор сервиса. Задача и схема останутся здесь.'
              : 'Адрес 127.0.0.1 ведёт на этот телефон. Откройте ссылку на компьютере с TRACE.'}
        </p>
        <CopyButton key={provider} label="Скопировать ссылку" value={target.href} />
      </div>
      <div className="guideTop">
        <b>Локальный TRACE</b>
        <button
          type="button"
          className="howLink"
          onClick={() => setHelp(!help)}
          aria-expanded={help}
          aria-controls="launchHelp"
        >
          {help ? 'Скрыть инструкцию' : 'Как запустить?'}
        </button>
      </div>
      <div id="launchHelp" hidden={!help}>
        <p>
          Установите Node.js 22.13+ с npm. <a href={repo + '/archive/refs/heads/main.zip'}>Скачайте ZIP</a>{' '}
          и распакуйте его. Выполните команду из папки TRACE. Дождитесь сообщения о готовности и оставьте
          терминал открытым.
        </p>
      </div>
      {validPort(port) ? (
        <div className="commandLine">
          <code>{command}</code>
          <CopyButton key={command} label="Скопировать команду" value={command} compact />
        </div>
      ) : (
        <p role="alert">Укажите порт от 1 до 65535.</p>
      )}
      <details open={repair || undefined}>
        <summary>Порт подключения · {port}</summary>
        <input
          aria-label="Порт TRACE"
          type="number"
          inputMode="numeric"
          min="1"
          max="65535"
          value={port}
          onChange={(e) => address(e.target.value)}
        />
        {repair && (
          <div className="guideTop">
            <small>Порт занят?</small>
            <button type="button" className="howLink" onClick={() => address(alternative)}>
              Выбрать порт {alternative}
            </button>
          </div>
        )}
      </details>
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

export function Setup({ done, close, previous, github }) {
  const search = new URLSearchParams(location.search);
  const resume = !!currentBoardLink();
  const startHere = showcase && !close && !resume && exercise === null;
  const [route, go] = useState(
    !startHere || search.get('example') === 'signup'
      ? 'direct'
      : search.get('github') === '1'
        ? 'github'
        : search.has('provider') || search.has('project')
          ? 'project'
          : 'home',
  );
  const [service, setService] = useState();
  function proceed(next, preset) {
    if (next === 'home') history.replaceState(null, '', location.pathname);
    else if (next === 'github') history.replaceState(null, '', '?view=studio&github=1');
    else if (next === 'project' && search.has('github'))
      history.replaceState(null, '', '?view=studio&project=1');
    else if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    setService(preset);
    go(next);
    window.scrollTo(0, 0);
  }
  if (route === 'github')
    return <GitHubPicker done={done} back={() => proceed('home')} local={() => proceed('project')} />;
  if (route === 'home')
    return (
      <StartPage
        github={() => proceed('github')}
        login={(preset) => proceed('project', preset)}
        example={() => proceed('direct')}
      />
    );
  return (
    <ChooseAgent
      previous={previous}
      github={github}
      service={service}
      close={close}
      project={route === 'project'}
      openGitHub={() => proceed('github')}
      resume={resume}
      backHome={startHere ? () => proceed('home') : undefined}
      done={done}
    />
  );
}

function ChooseAgent({
  done,
  close,
  previous,
  resume,
  backHome,
  service,
  project,
  github,
  openGitHub,
}) {
  const [provider, choose] = useState(() => {
    const preset =
      previous?.provider ?? service ?? (showcase && new URLSearchParams(location.search).get('provider'));
    return isProvider(preset) ? preset : 'chatgpt';
  });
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
  // Leaving the setup must not reload the page: the GitHub snapshot and
  // drafts are scoped to this tab. The cleanup above also closes any popup.
  const canvasFirst = showcase && !close && !project;
  const exit = showcase && (
    <button
      className={(canvasFirst ? 'accent' : 'soft') + ' browserExit'}
      onClick={close ?? (project ? openGitHub : () => done())}
    >
      {close
        ? 'Вернуться к проекту'
        : project
          ? 'Открыть проект с GitHub без установки'
          : 'Открыть холст без подключения'}
    </button>
  );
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
        stage(e instanceof ConnectorUnavailable ? 'repair' : 'choose');
        warn(e.message);
      }
    }
  }
  return (
    <Frame
      project={project}
      intro={showcase && !close && step === 'choose'}
      close={close}
      backHome={backHome}
      resume={resume}
    >
      {step === 'project' ? (
        <ProjectPicker
          session={{ provider, ...catalog, model: choice, port }}
          open={done}
          back={() => stage('select')}
        />
      ) : step === 'local' ? (
        <Account provider={provider} done={done} back={back} />
      ) : step === 'wait' ? (
        <>
          <Badge id={provider} />
          <h1>Подключение {providers[provider].name}</h1>
          <p>
            Завершите подключение в окне локального TRACE на порту {port}. Если окно не отвечает,
            закройте его. С картой кода можно работать без агента.
          </p>
          {exit}
          <button
            className="whiteLogin"
            onClick={() => {
              active.current?.abort();
              stage('repair');
            }}
          >
            Проверить настройки
          </button>
          <button
            className="soft"
            onClick={() => {
              active.current?.abort();
              back();
            }}
          >
            К выбору агента
          </button>
        </>
      ) : step === 'repair' ? (
        <>
          <Badge id={provider} />
          <h1>Подключение {providers[provider].name}</h1>
          {error && <p role="alert">{error}</p>}
          {exit}
          <p>Для прямой связи с агентом запустите TRACE и укажите порт из терминала.</p>
          <Guide {...{ port, address, provider, resume, project, github }} repair />
          <button className="whiteLogin" disabled={!validPort(port)} onClick={begin}>
            Повторить подключение
          </button>
          <button className="soft" onClick={back}>
            К выбору агента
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
            onClick={() =>
              project ? stage('project') : done({ provider, ...catalog, model: choice, port })
            }
          >
            {project ? 'Перейти к проекту' : 'Открыть Studio'} <ArrowRight size={16} />
          </button>
          <button className="soft" onClick={back}>
            Другой агент
          </button>
        </>
      ) : (
        <>
          {canvasFirst && exit}
          <div className="connectHeading">
            <h1>{canvasFirst ? 'Или подключите агента' : 'Подключите агента'}</h1>
            {!close && <CableArt compact />}
          </div>
          <p className="connectIntro">
            {showcase
              ? 'Для прямого подключения нужен запущенный TRACE на этом компьютере.'
              : resume
                ? 'Выберите сервис и модель для сохранённой схемы.'
                : 'Выберите сервис, затем модель. Вы сами решаете, какой код увидит агент.'}
          </p>
          <div className="providerChoices" role="group" aria-label="Сервисы">
            {Object.entries(providers).map(([id, item]) => (
              <button
                key={id}
                type="button"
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
                <i aria-hidden="true">{provider === id && <Check size={13} />}</i>
              </button>
            ))}
          </div>
          {provider === 'claude' && (
            <small className="apiNotice">
              Нужен ANTHROPIC_API_KEY. Подписки Pro и Max не покрывают API.
            </small>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="connectAction">
            <button
              type="button"
              className="whiteLogin"
              disabled={showcase && !validPort(port)}
              onClick={begin}
            >
              {provider === 'chatgpt' ? 'Продолжить с ChatGPT' : 'Подключить ' + providers[provider].name}
              <ArrowRight size={16} />
            </button>
            <small className={showcase ? 'safeHint localHint' : 'safeHint'}>
              {showcase ? 'Локальный TRACE · порт ' + port : 'Ключи остаются на вашем устройстве'}
            </small>
          </div>
          {!canvasFirst && exit}
          {showcase && <Guide {...{ port, address, provider, resume, project, github }} />}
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
