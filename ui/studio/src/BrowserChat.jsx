import React, { useRef, useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { readReply } from './personal';

// The destination never receives a diagram through the URL, opener or a fetch.
// Clipboard access happens only on an explicit click, and only for the preview.
export function BrowserChat({ data, stale, onReply }) {
  const request = useRef();
  const [copied, status] = useState('');
  const [reply, change] = useState('');
  const [error, warn] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(data.text);
      status('Скопировано');
    } catch {
      request.current?.select();
      status('Скопируйте выделенный текст вручную');
    }
  }
  function submit(e) {
    e.preventDefault();
    if (stale || !reply.trim()) return;
    try {
      onReply(readReply(reply, data));
    } catch (e) {
      warn(e.message + ' Скопируйте весь JSON из ответа или попросите исправить его формат.');
    }
  }
  return (
    <form className="browserChat" onSubmit={submit}>
      <p>Проверьте текст перед копированием. TRACE ничего не отправляет автоматически.</p>
      <label>
        1. Запрос · узлов {data.selected.nodes.length} · знаков {data.text.length}
        <textarea readOnly rows={5} ref={request} value={data.text} aria-label="Текст для ChatGPT" />
      </label>
      <div className="chatTransfer">
        <button type="button" className="soft" onClick={copy}>
          <Copy size={16} />
          Скопировать запрос
        </button>
        <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">
          Открыть ChatGPT <ArrowUpRight size={16} />
        </a>
      </div>
      {copied && <small role="status">{copied}</small>}
      <p>Вставьте запрос в новый чат. Модель и лимиты доступны в ChatGPT. Вернитесь сюда с ответом.</p>
      <label>
        2. Ответ ChatGPT
        <textarea
          rows={4}
          maxLength={33000}
          placeholder="Вставьте JSON целиком"
          value={reply}
          onChange={(e) => {
            change(e.target.value);
            warn('');
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {stale && <p role="alert">Схема или обсуждение изменились. Соберите запрос заново.</p>}
      <button className="accent" disabled={stale || !reply.trim()}>
        Проверить ответ
      </button>
      <small>Перед изменением схемы вы увидите сравнение. Файлы проекта останутся без изменений.</small>
    </form>
  );
}
