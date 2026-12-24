import React, { useRef, useLayoutEffect } from 'react';
import { bounds } from './layout';
import { Trash2, X } from 'lucide-react';

export function CanvasDialog({ draft, close, submit, remove }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current.showModal();
    ref.current.querySelector('textarea')?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={draft.help ? 'Клавиши холста' : 'Заметка'}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section>
        <div className="line">
          <h2>{draft.help ? 'Клавиши холста' : 'Заметка'}</h2>
          <button type="button" aria-label="Закрыть" onClick={close}>
            <X />
          </button>
        </div>
        {draft.help ? (
          <>
            <dl className="canvasKeys">
              {[
                ['Выбрать несколько', 'Shift + щелчок или рамка'],
                ['Выбор с клавиатуры', 'Tab · Shift + Пробел'],
                ['Выделить всё', 'Ctrl / ⌘ + A'],
                ['Дублировать', 'Ctrl / ⌘ + D'],
                ['Удалить', 'Delete'],
                ['Сдвинуть на 1 или 10', 'Стрелки или Shift + стрелки'],
                ['Выбор, рука, связь', 'V · H · L'],
                ['Новый узел, заметка', 'N · T'],
                ['Переместить холст', 'Пробел + перетаскивание'],
                ['Масштаб, вписать', '+ / − · 0'],
                ['Отмена, повтор', 'Ctrl / ⌘ + Z · ⇧ + Ctrl / ⌘ + Z'],
              ].map(([label, key]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{key}</dd>
                </div>
              ))}
            </dl>
            <p>
              На телефоне сдвигайте холст одним пальцем, меняйте масштаб двумя. Для выбора группы включите
              инструмент «Выделить рамкой».
            </p>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const text = e.target.elements.message.value.trim();
              if (text) submit(text);
            }}
          >
            <label>
              Текст заметки
              <textarea
                name="message"
                rows={5}
                required
                maxLength={500}
                defaultValue={draft.text ?? ''}
                placeholder="Что обсудить на схеме?"
              />
            </label>
            <p>Заметки остаются на холсте и не входят в контекст агента.</p>
            <div className="line">
              {draft.id ? (
                <button type="button" className="danger" onClick={remove}>
                  <Trash2 />
                  Удалить заметку
                </button>
              ) : (
                <span />
              )}
              <button type="submit" className="primary">
                Сохранить заметку
              </button>
            </div>
          </form>
        )}
      </section>
    </dialog>
  );
}

export function MiniMap({ list, view, size, selection, setView }) {
  const box = bounds(list);
  const ratio = Math.min(150 / (box.w || 1), 88 / (box.h || 1));
  const dx = (164 - box.w * ratio) / 2,
    dy = (102 - box.h * ratio) / 2;
  const x = (v) => (v - box.x) * ratio + dx;
  const y = (v) => (v - box.y) * ratio + dy;
  function center(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = box.x + (((e.clientX - rect.left) * 164) / rect.width - dx) / ratio;
    const cy = box.y + (((e.clientY - rect.top) * 102) / rect.height - dy) / ratio;
    setView({ z: view.z, x: size.w / 2 - cx * view.z, y: size.h / 2 - cy * view.z });
  }
  return (
    <svg
      viewBox="0 0 164 102"
      className="canvasMap"
      role="img"
      aria-label="Обзор схемы"
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        center(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) center(e);
      }}
    >
      {list.map((n) => (
        <rect
          key={n.id}
          x={x(n.x)}
          y={y(n.y)}
          width={192 * ratio}
          height={88 * ratio}
          rx="2"
          fill={selection.has(n.id) ? 'var(--accent)' : n.text ? '#f6d79c' : '#827e8a'}
        />
      ))}
      <rect
        x={x(-view.x / view.z)}
        y={y(-view.y / view.z)}
        width={(size.w / view.z) * ratio}
        height={(size.h / view.z) * ratio}
        stroke="white"
        fill="#fff1"
        rx="2"
      />
    </svg>
  );
}
