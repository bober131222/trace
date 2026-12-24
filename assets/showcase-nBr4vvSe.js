import{p as w,a as S}from"./main-DJk_57IV.js";import"./index-D-3F69Bs.js";import"./TraceBrand-Cb1xMBF-.js";function b(e,t){if(e===t)return!0;if(!e||!t||typeof e!="object"||typeof t!="object")return!1;if(Array.isArray(e))return Array.isArray(t)&&e.length===t.length&&e.every((o,s)=>b(o,t[s]));if(Array.isArray(t))return!1;const n=Object.keys(e);return n.length===Object.keys(t).length&&n.every(o=>Object.hasOwn(t,o)&&b(e[o],t[o]))}function P(e,t,n){const{id:o,expected:s}=e,c=r=>({id:o,status:"unverified",reason:r});if(!n.length)return c("No observation");if(n.length!==1)return c("Duplicate observations");const[i]=n;if(i.point!==t)return c("Different observation point");if(!b(i.input,e.input))return c("Different scenario input");if(i.status==="unverified")return c(i.error);const a=[];function u(r,l,p){b(l,p)||a.push({path:r,expected:l,actual:p})}u("calls.length",s.calls.length,i.calls.length);for(let r=0;r<Math.min(s.calls.length,i.calls.length);r++)u(`calls[${r}]`,s.calls[r],i.calls[r]);return u("result",s.result,i.result),{id:o,status:a.length?"mismatch":"matched",differences:a}}function C(e,t){const n=w(e),o=new Map(n.scenarios.map(r=>[r.id,[]])),s=[],c=new Set;if(!Array.isArray(t))s.push("Expected an array of observations");else for(let r=0;r<t.length;r++){const l=t[r];try{const p=S(l),m=o.get(p.id);m?m.push(p):s.push(`Unknown scenario ID: ${p.id}`)}catch(p){const m=l&&typeof l=="object"?Object.getOwnPropertyDescriptor(l,"id")?.value:void 0;typeof m=="string"&&c.add(m),s.push(`observations[${r}]: ${p instanceof Error?p.message:"Invalid data"}`)}}const i=n.scenarios.map(r=>c.has(r.id)?{id:r.id,status:"unverified",reason:"Invalid observation"}:P(r,n.point,o.get(r.id))),a=s.length>0||i.some(r=>r.status==="unverified"),u=i.some(r=>r.status==="mismatch");return{status:a?"unverified":u?"mismatch":"matched",scenarios:i,issues:s}}const O=1,j="Кешбэк за успешную оплату от 1 000 ₽ включительно",A="payment.test.ts",E="CashbackService.credit",D=[{id:"threshold",input:{amount:1e3,approved:!0},expected:{calls:[[1e3]],result:50}},{id:"above",input:{amount:1200,approved:!0},expected:{calls:[[1200]],result:60}},{id:"below",input:{amount:900,approved:!0},expected:{calls:[],result:0}},{id:"declined",input:{amount:1200,approved:!1},expected:{calls:[],result:0}}],x={version:O,task:j,testFile:A,point:E,scenarios:D};class ${credits=[];async credit(t){const n=t*.05;return this.credits.push(n),n}}async function I({amount:e,approved:t},n){return!t||e<1e3?0:n.credit(e)}async function N({amount:e,approved:t},n){return!t||e<=1e3?0:n.credit(e)}async function T({amount:e,approved:t},n){return!t||e<1e3?0:(await n.credit(e),n.credit(e))}async function q(e,t,n){const o={id:t,input:n,point:"CashbackService.credit"},s=new $,c=s.credit.bind(s),i=[];s.credit=(...a)=>(i.push(a),c(...a));try{const a=await e(n,s);return{...o,status:"observed",attached:!0,calls:i,result:a}}catch(a){return{...o,status:"unverified",attached:!0,error:String(a)}}}const v=`export type Payment = { amount: number; approved: boolean };

// Local ledger for a single customer. All values in this example are whole rubles.
export class CashbackService {
  readonly credits: number[] = [];

  async credit(amount: number): Promise<number> {
    const reward = amount * 0.05;
    this.credits.push(reward);
    return reward;
  }
}

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount < 1000) return 0;
  return cashback.credit(amount);
}
`,J=`import type { Payment, CashbackService } from '../../examples/cashback/payment.js';

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount <= 1000) return 0;
  return cashback.credit(amount);
}
`,L=`import type { Payment, CashbackService } from '../../examples/cashback/payment.js';

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount < 1000) return 0;
  await cashback.credit(amount);
  return cashback.credit(amount);
}
`,M=`import { CashbackService, type Payment, type pay } from '../../examples/cashback/payment.js';
import type { Observation } from '../../src/observation.js';

// В браузере каждый пример получает собственный экземпляр сервиса.
// Записываем аргументы и передаём вызов настоящему методу.
export async function runScenario(
  implementation: typeof pay,
  id: string,
  input: Payment,
): Promise<Observation> {
  const identity = { id, input, point: 'CashbackService.credit' };
  const cashback = new CashbackService();
  const credit = cashback.credit.bind(cashback);
  const calls: number[][] = [];
  cashback.credit = (...args) => {
    calls.push(args);
    return credit(...args);
  };
  try {
    const result = await implementation(input, cashback);
    return { ...identity, status: 'observed', attached: true, calls, result };
  } catch (error) {
    return { ...identity, status: 'unverified', attached: true, error: String(error) };
  }
}
`,U={correct:I,boundary:N,double:T},k="export async function pay(";function g(e){const t=e==="boundary"?J:e==="double"?L:v;return{"payment.ts":v.slice(0,v.indexOf(k))+t.slice(t.indexOf(k)),"payment.test.ts":M}}const y=w(x),d={id:"cashback",draft:y,versions:[],runs:[],revision:1,draftSource:"legacy",proposals:[]};let f="correct",h;async function F(e){const t=new AbortController;h=t;try{const n=Date.now(),o=U[f],s=await Promise.all(x.scenarios.map(({id:u,input:r})=>q(o,u,{...r}))),c=t.signal.aborted,i=C(e.plan,c?[]:s);c&&i.issues.unshift("Проверка отменена");const a={id:"run-"+(d.runs.length+1),created:n,duration:Date.now()-n,version:e.number,fingerprint:f,invalidated:!1,observations:s,report:i};return d.runs.unshift(a),a}finally{h=void 0}}async function R(e,t){const[n,o]=e.split("?"),s=d.runs[0],c=d.versions[0];if(n==="state")return{project:"cashback-demo",root:"cashback-demo",demo:!0,trusted:!0,busy:!!h,tasks:[{id:d.id,title:y.task}],task:d,stale:!!s&&s.fingerprint!==f};if(n==="files"){const a=new URLSearchParams(o),u=d.runs.find(r=>r.id===a.get("runId"));if(a.get("id")!==d.id||!u)throw Error("Запуск не найден");return{before:g(c.fingerprint),after:g(u.fingerprint)}}if(n==="cancel")return h?.abort(),{ok:!0};if(h)throw Error("Дождитесь завершения проверки");const i=t;if(n==="example"){const a=i?.variant;if(!c||a!=="boundary"&&a!=="double"&&a!=="correct")throw Error("Выберите один из трёх примеров после утверждения плана");return f=a,{ok:!0}}if(i?.id!==d.id)throw Error("Доступна только учебная задача");if(n==="approve"){if(c||JSON.stringify(i.plan)!==JSON.stringify(y))throw Error("Доступно только утверждение исходного плана");const a={number:1,plan:y,created:Date.now(),head:"browser",fingerprint:f};return d.versions.push(a),a}if(!c||i.version!==c.number)throw Error("Сначала утвердите план");if(n==="run")return F(c);if(n==="accept"){if(!s||i.runId!==s.id||s.fingerprint!==f||s.report.status!=="matched")throw Error("Нужна новая успешная проверка текущей версии");return s.accepted??=Date.now(),{ok:!0}}throw Error("Эта операция доступна только в локальном режиме")}async function H(e,t){return structuredClone(await R(e,t))}export{H as showcase};
