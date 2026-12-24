import { api } from './workspace';

export const providers = {
  chatgpt: {
    name: 'ChatGPT',
    detail: 'По подписке ChatGPT',
    cost: 'Запрос расходует лимит вашего плана ChatGPT или кредиты.',
  },
  codex: {
    name: 'Codex',
    detail: 'Установленный Codex CLI',
    cost: 'Запрос через Codex CLI расходует лимит ChatGPT. CLI добавляет служебный контекст.',
  },
  claude: {
    name: 'Claude Code',
    detail: 'Отдельная оплата API',
    cost: 'Платный Anthropic API. Подписка Claude Pro или Max не покрывает этот запрос.',
  },
  ollama: {
    name: 'Ollama',
    detail: 'Модели на вашем устройстве',
    cost: 'Локальный сервер Ollama на 127.0.0.1:11434.',
  },
};
export const isProvider = (id) => typeof id === 'string' && Object.hasOwn(providers, id);
export const usageLink = 'https://chatgpt.com/settings/usage';
export function modelsOnly(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m && typeof m.id === 'string' && m.id && typeof m.name === 'string')
    .map(({ id, name }) => ({ id, name }));
}
export async function inspect(provider, signal) {
  if (!isProvider(provider)) throw Error('Неизвестный агент.');
  if (provider === 'ollama') {
    const list = await api('studio/models', undefined, signal);
    return {
      ready: list.length > 0,
      models: list.map((id) => ({ id, name: id })),
      message: list.length ? 'Ollama подключена.' : 'Установите локальную модель Ollama и обновите список.',
    };
  }
  return api('studio/' + provider + '/session', undefined, signal);
}
export async function execute(job, projectId, signal, onReceipt) {
  const { provider, model, agentId, requestLimit } = job;
  if (!isProvider(provider)) throw Error('Выберите агента.');
  if (provider === 'ollama')
    return api('studio/ask', { projectId, agentId, request: job.request }, signal, onReceipt);
  return api(
    'studio/' + provider,
    {
      projectId,
      agentId,
      requestLimit,
      model,
      ...(provider === 'chatgpt' ? { revision: job.revision } : {}),
      prompt: job.prompt,
    },
    signal,
    onReceipt,
  );
}

// Never grant the public page access to the project API or provider credentials.
// Each popup exchanges one message over a dedicated channel and then closes.
const website = 'https://bober131222.github.io';
const hello = 'trace-studio-connect-v1';
export const validPort = (port) => /^\d{1,5}$/.test(String(port)) && +port >= 1 && +port <= 65535;
export class ConnectorUnavailable extends Error {}
export function connectWindow(job, port, signal, onReceipt) {
  return new Promise((resolve, reject) => {
    if (!validPort(port)) return reject(Error('Проверьте порт TRACE.'));
    const origin = new URL('http://127.0.0.1:' + Number(port)).origin;
    const popup = window.open(origin + '/?view=connect', '_blank', 'popup,width=560,height=760');
    if (!popup) return reject(Error('Разрешите всплывающие окна для подключения TRACE.'));
    let channel,
      finished = false;
    const finish = (answer, error) => {
      if (finished) return;
      finished = true;
      clearInterval(watch);
      clearTimeout(limit);
      clearTimeout(handshake);
      window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', cancel);
      channel?.postMessage({ cancel: true });
      channel?.close();
      if (!popup.closed) popup.close();
      if (error) reject(error instanceof Error ? error : Error(error));
      else resolve(answer);
    };
    const cancel = () => finish(null, 'Подключение отменено.');
    const receive = (e) => {
      if (e.origin !== origin || e.source !== popup || e.data !== hello || !e.ports[0] || channel) return;
      clearTimeout(handshake);
      channel = e.ports[0];
      channel.onmessage = ({ data }) => {
        if (!data || typeof data !== 'object') return;
        if (job.type === 'ask' && data.receipt) {
          const { at, status, input, output } = data.receipt;
          if (
            typeof status === 'string' &&
            typeof at === 'string' &&
            Number.isFinite(Date.parse(at)) &&
            [input, output].every((n) => n === null || (Number.isSafeInteger(n) && n >= 0))
          ) {
            onReceipt?.({ at, status, input, output });
          }
          return;
        }
        finish(data, data.error);
      };
      channel.postMessage({ ...job, receipts: true });
    };
    window.addEventListener('message', receive);
    signal?.addEventListener('abort', cancel, { once: true });
    const unavailable = () =>
      finish(
        null,
        new ConnectorUnavailable(
          `Локальный TRACE не ответил на порту ${Number(port)}. Проверьте запуск и порт подключения.`,
        ),
      );
    const watch = setInterval(() => {
      if (!popup.closed) return;
      if (channel) finish(null, 'Окно подключения закрыто.');
      else unavailable();
    }, 450);
    const handshake = setTimeout(unavailable, 8000);
    const limit = setTimeout(() => finish(null, 'Время подключения истекло.'), 600000);
    if (signal?.aborted) cancel();
  });
}
export function receiveWebsite(accept, signal) {
  if (!window.opener || location.hostname !== '127.0.0.1') return;
  const { port1, port2 } = new MessageChannel();
  const controller = new AbortController();
  let started = false;
  const close = () => {
    controller.abort();
    port1.close();
  };
  signal.addEventListener('abort', close, { once: true });
  window.addEventListener('pagehide', close, { once: true });
  port1.onmessage = ({ data }) => {
    if (data?.cancel) {
      close();
      window.close();
      return;
    }
    if (started || !isProvider(data?.provider) || !['connect', 'ask'].includes(data.type)) return;
    started = true;
    // Do not accept endpoint names, URLs, credentials or project IDs from the web.
    const { type, provider, agentId, request, requestLimit, prompt, model, revision } = data;
    if (
      type === 'ask' &&
      (typeof model !== 'string' ||
        !model ||
        typeof agentId !== 'string' ||
        (provider === 'ollama'
          ? request?.model !== model
          : typeof prompt !== 'string' || prompt.length > 12000))
    )
      return;
    accept({
      job: { type, provider, agentId, request, requestLimit, prompt, model, revision },
      send: (value) => {
        if (!value.receipt || data.receipts === true) port1.postMessage(value);
      },
      signal: controller.signal,
    });
  };
  window.opener.postMessage(hello, website, [port2]);
  window.opener = null;
}
