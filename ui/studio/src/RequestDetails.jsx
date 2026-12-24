import React from 'react';
import { packet } from './personal';
import { buildRequest } from './assistant';

// The confirmation window decodes the *actual* outgoing payload. Never trust a
// separate summary supplied by the caller. Unknown formats must be shown in full.
function parseRequest(prompt, request) {
  try {
    let context;
    if (request) {
      context = JSON.parse(request.messages[1].content);
      const rebuilt = buildRequest({ ...context, model: request.model });
      if (JSON.stringify(request) !== JSON.stringify(rebuilt)) return;
    } else {
      const data = JSON.parse(prompt.split('\n').at(-1));
      context = { role: data.role, prompt: data.task, ...data.diagram };
      if (packet(context).text !== prompt) return;
    }
    const { role, prompt: task, nodes, edges, discussion } = context;
    if (
      typeof role !== 'string' ||
      typeof task !== 'string' ||
      !Array.isArray(nodes) ||
      !Array.isArray(edges)
    )
      return;
    if (
      !nodes.every(
        (n) =>
          typeof n.name === 'string' &&
          typeof n.kind === 'string' &&
          (n.code == null || typeof n.code === 'string') &&
          (n.file == null || typeof n.file === 'string'),
      )
    )
      return;
    const names = new Map(nodes.map((n) => [n.id, n.name]));
    const label = ({ from, to }) => (to ? names.get(from) + ' → ' + names.get(to) : names.get(from));
    return {
      role,
      task,
      nodes,
      links: edges.map(label),
      focus: discussion && label(discussion.focus),
      history: discussion?.history,
    };
  } catch {
    return undefined;
  }
}

export function RequestDetails({ request, prompt }) {
  const context = parseRequest(prompt, request);
  const raw = (
    <textarea
      rows="9"
      className="mono"
      aria-label="Текст запроса"
      readOnly
      value={request ? JSON.stringify(request, null, 2) : prompt}
    />
  );
  if (!context) return raw;
  const { role, task, nodes, links, focus, history } = context;
  const count = nodes.filter((n) => !!n.code).length;
  return (
    <div className="outgoing">
      <div className="sendFacts">
        <strong>{task}</strong>
        {focus && <small>Обсуждение · {focus}</small>}
        <small>Роль · {role}</small>
        <div className="nodeTags">
          {nodes.map((n) => (
            <span key={n.id} title={n.file}>
              {n.name}
            </span>
          ))}
        </div>
        {!!links.length && <small>{links.join(' · ')}</small>}
        {count ? (
          <b className="withCode">С исходным кодом · {count} фрагм.</b>
        ) : (
          <b>Без исходного кода узлов</b>
        )}
      </div>
      {history && (
        <details open>
          <summary>Предыдущие вопросы и ответы · {history.length}</summary>
          <div className="fragments">
            {history.map(({ question, answer }, index) => (
              <div key={index}>
                <small>Вы · {question}</small>
                <pre>{answer}</pre>
              </div>
            ))}
          </div>
        </details>
      )}
      {!!nodes.length && (
        <details open={count > 0}>
          <summary>Файлы и фрагменты · {nodes.length}</summary>
          <div className="fragments">
            {nodes.map((n) => (
              <div key={n.id}>
                <small>
                  {n.name} · {n.file || 'без файла'}
                  {n.line ? ' · ' + n.line : ''}
                </small>
                {n.code && <pre>{n.code}</pre>}
              </div>
            ))}
          </div>
        </details>
      )}
      <details>
        <summary>Полный текст запроса · {request ? 'JSON' : 'инструкции'}</summary>
        {raw}
      </details>
    </div>
  );
}
