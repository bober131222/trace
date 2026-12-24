import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { registerAgents } from '../src/studio-agents.js';
import { registerCodex } from '../src/studio-codex.js';

const url = '/api/studio/codex';
const payload = { projectId: 'demo', agentId: randomUUID(), model: 'default', prompt: 'Привет!' };
async function fixture(timeoutMs = 3000) {
  const dir = await mkdtemp(join(tmpdir(), 'test-codex-'));
  const root = join(dir, 'project');
  await mkdir(root);
  const app = Fastify();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const database = registerAgents(app, 'demo', ':memory:');
  registerCodex(app, 'demo', database, { root, timeoutMs });
  // A test never inherits a real CLI on PATH or an actual user's login directory.
  vi.stubEnv('PATH', [root, dir].join(delimiter));
  vi.stubEnv('HOME', dir);
  vi.stubEnv('CODEX_HOME', dir);
  vi.stubEnv('OPENAI_API_KEY', 'private');
  vi.stubEnv('CODEX_API_KEY', 'private');
  vi.stubEnv('NODE_OPTIONS', '--no-warnings');
  const mode = (text: string) => writeFile(join(dir, 'mode'), text);
  await mode('normal');
  await writeFile(
    join(root, 'codex'),
    `#!${process.execPath}
require('node:fs').writeFileSync(__dirname+'/executed','1');
`,
    { mode: 0o755 },
  );
  await writeFile(
    join(dir, 'codex'),
    `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
const mode=fs.readFileSync(__dirname+'/mode','utf8');
if (args.join(' ')==='exec --help') {
 fs.writeSync(1,mode==='old'?'--json':'--ignore-user-config --ephemeral --ignore-rules --skip-git-repo-check --json --sandbox --disable');
} else if (args.join(' ')==='login status') {
 fs.writeSync(2,mode==='key'?'Logged in using an API key: private':'Logged in using ChatGPT');
} else if (args[0]==='exec') {
 const prompt=fs.readFileSync(0,'utf8');
 fs.appendFileSync(__dirname+'/calls',JSON.stringify({args,prompt,env:process.env,cwd:process.cwd(),files:fs.readdirSync('.')})+'\\n');
 const emit=(event)=>fs.writeSync(1,JSON.stringify(event)+'\\n');
 fs.writeSync(2,'private');
 if(mode==='slow')setInterval(()=>{},1000);
 else if(mode==='failure') process.exit(1);
 else if(mode==='overflow')fs.writeFileSync(1,'x'.repeat(2**21));
 else {
 emit({type:'thread.started'});
 emit({type:'turn.started'});
 emit({type:'item.completed',item:{type:'reasoning',text:'private'}});
 if(mode==='tool')emit({type:'item.completed',item:{type:'command_execution'}});
 emit({type:'item.completed',item:{type:'agent_message',text:'Здравствуйте!'}});
 if(mode!=='unfinished')emit({type:'turn.completed',usage:mode==='missing'?{}:{input_tokens:137,output_tokens:0}});
 }
} else process.exit(1);
`,
    { mode: 0o755 },
  );
  const send = (changes = {}) => app.inject({ method: 'POST', url, payload: { ...payload, ...changes } });
  const calls = async () =>
    (await readFile(join(dir, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const usage = async () => (await app.inject('/api/studio/usage')).json().usage;
  return { app, dir, root, mode, send, calls, usage };
}

it('checks ChatGPT login, runs one ephemeral turn on stdin, and records only CLI usage', async () => {
  const { app, root, send, calls, usage, mode } = await fixture();
  expect((await app.inject(url)).json().ready).toBe(true);
  expect((await send()).json()).toEqual({ content: 'Здравствуйте!', input: 137, output: 0 });
  const [call] = await calls();
  expect(call.prompt).toBe(payload.prompt);
  expect(call.args).toEqual(
    expect.arrayContaining([
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--json',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      'shell_tool',
      'unified_exec',
      'plugins',
      'multi_agent',
      'memories',
      'web_search="disabled"',
      'model_reasoning_effort="low"',
      'forced_login_method="chatgpt"',
    ]),
  );
  expect(call.args.at(-1)).toBe('-');
  expect(call.args).not.toContain('-m');
  expect(call.args).not.toContain(payload.prompt);
  expect(call.files).toEqual([]);
  expect(existsSync(call.cwd)).toBe(false);
  expect(existsSync(join(root, 'executed'))).toBe(false);
  expect(call.env.OPENAI_API_KEY).toBeUndefined();
  expect(call.env.CODEX_API_KEY).toBeUndefined();
  expect(call.env.NODE_OPTIONS).toBeUndefined();
  expect(await usage()).toEqual([
    expect.objectContaining({
      agentId: payload.agentId,
      model: 'codex/default',
      input: 137,
      output: 0,
      status: 'ok',
    }),
  ]);
  await mode('missing');
  expect((await send({ model: 'model-1.0' })).json()).toEqual({
    content: 'Здравствуйте!',
    input: null,
    output: null,
  });
  expect((await calls())[1].args.slice(-3)).toEqual(['-m', 'model-1.0', '-']);
}, 15000);

it('rejects unknown fields, projects, models, long input, old CLIs, API keys and binaries from the project', async () => {
  const { app, dir, root, mode, send, usage } = await fixture();
  for (const change of [
    { model: '--help' },
    { projectId: 'other' },
    { agentId: 'bad' },
    { prompt: ' '.repeat(12001) },
    { prompt: 'x'.repeat(12001) },
    { args: [] },
  ])
    expect((await send(change)).statusCode).toBe(400);
  for (const status of ['old', 'key']) {
    await mode(status);
    const check = await app.inject(url);
    expect(check.json().ready).toBe(false);
    expect(check.body).not.toContain('private');
    expect((await send()).statusCode).toBe(403);
  }
  vi.stubEnv('PATH', root);
  expect((await send()).statusCode).toBe(503);
  expect(existsSync(join(root, 'executed'))).toBe(false);
  expect(existsSync(join(dir, 'calls'))).toBe(false);
  expect(await usage()).toEqual([]);
}, 15000);

it('fails closed on tools, truncated output, CLI errors and oversized output, without leaking stderr', async () => {
  const { mode, send, usage } = await fixture();
  for (const status of ['tool', 'unfinished', 'failure', 'overflow']) {
    await mode(status);
    const res = await send({ requestLimit: 4 });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('private');
  }
  expect((await usage()).map((r: { status: string }) => r.status)).toEqual([
    'overflow',
    'error',
    'invalid_response',
    'invalid_response',
  ]);
}, 15000);

it('stops stalled turns and records timeout', async () => {
  const { mode, send, usage } = await fixture(100);
  await mode('slow');
  expect((await send()).statusCode).toBe(504);
  expect((await usage())[0].status).toBe('timeout');
});

it('checks the 24-hour ceiling per agent before launching a paid turn, including failed turns', async () => {
  const { send, mode, calls } = await fixture();
  await mode('failure');
  expect((await send({ requestLimit: 1 })).statusCode).toBe(502);
  await mode('normal');
  expect((await send({ requestLimit: 1 })).statusCode).toBe(429);
  expect((await send({ requestLimit: 0 })).statusCode).toBe(400);
  expect((await send({ agentId: randomUUID(), requestLimit: 1 })).statusCode).toBe(200);
  expect(await calls()).toHaveLength(2);
}, 15000);
