import{p as C,a as j,n as I,_ as $,o as w,b as x,u as N,d as J}from"./main-CPdXYxKE.js";import"./index-nTj__sA-.js";import"./TraceBrand-Cb1xMBF-.js";function v(e,t){if(e===t)return!0;if(!e||!t||typeof e!="object"||typeof t!="object")return!1;if(Array.isArray(e))return Array.isArray(t)&&e.length===t.length&&e.every((c,r)=>v(c,t[r]));if(Array.isArray(t))return!1;const n=Object.keys(e);return n.length===Object.keys(t).length&&n.every(c=>Object.hasOwn(t,c)&&v(e[c],t[c]))}function T(e,t,n){const{id:c,expected:r}=e,o=a=>({id:c,status:"unverified",reason:a});if(!n.length)return o("No observation");if(n.length!==1)return o("Duplicate observations");const[i]=n;if(i.point!==t)return o("Different observation point");if(!v(i.input,e.input))return o("Different scenario input");if(i.status==="unverified")return o(i.error);const s=[];function d(a,f,p){v(f,p)||s.push({path:a,expected:f,actual:p})}d("calls.length",r.calls.length,i.calls.length);for(let a=0;a<Math.min(r.calls.length,i.calls.length);a++)d(`calls[${a}]`,r.calls[a],i.calls[a]);return d("result",r.result,i.result),{id:c,status:s.length?"mismatch":"matched",differences:s}}function E(e,t){const n=C(e),c=new Map(n.scenarios.map(a=>[a.id,[]])),r=[],o=new Set;if(!Array.isArray(t))r.push("Expected an array of observations");else for(let a=0;a<t.length;a++){const f=t[a];try{const p=j(f),h=c.get(p.id);h?h.push(p):r.push(`Unknown scenario ID: ${p.id}`)}catch(p){const h=f&&typeof f=="object"?Object.getOwnPropertyDescriptor(f,"id")?.value:void 0;typeof h=="string"&&o.add(h),r.push(`observations[${a}]: ${p instanceof Error?p.message:"Invalid data"}`)}}const i=n.scenarios.map(a=>o.has(a.id)?{id:a.id,status:"unverified",reason:"Invalid observation"}:T(a,n.point,c.get(a.id))),s=r.length>0||i.some(a=>a.status==="unverified"),d=i.some(a=>a.status==="mismatch");return{status:s?"unverified":d?"mismatch":"matched",scenarios:i,issues:r}}const q=1,L="Кешбэк за успешную оплату от 1 000 ₽ включительно",M="payment.test.ts",U="CashbackService.credit",_=[{id:"threshold",input:{amount:1e3,approved:!0},expected:{calls:[[1e3]],result:50}},{id:"above",input:{amount:1200,approved:!0},expected:{calls:[[1200]],result:60}},{id:"below",input:{amount:900,approved:!0},expected:{calls:[],result:0}},{id:"declined",input:{amount:1200,approved:!1},expected:{calls:[],result:0}}],A={version:q,task:L,testFile:M,point:U,scenarios:_};class F{credits=[];async credit(t){const n=t*.05;return this.credits.push(n),n}}async function K({amount:e,approved:t},n){return!t||e<1e3?0:n.credit(e)}async function R({amount:e,approved:t},n){return!t||e<=1e3?0:n.credit(e)}async function V({amount:e,approved:t},n){return!t||e<1e3?0:(await n.credit(e),n.credit(e))}async function z(e,t,n){const c={id:t,input:n,point:"CashbackService.credit"},r=new F,o=r.credit.bind(r),i=[];r.credit=(...s)=>(i.push(s),o(...s));try{const s=await e(n,r);return{...c,status:"observed",attached:!0,calls:i,result:s}}catch(s){return{...c,status:"unverified",attached:!0,error:String(s)}}}const k=`export type Payment = { amount: number; approved: boolean };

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
`,B=`import type { Payment, CashbackService } from '../../examples/cashback/payment.js';

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount <= 1000) return 0;
  return cashback.credit(amount);
}
`,G=`import type { Payment, CashbackService } from '../../examples/cashback/payment.js';

export async function pay(
  { amount, approved }: Payment,
  cashback: Pick<CashbackService, 'credit'>,
): Promise<number> {
  if (!approved || amount < 1000) return 0;
  await cashback.credit(amount);
  return cashback.credit(amount);
}
`,H=`import { CashbackService, type Payment, type pay } from '../../examples/cashback/payment.js';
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
`,Q={correct:K,boundary:R,double:V},S="export async function pay(";function P(e){const t=e==="boundary"?B:e==="double"?G:k;return{"payment.ts":k.slice(0,k.indexOf(S))+t.slice(t.indexOf(S)),"payment.test.ts":H}}const m=C(A),u={id:"cashback",draft:m,versions:[],runs:[],revision:1,draftSource:"legacy",proposals:[]};let l="correct",y;const D="trace:cashback-plan:v1",b=I().int().min(0).max(864e13),O=$(["correct","boundary","double"]),W=w({approved:b,variant:O,runs:x(w({created:b,duration:b,fingerprint:O,accepted:b.optional(),cancelled:J(),observations:x(N()).max(m.scenarios.length)})).max(50)});let g;function X(){if(!(typeof window>"u"))try{const e=sessionStorage.getItem(D);if(!e)return;if(e.length>5e5)throw Error();const t=W.parse(JSON.parse(e)),n=t.runs.map(({cancelled:c,observations:r,...o},i)=>{const s=r.map(j),d=E(m,c?[]:s);if(c&&d.issues.unshift("Проверка отменена"),o.accepted!==void 0&&d.status!=="matched")throw Error();return{...o,observations:s,report:d,id:"run-"+(t.runs.length-i),version:1,invalidated:!1,...c&&{failure:"cancelled"}}});u.versions.push({number:1,plan:m,created:t.approved,head:"browser",fingerprint:"correct"}),u.runs=n,l=t.variant}catch{g="Не удалось восстановить историю этой вкладки. Открыт исходный план."}}X();function Y(){if(!(typeof window>"u"||!u.versions.length))try{const e=u.runs.slice(0,50).map(({created:t,duration:n,fingerprint:c,observations:r,accepted:o,failure:i})=>({created:t,duration:n,fingerprint:c,observations:r,accepted:o,cancelled:i==="cancelled"}));sessionStorage.setItem(D,JSON.stringify({approved:u.versions[0].created,variant:l,runs:e})),g=void 0}catch{g="Хранилище недоступно. Новые результаты исчезнут при обновлении страницы."}}async function Z(e){const t=new AbortController;y=t;try{const n=Date.now(),c=Q[l],r=await Promise.all(A.scenarios.map(({id:d,input:a})=>z(c,d,{...a}))),o=t.signal.aborted,i=E(e.plan,o?[]:r);o&&i.issues.unshift("Проверка отменена");const s={id:"run-"+(u.runs.length+1),created:n,duration:Date.now()-n,version:e.number,fingerprint:l,invalidated:!1,observations:r,report:i};return o&&(s.failure="cancelled"),u.runs.unshift(s),s}finally{y=void 0}}async function ee(e,t){const[n,c]=e.split("?"),r=u.runs[0],o=u.versions[0];if(n==="state")return{warning:g,demoVariant:l,project:"cashback-demo",root:"cashback-demo",demo:!0,trusted:!0,busy:!!y,tasks:[{id:u.id,title:m.task}],task:u,stale:!!r&&r.fingerprint!==l};if(n==="files"){const s=new URLSearchParams(c),d=u.runs.find(a=>a.id===s.get("runId"));if(s.get("id")!==u.id||!d)throw Error("Запуск не найден");return{before:P(o.fingerprint),after:P(d.fingerprint)}}if(n==="cancel")return y?.abort(),{ok:!0};if(y)throw Error("Дождитесь завершения проверки");const i=t;if(n==="example"){const s=i?.variant;if(!o||s!=="boundary"&&s!=="double"&&s!=="correct")throw Error("Выберите один из трёх примеров после утверждения плана");return l=s,{ok:!0}}if(i?.id!==u.id)throw Error("Доступна только учебная задача");if(n==="approve"){if(o||JSON.stringify(i.plan)!==JSON.stringify(m))throw Error("Доступно только утверждение исходного плана");const s={number:1,plan:m,created:Date.now(),head:"browser",fingerprint:l};return u.versions.push(s),s}if(!o||i.version!==o.number)throw Error("Сначала утвердите план");if(n==="run")return Z(o);if(n==="accept"){if(!r||i.runId!==r.id||r.fingerprint!==l||r.report.status!=="matched")throw Error("Нужна новая успешная проверка текущей версии");return r.accepted??=Date.now(),{ok:!0}}throw Error("Эта операция доступна только в локальном режиме")}async function se(e,t){const n=await ee(e,t);return["approve","example","run","accept"].includes(e)&&Y(),structuredClone(n)}export{se as showcase};
