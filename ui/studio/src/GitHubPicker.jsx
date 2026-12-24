import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, GitBranch, Lock, FolderGit2, Search } from 'lucide-react';
import { TraceBrand } from '../../TraceBrand';
import { configuration, authorize, finishLogin } from './github-auth';
import { githubSnapshot, githubUser, listRepositories, parseGitHub } from './github-source';
import './github-picker.css';

export function GitHubPicker({ done, back, local }) {
  const active = useRef();
  const [input, type] = useState('');
  const [config, configure] = useState();
  const [account, identify] = useState(null);
  const [error, warn] = useState('');
  const [busy, status] = useState('');
  const errorRef = useRef();
  useEffect(() => {
    if (error && !busy) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error, busy]);
  const notice = error && (
    <p role="alert" ref={errorRef}>
      {error}
    </p>
  );
  const [progress, count] = useState();
  const [list, show] = useState();
  const [filter, search] = useState('');
  function cancel() {
    active.current?.abort();
    status('');
    count(undefined);
  }
  async function run(label, action) {
    cancel();
    const ctrl = (active.current = new AbortController());
    warn('');
    status(label);
    try {
      await action(ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) warn(e.message || 'Не удалось открыть проект.');
    } finally {
      if (!ctrl.signal.aborted) {
        status('');
        count(undefined);
      }
    }
  }
  async function load(user, token, page = 1) {
    return run('Получаем список репозиториев…', async (signal) => {
      const { repos, more } = await listRepositories({ user, token, page, signal });
      if (!signal.aborted) {
        if (page === 1) search('');
        show((l) => ({
          user,
          page,
          more,
          repos: [...(page === 1 ? [] : l.repos), ...repos],
        }));
      }
    });
  }
  useEffect(() => {
    const ctrl = new AbortController();
    configuration(ctrl.signal)
      .then(configure)
      .catch(() => {
        if (!ctrl.signal.aborted) configure(null);
      });
    run('Подключаем GitHub…', async (signal) => {
      const token = await finishLogin(signal);
      if (!token || signal.aborted) return;
      const user = await githubUser(token, signal);
      if (signal.aborted) return;
      identify({ user, token });
      await load(user, token);
    });
    return () => {
      ctrl.abort();
      active.current?.abort();
    };
  }, []);
  function open(repo) {
    run(repo, async (signal) => {
      const snapshot = await githubSnapshot({
        repo,
        token: account?.token,
        signal,
        onProgress: (i, total) => {
          if (!signal.aborted) count({ i, total });
        },
      });
      if (!signal.aborted) done(undefined, undefined, snapshot);
    });
  }
  function find(event) {
    event.preventDefault();
    try {
      if (/^(?:https:\/\/)?github\.com\/[^/]+\/[^/]+\/(tree|blob)\//i.test(input.trim()))
        throw Error(
          'Вставьте ссылку на сам репозиторий без пути к файлу или ветке. TRACE откроет основную ветку.',
        );
      const name = parseGitHub(input);
      if (name.includes('/')) open(name);
      else load(name);
    } catch (e) {
      warn(e.message);
    }
  }
  function clear() {
    cancel();
    identify(null);
    show(null);
    warn('');
    search('');
    type('');
  }
  const results = list?.repos.filter((repo) => repo.full_name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="ghScreen">
      <header>
        <a href="./" aria-label="TRACE">
          <TraceBrand />
        </a>
        <button onClick={back}>
          <ArrowLeft size={17} />
          На главную
        </button>
      </header>
      <main>
        <div className="ghLabel">
          <GitBranch size={19} /> GitHub
        </div>
        <h1>
          {busy && busy.includes('/')
            ? 'Строим карту'
            : account || list
              ? 'Выберите репозиторий'
              : 'Карта репозитория'}
          <span>.</span>
        </h1>
        {busy ? (
          <div className="ghWait">
            <strong role="status">{busy}</strong>
            {progress ? (
              <>
                <progress max={progress.total} value={progress.i} />
                <p>
                  {progress.i === progress.total
                    ? 'Ищем связи и вызовы…'
                    : 'Загружено файлов · ' + progress.i + ' из ' + progress.total}
                </p>
              </>
            ) : (
              <progress />
            )}
            <button onClick={cancel}>Отменить</button>
          </div>
        ) : (
          <>
            {!account && !list && (
              <>
                <p>
                  В браузере можно изучить файлы и связи основной ветки. Код и тесты здесь не запускаются.{' '}
                  <a href="https://github.com/bober131222/trace/blob/main/docs/project-review.md"
                    target="_blank" rel="noopener noreferrer">Как запустить ревью локально</a>
                </p>
                {config && (
                  <>
                    <button
                      className="ghLogin"
                      onClick={() => run('Переходим на GitHub…', () => authorize(config.clientId))}
                    >
                      Войти через GitHub
                    </button>
                    <p className="ghHint">
                      Доступ только на чтение. Для закрытых проектов{' '}
                      <a href={'https://github.com/apps/' + config.slug + '/installations/new'}>
                        выберите репозитории на GitHub
                      </a>{' '}
                      перед входом.
                    </p>
                    <div className="ghDivider">или откройте публичный проект</div>
                  </>
                )}
                <form onSubmit={find}>
                  <label htmlFor="ghSource">Имя владельца или ссылка на репозиторий</label>
                  <div>
                    <input
                      id="ghSource"
                      autoCapitalize="none"
                      spellCheck="false"
                      autoComplete="off"
                      placeholder="github.com/owner/project"
                      maxLength={300}
                      value={input}
                      onChange={(e) => type(e.target.value)}
                    />
                    <button className="ghAction" type="submit" disabled={!input.trim()}>
                      {input
                        .trim()
                        .replace(/^(https?:\/\/)?github\.com\//, '')
                        .includes('/')
                        ? 'Открыть'
                        : 'Найти'}
                    </button>
                  </div>
                </form>
                {notice}
                {config === null && (
                  <p className="ghHint">
                    Сейчас доступны публичные репозитории. Вход для закрытых проектов пока недоступен.
                  </p>
                )}
                <button className="ghSample" onClick={() => open('bober131222/trace')}>
                  <FolderGit2 />
                  <span>
                    <b>Посмотреть на примере TRACE</b>
                    <small>bober131222/trace</small>
                  </span>
                  <ChevronRight />
                </button>
              </>
            )}
            {(account || list) && (
              <>
                <div className="ghOwner">
                  <strong>@{account?.user || list.user}</strong>
                  <button onClick={clear}>{account ? 'Завершить сеанс' : 'Другой владелец'}</button>
                </div>
                {account && (
                  <p className="ghHint">
                    {config && (
                      <a
                        href={'https://github.com/apps/' + config.slug + '/installations/new'}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Дать доступ к репозиториям
                      </a>
                    )}{' '}
                    <button onClick={() => load(account.user, account.token)}>Обновить список</button>
                  </p>
                )}
                {notice}
                {list && (
                  <>
                    <div className="ghFilter">
                      <Search size={18} />
                      <input
                        aria-label="Поиск по списку"
                        placeholder="Найти в списке"
                        value={filter}
                        onChange={(e) => search(e.target.value)}
                      />
                    </div>
                    <div className="ghRepos">
                      {results.map((repo) => (
                        <button key={repo.full_name} onClick={() => open(repo.full_name)}>
                          {repo.private ? <Lock aria-label="Закрытый" /> : <FolderGit2 />}
                          <span>
                            <b>{repo.full_name}</b>
                            <small>{repo.default_branch}</small>
                          </span>
                          <ChevronRight />
                        </button>
                      ))}
                      {!results.length && (
                        <p>{filter ? 'Совпадений нет.' : 'Нет доступных репозиториев.'}</p>
                      )}
                    </div>
                    {list.more && (
                      <button
                        className="ghMore"
                        onClick={() => load(list.user, account?.token, list.page + 1)}
                      >
                        Показать ещё
                      </button>
                    )}
                  </>
                )}
              </>
            )}
            <footer>
              <p>
                Браузер читает снимок основной ветки напрямую с GitHub. Карта хранится в этой вкладке до
                перезагрузки.
              </p>
              <details>
                <summary>Что попадёт на карту?</summary>
                <p>
                  TRACE ищет вызовы и импорты в JS и TS, подключения #include в C и C++, локальные импорты в
                  Python. Для остальных языков показывает файлы, в том числе без расширения. До 1 000
                  файлов, 2 МиБ на файл и 16 МиБ суммарно. Скрытые пути, сборки, зависимости, типовые файлы
                  данных и бинарные ресурсы пропускаются. Текст должен быть в UTF-8. Статический анализ
                  может пропустить динамические вызовы. Код не исполняется и не отправляется ИИ при
                  построении карты.
                </p>
              </details>
              <button onClick={local}>Открыть папку или пустой холст с ИИ</button>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
