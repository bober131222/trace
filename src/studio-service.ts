import Fastify, { type FastifyInstance } from 'fastify';
import serve from '@fastify/static';
import { registerChatGPTAuth } from './studio-chatgpt-auth.js';
import { registerChatGPT } from './studio-chatgpt.js';
import { registerLogin } from './studio-login.js';
import { registerClaude } from './studio-claude.js';
import { registerCodex } from './studio-codex.js';
import { registerAgents } from './studio-agents.js';

// Agent access stays same-origin in both the project server and the standalone connector.
export function guardLocalRequests(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      );
    const { host, origin } = req.headers;
    if (
      !host ||
      !/^127\.0\.0\.1(:\d+)?$/.test(host) ||
      (origin && origin !== 'http://' + host) ||
      (req.method === 'POST' &&
        (!origin ||
          req.headers['x-trace'] !== 'review' ||
          !req.headers['content-type']?.startsWith('application/json')))
    ) {
      return reply.code(403).send({ error: 'Откройте TRACE по локальной ссылке из терминала' });
    }
  });
}

export function registerStudioAgents(
  app: FastifyInstance,
  projectId: string,
  database: string,
  root: string,
) {
  const usage = registerAgents(app, projectId, database);
  const selectedModel = registerLogin(app, root);
  registerCodex(app, projectId, usage, { root, selectedModel });
  registerClaude(app, projectId, usage, { root });
  registerChatGPT(app, projectId, usage, registerChatGPTAuth(app, root));
}

// No project discovery, snapshots, Git, draft editing or test runner endpoints.
export async function connector({ database, ui }: { database: string; ui: string }) {
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  guardLocalRequests(app);
  app.setErrorHandler((_, req, reply) =>
    reply.code(400).send({ error: 'Не удалось обработать запрос к локальному агенту.' }),
  );
  const projectId = 'connector';
  registerStudioAgents(app, projectId, database, process.cwd());
  app.get('/api/workspace', async () => ({ projectId }));
  await app.register(serve, { root: ui, dotfiles: 'deny', cacheControl: false });
  app.get<{ Querystring: { view?: string } }>('/', async (req, reply) =>
    req.query.view === 'connect' ? reply.sendFile('index.html') : reply.redirect('/?view=connect'),
  );
  return app;
}
