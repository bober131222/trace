import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { registerAgents } from '../src/studio-agents.js';
import { registerCodex } from '../src/studio-codex.js';
import { registerLogin } from '../src/studio-login.js';

const route = '/api/studio/codex';
const url =
  'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=state';
const other = url.replace('auth.openai.com', 'chatgpt.com');
async function fixture(initial = 'ready', loginMs = 5000) {
  const dir = await mkdtemp(join(tmpdir(), 'trace-auth-test-'));
  const root = join(dir, 'project');
  await mkdir(root);
  const app = Fastify();
  onTestFinished(async () => {
    await app.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  const selectedModel = registerLogin(app, root, { loginMs });
  registerCodex(app, 'project', registerAgents(app, 'project', ':memory:'), { root, selectedModel });
  // No real HOME, authentication, installed CLI or network requests.
  vi.stubEnv('PATH', dir);
  vi.stubEnv('HOME', dir);
  vi.stubEnv('CODEX_HOME', dir);
  vi.stubEnv('OPENAI_API_KEY', 'secret');
  vi.stubEnv('CODEX_API_KEY', 'secret');
  const mode = (name: string) => writeFile(join(dir, 'mode'), name);
  await mode(initial);
  await writeFile(
    join(dir, 'codex'),
    `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
const mode=fs.readFileSync(__dirname+'/mode','utf8');
if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY || process.cwd() === __dirname+'/project')process.exit(1);
if(args.join(' ')==='exec --help') {
  console.log('--ignore-user-config --ephemeral --ignore-rules --skip-git-repo-check --json --sandbox --disable');
} else if(args.join(' ')==='login status'){
  console.error('Logged in using ChatGPT');
} else if(args[0]==='exec'){
  fs.readFileSync(0,'utf8');
  fs.writeFileSync(__dirname+'/executed',JSON.stringify(args));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'hello'}}));
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:2}}));
} else if (args[0]==='app-server') {
  if(!args.includes('stdio://'))process.exit(1);
  let ready=mode==='ready';
  const lines=require('node:readline').createInterface({input:process.stdin});
  const send=message=>console.log(JSON.stringify(message));
  lines.on('line',line=>{
    const {id,method,params}=JSON.parse(line);
    fs.appendFileSync(__dirname+'/log',method+'\\n');
    const ok=result=>send({id,result});
    if (method==='initialize')ok({userAgent:'private'});
    else if(method==='initialized')return;
    else if(method==='account/read'){
      if(params.refreshToken!==false)process.exit(1);
      const account=mode==='key'?{type:'apiKey'}:ready?{type:'chatgpt',email:'private',planType:'private'}:null;
      ok({account,userId:'private',requiresOpenaiAuth:true});
    }
    else if(method==='account/login/start'){
      if(params.type!=='chatgpt')process.exit(1);
      const authUrl=mode==='other'?${JSON.stringify(other)}:mode.startsWith('http')?mode:${JSON.stringify(url)};
      ok({type:'chatgpt',loginId:'private',authUrl});
      const completion=(loginId,success)=>send({method:'account/login/completed',params:{loginId,success,error:'private'}});
      completion('different-attempt',true);
      if(mode==='waiting'||mode.startsWith('http'))return;
      ready=mode!=='invalid';
      completion('private',mode!=='failure');
    }
    else if(method==='account/login/cancel'){
      if(params.loginId!=='private')process.exit(1);
      ok({status:'cancelled'});
    }
    else if(method==='model/list'){
      if(!ready||params.includeHidden!==false)process.exit(1);
      if(params.cursor==='next')return ok({data:[{id:'m2',model:'m2',displayName:'M2',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}],nextCursor:null});
      ok({data:[
        {id:'alias',model:'m1',displayName:'M1',supportedReasoningEfforts:[{reasoningEffort:'low'}],description:'private'},
        {id:'private',hidden:true},{id:'picture',inputModalities:['image']},{id:'--invalid'}
      ],nextCursor:'next'});
    }
    else process.exit(1);
  });
} else process.exit(1);
`,
    { mode: 0o755 },
  );
  const session = async () => (await app.inject(route + '/session')).json();
  const post = async (path: string, payload = {}) =>
    app.inject({ method: 'POST', url: route + path, payload });
  const send = (model: string) =>
    post('', { agentId: randomUUID(), model, projectId: 'project', prompt: 'hello' });
  const args = async () => JSON.parse(await readFile(join(dir, 'executed'), 'utf8'));
  const log = async () => (await readFile(join(dir, 'log'), 'utf8')).trim().split('\n');
  return { app, log, mode, session, post, selectedModel, send, args };
}

it('reads the managed account and paginated picker without returning personal fields or initiating login', async () => {
  const { app, session, log, selectedModel, send, args } = await fixture();
  expect(
    (await app.inject({ url: route + '/session', headers: { 'sec-fetch-site': 'cross-site' } })).statusCode,
  ).toBe(403);
  expect(selectedModel('m1')).toBeNull();
  const [a, b] = await Promise.all([session(), session()]);
  expect(a).toEqual(b);
  expect(a.ready).toBe(true);
  expect(JSON.stringify(a)).not.toContain('private');
  expect(a.models).toEqual([
    { id: 'm1', name: 'M1' },
    { id: 'm2', name: 'M2' },
  ]);
  expect(await log()).toEqual(['initialize', 'initialized', 'account/read', 'model/list', 'model/list']);
  expect(selectedModel('m1')).toBe('low');
  expect(selectedModel('m2')).toBeUndefined();
  expect(selectedModel('private')).toBeNull();
  expect((await send('private')).statusCode).toBe(400);
  expect((await send('m2')).statusCode).toBe(200);
  expect((await args()).join(' ')).not.toContain('model_reasoning_effort');
  expect((await send('m1')).statusCode).toBe(200);
  expect(await args()).toContain('model_reasoning_effort="low"');
}, 15000);

it('starts only the managed ChatGPT flow and confirms login with a matching event and a fresh account read', async () => {
  const { session, post, log } = await fixture('other');
  expect((await session()).ready).toBe(false);
  expect((await post('/login', { apiKey: 'private' })).statusCode).toBe(400);
  expect((await post('/login')).json()).toEqual({ url: other });
  await expect.poll(async () => (await session()).ready).toBe(true);
  expect((await log()).slice(-4)).toEqual([
    'account/login/start',
    'account/read',
    'model/list',
    'model/list',
  ]);
});

it('cancels the matching attempt without logging out and ignores unrelated success notifications', async () => {
  const { session, post, log } = await fixture('waiting');
  expect((await post('/login')).json()).toEqual({ url });
  expect(await session()).toMatchObject({ ready: false, pending: true, models: [] });
  expect((await post('/login')).statusCode).toBe(409);
  expect((await post('/cancel')).json()).toEqual({ ok: true });
  expect((await session()).ready).toBe(false);
  expect((await log()).at(-1)).toBe('account/login/cancel');
  expect(await log()).not.toContain('account/logout');
});

it('rejects spoofed provider origins, remote callbacks, token responses and other login methods', async () => {
  const { mode, post, session, log } = await fixture('key');
  expect((await session()).ready).toBe(false);
  expect((await post('/login')).statusCode).toBe(503);
  expect(await log()).not.toContain('account/login/start');
  for (const bad of [
    url.replace('.com/', '.com.example/'),
    url.replace('https:', 'http:'),
    url.replace('localhost', 'example.com'),
    url + '&access_token=secret',
  ]) {
    await mode(bad);
    const response = await post('/login');
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('secret');
    expect((await session()).ready).toBe(false);
  }
  vi.stubEnv('PATH', '');
  expect(await session()).toMatchObject({ ready: false, installed: false, models: [] });
}, 15000);

it('does not trust success without a ChatGPT account and eventually stops a stalled login', async () => {
  const { mode, session, post, selectedModel } = await fixture('invalid', 150);
  for (const state of ['invalid', 'failure', 'waiting']) {
    await mode(state);
    expect((await post('/login')).statusCode).toBe(200);
    await expect.poll(async () => (await session()).pending).not.toBe(true);
    expect(selectedModel('m1')).toBeNull();
  }
}, 15000);
