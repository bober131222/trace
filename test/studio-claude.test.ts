import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { projectEnvironment } from '../src/project.js';
import { registerAgents } from '../src/studio-agents.js';
import { registerClaude } from '../src/studio-claude.js';

const url = '/api/studio/claude';
const payload = { projectId: 'demo', agentId: randomUUID(), model: 'haiku', prompt: 'Вставь очередь' };
const reply = JSON.stringify({ message: 'Готово', nodes: [], edges: [] });
async function fixture(timeoutMs = 3000) {
  const dir = await mkdtemp(join(tmpdir(), 'claude-fixture-'));
  const root = join(dir, 'project');
  await mkdir(root);
  const app = Fastify();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  registerClaude(app, 'demo', registerAgents(app, 'demo', ':memory:'), { root, timeoutMs });
  vi.stubEnv('PATH', [root, dir].join(delimiter));
  vi.stubEnv('HOME', dir);
  vi.stubEnv('ANTHROPIC_API_KEY', 'fake-key');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://invalid.invalid');
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oauth');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'oauth');
  vi.stubEnv('NODE_OPTIONS', '--no-warnings');
  const mode = (value: string) => writeFile(join(dir, 'mode'), value);
  await mode('normal');
  await writeFile(
    join(root, 'claude'),
    `#!${process.execPath}
require('node:fs').writeFileSync(__dirname+'/executed','1');
`,
    { mode: 0o755 },
  );
  await writeFile(
    join(dir, 'claude'),
    `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
const mode=fs.readFileSync(__dirname+'/mode','utf8');
if(args[0]==='--help'){
 if(process.env.ANTHROPIC_API_KEY) process.exit(1);
 fs.writeSync(1,mode==='old'?'--tools':'--bare --tools --setting-sources --disable-slash-commands --strict-mcp-config --no-session-persistence');
} else {
 const prompt=fs.readFileSync(0,'utf8');
 const {ANTHROPIC_API_KEY:key,...env}=process.env;
 fs.appendFileSync(__dirname+'/calls',JSON.stringify({args,env,prompt,cwd:process.cwd(),files:fs.readdirSync('.'),validKey:key==='fake-key'})+'\\n');
 fs.writeSync(2,'private diagnostic');
 if(mode==='slow')setInterval(()=>{},1000);
 else if(mode==='failure')process.exit(1);
 else if(mode==='overflow')fs.writeFileSync(1,'x'.repeat(2**21));
 else {
  fs.writeSync(1,JSON.stringify({
   type:'result',subtype:'success',is_error:false,num_turns:mode==='multi'?2:1,stop_reason:mode==='truncated'?'max_tokens':'end_turn',
   result:mode==='leak'?key:${JSON.stringify(reply)},
   usage:mode==='missing'?undefined:{input_tokens:17,cache_creation_input_tokens:10,cache_read_input_tokens:90,output_tokens:22},
   permission_denials:mode==='tool'?[{tool_name:'Read'}]:[]
  }));
 }
}
`,
    { mode: 0o755 },
  );
  const send = (changes = {}) => app.inject({ method: 'POST', url, payload: { ...payload, ...changes } });
  const session = async () => (await app.inject(url + '/session')).json();
  const calls = async () =>
    (await readFile(join(dir, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const usage = async () => (await app.inject('/api/studio/usage')).json().usage;
  return { root, dir, send, session, calls, usage, mode };
}

it('uses the system Claude in bare mode with an explicit project-independent key and only the selected prompt', async () => {
  const { session, root, dir, send, calls, usage, mode } = await fixture();
  const state = await session();
  expect(state.ready).toBe(true);
  expect(state.models.map((m: { id: string }) => m.id)).toEqual(['haiku', 'sonnet', 'opus']);
  expect(existsSync(join(dir, 'calls'))).toBe(false);
  expect(await usage()).toEqual([]);
  expect((await send()).json()).toEqual({ content: reply, input: 117, output: 22 });
  const [call] = await calls();
  expect(call.prompt).toBe(payload.prompt);
  expect(call.args).toEqual(
    expect.arrayContaining([
      '--print',
      '--bare',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--no-session-persistence',
    ]),
  );
  for (const [flag, value] of [
    ['--tools', ''],
    ['--permission-mode', 'dontAsk'],
    ['--max-turns', '1'],
    ['--output-format', 'json'],
    ['--model', 'haiku'],
    ['--setting-sources', ''],
  ])
    expect(call.args[call.args.indexOf(flag) + 1]).toBe(value);
  expect(call.validKey).toBe(true);
  expect(call.env).toMatchObject({
    CLAUDE_CODE_MAX_RETRIES: '0',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '2048',
    CLAUDE_CONFIG_DIR: call.cwd,
    HOME: call.cwd,
  });
  expect(call.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  expect(call.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  expect(call.env.ANTHROPIC_BASE_URL).toBeUndefined();
  expect(call.env.NODE_OPTIONS).toBeUndefined();
  expect(call.files).toEqual([]);
  expect(existsSync(call.cwd)).toBe(false);
  expect(existsSync(join(root, 'executed'))).toBe(false);
  expect(await usage()).toEqual([
    expect.objectContaining({
      agentId: payload.agentId,
      model: 'claude/haiku',
      status: 'ok',
      input: 117,
      output: 22,
    }),
  ]);
  await mode('missing');
  expect((await send({ model: 'sonnet' })).json()).toEqual({ content: reply, input: null, output: null });
  expect(projectEnvironment().ANTHROPIC_API_KEY).toBeUndefined();
  expect(projectEnvironment(true).ANTHROPIC_API_KEY).toBeUndefined();
  expect(process.env.ANTHROPIC_API_KEY).toBe('fake-key');
}, 15000);

it('does not use login tokens, old CLIs or executables in the project', async () => {
  const { session, send, dir, root, mode, usage } = await fixture();
  for (const key of [undefined, 'sk-ant-oat01-test']) {
    vi.stubEnv('ANTHROPIC_API_KEY', key);
    expect(await session()).toMatchObject({ ready: false, models: [] });
    expect((await send()).statusCode).toBe(503);
  }
  vi.stubEnv('ANTHROPIC_API_KEY', 'fake-key');
  for (const change of [
    { projectId: 'other' },
    { agentId: 'bad' },
    { model: '--help' },
    { model: 'unknown' },
    { requestLimit: 0 },
    { prompt: 'x'.repeat(12001) },
    { apiKey: 'key' },
    { args: [] },
  ])
    expect((await send(change)).statusCode).toBe(400);
  await mode('old');
  expect((await session()).ready).toBe(false);
  await mode('normal');
  vi.stubEnv('PATH', root);
  expect((await send()).statusCode).toBe(503);
  expect(existsSync(join(root, 'executed'))).toBe(false);
  expect(existsSync(join(dir, 'calls'))).toBe(false);
  expect(await usage()).toEqual([]);
});

it('rejects tools, multi-turn or truncated answers, command failures and accidental key echoes', async () => {
  const { mode, send, usage } = await fixture();
  for (const state of ['tool', 'multi', 'truncated', 'leak', 'failure', 'overflow']) {
    await mode(state);
    const response = await send({ requestLimit: 6 });
    expect(response.statusCode).toBe(502);
    expect(response.body).not.toMatch(/private diagnostic|fake-key/);
  }
  const rows = await usage();
  expect(rows.map((r: { status: string }) => r.status)).toEqual([
    'overflow',
    'error',
    ...Array(4).fill('invalid_response'),
  ]);
  expect(rows.at(-1)).toMatchObject({ input: 117, output: 22 });
  expect(JSON.stringify(rows)).not.toMatch(/fake-key|private diagnostic|очередь/);
}, 15000);

it('applies the 24-hour limit for each agent even after failed calls', async () => {
  const { mode, send, calls } = await fixture();
  await mode('failure');
  expect((await send({ requestLimit: 1 })).statusCode).toBe(502);
  await mode('normal');
  expect((await send({ requestLimit: 1 })).statusCode).toBe(429);
  expect((await send({ agentId: randomUUID(), requestLimit: 1 })).statusCode).toBe(200);
  expect(await calls()).toHaveLength(2);
}, 15000);

it('stops stalled Claude calls and records the timeout', async () => {
  const { mode, send, usage } = await fixture(100);
  await mode('slow');
  expect((await send()).statusCode).toBe(504);
  expect((await usage())[0].status).toBe('timeout');
});
