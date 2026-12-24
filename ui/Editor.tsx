import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, Plus, Trash2, X } from 'lucide-react';
import { ZodError } from 'zod';
import { parsePlan, type Plan } from '../src/plan.js';
import { snapshot } from '../src/observation.js';
import { request } from './client.js';
import { toExpected, type SavedBoard } from './studio/src/trace.js';
import './editor.css';

type Props = { initial?: Plan; onSave: (plan: Plan) => Promise<void>; onClose: () => void };
type Row = { id: string; input: string; calls: string[]; result: string };

function rowFor({ id, input, expected }: Plan['scenarios'][number]): Row {
  return { id, input: JSON.stringify(input), calls: expected.calls.map(args => JSON.stringify(args)),
    result: JSON.stringify(expected.result) };
}

function blank(rows: Row[]) {
  let i = rows.length + 1;
  while (rows.some(row => row.id.trim() === 'case-' + i)) i++;
  return { id: 'case-' + i, input: '{}', calls: [], result: 'null' };
}

class FieldError extends Error {
  constructor(readonly field: string, message: string, readonly row?: number) { super(message); }
}

function json(raw: string, field: string, row: number) {
  try {
    return snapshot(JSON.parse(raw));
  } catch {
    throw new FieldError(field, 'Проверьте JSON. Строки и ключи объекта нужно заключить в двойные кавычки.', row);
  }
}

function readPlan(task: string, testFile: string, point: string, rows: Row[]) {
  const scenarios = rows.map(({ id, input, calls, result }, index) => ({
    id: id.trim(),
    input: json(input, 'input', index),
    expected: {
      calls: calls.map((text, i) => {
        const args = json(text, 'call-' + i, index);
        if (!Array.isArray(args)) {
          throw new FieldError('call-' + i, 'Запишите аргументы списком. Например, [1000] или [] для вызова без аргументов.', index);
        }
        return args;
      }),
      result: json(result, 'result', index),
    },
  }));
  try {
    return parsePlan({ version: 1, task: task.trim(), testFile: testFile.trim(), point: point.trim(), scenarios });
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const [field, index] = error.issues[0].path;
    if (field === 'testFile') throw new FieldError(field, 'Укажите путь от корня проекта, например tests/payment.test.ts. Переход через .. запрещён.');
    if (field === 'point') throw new FieldError(field, 'Укажите объект и метод через точку, например CashbackService.credit.');
    if (typeof index === 'number') throw new FieldError('id', 'У каждого сценария должен быть свой непустой ID.', index);
    throw new FieldError('task', 'Введите название задачи.');
  }
}

export function Editor({ initial, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nextField = useRef('');
  const [task, setTask] = useState(initial?.task ?? '');
  const [testFile, setTestFile] = useState(initial?.testFile ?? '');
  const [point, setPoint] = useState(initial?.point ?? '');
  const [rows, setRows] = useState<Row[]>(() => initial?.scenarios.map(rowFor) ?? [blank([])]);
  const [links, setLinks] = useState(initial?.expectedEdges);
  const [board, setBoard] = useState('');
  async function importLinks() {
    setIssue(undefined);
    setBusy(true);
    try {
      const row = await request<{revision:number;plan?:SavedBoard}>('studio/board');
      const plan = row.plan;
      if (!plan?.edges.length) throw Error('Сначала сохраните в Studio схему со связями.');
      const {expectedEdges} = toExpected(plan.nodes, plan.edges);
      if (links?.length && !confirm('Заменить связи в этом черновике связями с холста?')) return;
      setLinks(expectedEdges);
      setBoard('Studio · версия ' + row.revision + (plan.partial ? ' · неполная карта' : ''));
    } catch (error) {
      setIssue(new FieldError('', error instanceof Error ? error.message : 'Не удалось прочитать холст.'));
    } finally { setBusy(false); }
  }
  const [active, setActive] = useState(0);
  const [issue, setIssue] = useState<FieldError>();
  const [busy, setBusy] = useState(false);
  const row = rows[active];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  useEffect(() => {
    const name = issue?.field || nextField.current;
    if (!name) return;
    const field = dialog.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]');
    field?.focus();
    if (nextField.current) field?.select();
    nextField.current = '';
  }, [issue, rows]);

  function update(patch: Partial<Row>) {
    setRows(rows.map((item, i) => i === active ? { ...item, ...patch } : item));
  }
  function select(index: number) {
    setIssue(undefined);
    setActive(index);
  }
  function add(copy: boolean) {
    const empty = blank(rows);
    nextField.current = 'id';
    setRows([...rows, copy ? { ...row, id: empty.id } : empty]);
    select(rows.length);
  }
  function addCall() {
    nextField.current = 'call-' + row.calls.length;
    update({ calls: [...row.calls, '[]'] });
    setIssue(undefined);
  }
  function attrs(name: string) {
    const invalid = issue?.field === name;
    return { name, 'aria-invalid': invalid, 'aria-describedby': invalid ? 'editor-error' : undefined };
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    try {
      const plan = readPlan(task, testFile, point, rows);
      setIssue(undefined);
      setBusy(true);
      await onSave(links ? parsePlan({ ...plan, expectedEdges: links }) : plan);
      onClose();
    } catch (error) {
      const problem = error instanceof FieldError ? error :
        new FieldError('', error instanceof Error ? error.message : 'Не удалось сохранить черновик.');
      if (problem.row !== undefined) setActive(problem.row);
      setIssue(problem);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="editor" aria-labelledby="editor-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit} onChange={() => setIssue(undefined)}>
      <div className="editor-bar">
        <h2 id="editor-title">{initial ? 'Редактировать план' : 'Новая задача'}</h2>
        <button type="button" className="ghost" aria-label="Закрыть" disabled={busy} onClick={onClose}><X size={18}/></button>
      </div>
      <div className="editor-scroll">
      <fieldset disabled={busy}>
        <label>Название задачи
          <input {...attrs('task')} value={task} onChange={e => setTask(e.target.value)} placeholder="Что нужно изменить?"/>
        </label>
        <div className="editor-pair">
          <label>Путь к тесту от корня проекта
            <input {...attrs('testFile')} value={testFile} onChange={e => setTestFile(e.target.value)} placeholder="tests/payment.test.ts"/>
          </label>
          <label>Наблюдаемый метод
            <input {...attrs('point')} value={point} onChange={e => setPoint(e.target.value)} placeholder="CashbackService.credit"/>
          </label>
        </div>
        <div className="editor-row editor-heading">
          <h3>Сценарии · {rows.length}</h3>
          <button type="button" onClick={() => add(false)}><Plus size={15}/>Добавить сценарий</button>
        </div>
        <div className="editor-picker" role="group" aria-label="Выбор сценария">
          {rows.map(({ id }, i) => <button key={i} type="button" aria-pressed={i === active} onClick={() => select(i)}>
            {id || 'Сценарий ' + (i + 1)}
          </button>)}
        </div>
        <div className="editor-row">
          <label>ID сценария
            <input {...attrs('id')} value={row.id} onChange={e => update({ id: e.target.value })}/>
          </label>
          <button type="button" onClick={() => add(true)} aria-label="Копировать сценарий" title="Копировать сценарий"><Copy size={16}/></button>
          <button type="button" disabled={rows.length === 1} aria-label="Удалить сценарий" title="Удалить сценарий" onClick={() => {
            setRows(rows.filter((_, i) => i !== active));
            select(Math.min(active, rows.length - 2));
          }}><Trash2 size={16}/></button>
        </div>
        <div className="editor-pair">
          <label>Входные данные · JSON
            <textarea {...attrs('input')} rows={2} spellCheck={false} value={row.input} onChange={e => update({ input: e.target.value })}/>
          </label>
          <label>Ожидаемый результат · JSON
            <textarea {...attrs('result')} rows={2} spellCheck={false} value={row.result} onChange={e => update({ result: e.target.value })}/>
          </label>
        </div>
        <div className="editor-row editor-heading">
          <h3>Вызовы · {row.calls.length}</h3>
          <button type="button" onClick={addCall}>
            <Plus size={15}/>Добавить вызов
          </button>
        </div>
        {!row.calls.length && <p>Ожидаем, что метод не вызовут.</p>}
        {row.calls.map((call, i) => <div key={i} className="editor-row">
          <label>Аргументы вызова {i + 1} · массив JSON
            <textarea {...attrs('call-' + i)} rows={1} spellCheck={false} value={call}
              onChange={e => update({ calls: row.calls.with(i, e.target.value) })}/>
          </label>
          <button type="button" aria-label={'Удалить вызов ' + (i + 1)} onClick={() => {
            update({ calls: row.calls.filter((_, j) => j !== i) });
            setIssue(undefined);
          }}><X size={16}/></button>
        </div>)}
        <div className="editor-row editor-heading">
          <h3>Ожидаемые связи · {links?.length ?? 0}</h3>
          <button type="button" onClick={importLinks}>Взять из Studio</button>
        </div>
        {board && <p>{board}</p>}
        {links?.map(({from, to, kind}, index) => (
          <div className="editor-row" key={index}>
            <code className="editor-link">{from.file}{from.symbol && ' · '+from.symbol} → {to.file}{to.symbol && ' · '+to.symbol} ({kind})</code>
            <button type="button" aria-label={'Убрать связь ' + (index + 1)}
              onClick={() => setLinks(links.filter((_,i) => i !== index))}><X size={16}/></button>
          </div>
        ))}
      </fieldset>
      </div>
      {issue && <p role="alert" id="editor-error">{issue.message}</p>}
      <div className="editor-bar editor-actions">
        <button type="button" className="ghost" onClick={onClose} disabled={busy}>Отмена</button>
        <button className="primary" type="submit" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить черновик'}</button>
      </div>
    </form>
  </dialog>;
}
