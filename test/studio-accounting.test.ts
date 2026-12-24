import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerAgents } from '../src/studio-agents.js';
import { registerChatGPT } from '../src/studio-chatgpt.js';

it('reserves the last attempt across two SQLite connections and reports usage even for a rejected response', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'trace-accounting-'));
  const apps = [Fastify(), Fastify()];
  const agentId = randomUUID();
  let turns = 0;
  // Both handlers inspect capacity before either receives its model list.
  let unlock!: () => void;
  const barrier = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  let catalogs = 0;
  const provider: typeof fetch = async (url) => {
    if (String(url).endsWith('/models')) {
      if (++catalogs === 2) unlock();
      await barrier;
      return Response.json({ models: [{ slug: 'example', visibility: 'list' }] });
    }
    turns++;
    return new Response(
      'data: ' +
        JSON.stringify({
          type: 'response.incomplete',
          response: { usage: { input_tokens: 120, output_tokens: 25 } },
        }) +
        '\n\n',
    );
  };
  try {
    for (const app of apps) {
      registerChatGPT(
        app,
        'p',
        registerAgents(app, 'p', join(folder, 'shared.db')),
        {
          status: () => ({ ready: true, active: 'a', pending: false, message: '', revision: 2 }),
          access: async () => 'dummy',
        },
        provider,
      );
    }
    const responses = await Promise.all(
      apps.map((app) =>
        app.inject({
          method: 'POST',
          url: '/api/studio/chatgpt',
          payload: {
            agentId,
            projectId: 'p',
            model: 'example',
            prompt: 'hello',
            requestLimit: 1,
            revision: 2,
          },
        }),
      ),
    );
    expect(turns).toBe(1);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([429, 502]);
    const receipt = responses.find((r) => r.statusCode === 502)!.headers['x-trace-usage'];
    expect(JSON.parse(String(receipt))).toEqual({
      input: 120,
      output: 25,
      status: 'error',
      at: expect.any(String),
    });
    expect(responses.find((r) => r.statusCode === 429)!.headers['x-trace-usage']).toBeUndefined();
    const ledger = (await apps[0].inject('/api/studio/usage')).json().usage;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject(JSON.parse(String(receipt)));
  } finally {
    await Promise.all(apps.map((a) => a.close()));
    await rm(folder, { recursive: true, force: true });
  }
});
