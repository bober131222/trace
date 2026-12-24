import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, FolderOpen, Plus } from 'lucide-react';
import { scanFolder } from './folder';
import { Badge } from './Badge';
import { providers } from './connection';
import './picker.css';

// Access to an agent and access to a folder are independent. The only source
// of files here is a fresh, explicit selection in the browser's own dialog.
export function ProjectPicker({ session, open, back }) {
  const picker = useRef(null);
  const operation = useRef();
  const [loading, setLoading] = useState(false);
  const [error, warn] = useState('');
  const [task, edit] = useState('');
  const [blank, compose] = useState(false);
  const { provider, model } = session;
  useEffect(() => () => operation.current?.abort(), []);
  function cancel() {
    operation.current?.abort();
    setLoading(false);
  }
  async function scan(event) {
    const files = Array.from(event.currentTarget.files);
    event.currentTarget.value = '';
    if (!files.length) return;
    operation.current?.abort();
    const controller = (operation.current = new AbortController());
    setLoading(true);
    warn('');
    try {
      const snapshot = await scanFolder(files, controller.signal);
      if (!controller.signal.aborted) open(session, undefined, snapshot);
    } catch (e) {
      if (!controller.signal.aborted) {
        warn(e.message);
        setLoading(false);
      }
    }
  }
  return (
    <div className="projectPicker">
      <div className="projectAccount">
        <Badge id={provider} />
        <span>
          <b>{providers[provider].name}</b>
          <small>{model}</small>
        </span>
        {!loading && <button onClick={back}>Сменить</button>}
      </div>
      {loading ? (
        <>
          <h1>Строим карту проекта</h1>
          <p role="status">Ищем объявления, импорты и вызовы в выбранной папке…</p>
          <button className="soft" onClick={cancel}>
            Отменить анализ
          </button>
        </>
      ) : blank ? (
        <>
          <h1>Новая схема</h1>
          <p>Начните с чистого холста или подготовьте вопрос для архитектора.</p>
          <textarea
            rows={4}
            maxLength={2000}
            aria-label="Задача для архитектора"
            placeholder="Что хотите спроектировать?"
            value={task}
            onChange={(e) => edit(e.target.value)}
          />
          <button className="accent" onClick={() => open(session, task.trim())}>
            Создать схему <ArrowRight />
          </button>
          <button className="soft" onClick={() => compose(false)}>
            К выбору проекта
          </button>
        </>
      ) : (
        <>
          <h1>Откройте проект</h1>
          <p>
            {provider === 'codex'
              ? 'Выберите на компьютере папку, с которой вы работаете в Codex.'
              : 'Выберите папку с кодом на компьютере.'}{' '}
            TRACE покажет связи между файлами и места вызова функций.
          </p>
          <input
            hidden
            ref={picker}
            type="file"
            webkitdirectory=""
            multiple
            aria-label="Папка проекта"
            onChange={scan}
          />
          <button
            className="accent"
            onClick={() => {
              if (!('webkitdirectory' in picker.current)) {
                warn(
                  'Этот браузер не поддерживает выбор папки. Откройте TRACE в Chrome, Edge или Safari на компьютере.',
                );
                return;
              }
              picker.current.click();
            }}
          >
            <FolderOpen />
            Выбрать папку проекта
          </button>
          {error && <p role="alert">{error}</p>}
          <div className="projectPrivacy">
            <b>Анализ в браузере</b>
            <p>
              Файлы остаются на устройстве. Карта доступна до перезагрузки вкладки. Анализ не расходует
              токены.
            </p>
            <details>
              <summary>Какие файлы попадут на карту?</summary>
              <p>
                Для JS и TS видны функции и вызовы, для C и C++ — подключения файлов, для Python — локальные
                импорты. Для любого языка доступна структура файлов с кодом в UTF-8. Скрытые каталоги и
                node_modules пропускаются. Правила .gitignore не применяются. До 1 000 файлов, 2 МБ на файл
                и 16 МБ в сумме.
              </p>
              <p>Чтобы передать фрагменты кода агенту, выберите их на холсте и подтвердите запрос.</p>
            </details>
          </div>
          <button className="soft" onClick={() => compose(true)}>
            <Plus />
            Начать с пустой схемы
          </button>
        </>
      )}
    </div>
  );
}
