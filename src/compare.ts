import { parseObservation, parsePlan, type Plan } from './plan.js';
import type { Json, Observation } from './observation.js';

type Scenario = Plan['scenarios'][number];
type Difference = { path: string; expected: Json; actual: Json };
type Verdict =
  | { id: string; status: 'unverified'; reason: string }
  | { id: string; status: 'matched' | 'mismatch'; differences: Difference[] };

export interface Report {
  status: Verdict['status'];
  scenarios: Verdict[];
  issues: string[];
}

// Both inputs are validated JSON. Object keys are unordered, array items are not.
function equal(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

function assess(scenario: Scenario, point: string, rows: Observation[]): Verdict {
  const { id, expected } = scenario;
  const unavailable = (reason: string): Verdict => ({ id, status: 'unverified', reason });
  if (!rows.length) return unavailable('No observation');
  if (rows.length !== 1) return unavailable('Duplicate observations');
  const [row] = rows;
  if (row.point !== point) return unavailable('Different observation point');
  if (!equal(row.input, scenario.input)) return unavailable('Different scenario input');
  if (row.status === 'unverified') return unavailable(row.error);

  const differences: Difference[] = [];
  function check(path: string, expected: Json, actual: Json) {
    if (!equal(expected, actual)) differences.push({ path, expected, actual });
  }

  check('calls.length', expected.calls.length, row.calls.length);
  for (let i = 0; i < Math.min(expected.calls.length, row.calls.length); i++) {
    check(`calls[${i}]`, expected.calls[i], row.calls[i]);
  }
  check('result', expected.result, row.result);
  return { id, status: differences.length ? 'mismatch' : 'matched', differences };
}

/** A broken plan is a validation error. Broken evidence cannot prove a match. */
export function compare(rawPlan: unknown, observations: unknown): Report {
  const plan = parsePlan(rawPlan);
  const groups = new Map<string, Observation[]>(plan.scenarios.map(s => [s.id, []]));
  const issues: string[] = [];
  const invalid = new Set<string>();
  if (!Array.isArray(observations)) {
    issues.push('Expected an array of observations');
  } else {
    for (let index = 0; index < observations.length; index++) {
      const raw = observations[index];
      try {
        const observation = parseObservation(raw);
        const group = groups.get(observation.id);
        if (group) group.push(observation);
        else issues.push(`Unknown scenario ID: ${observation.id}`);
      } catch (error) {
        // A corrupt duplicate must not leave the same ID green in the UI.
        const id = raw && typeof raw === 'object'
          ? Object.getOwnPropertyDescriptor(raw, 'id')?.value : undefined;
        if (typeof id === 'string') invalid.add(id);
        issues.push(`observations[${index}]: ${error instanceof Error ? error.message : 'Invalid data'}`);
      }
    }
  }
  const scenarios = plan.scenarios.map((s): Verdict => invalid.has(s.id)
    ? { id: s.id, status: 'unverified', reason: 'Invalid observation' }
    : assess(s, plan.point, groups.get(s.id)!));
  const incomplete = issues.length > 0 || scenarios.some(s => s.status === 'unverified');
  const mismatch = scenarios.some(s => s.status === 'mismatch');
  return { status: incomplete ? 'unverified' : mismatch ? 'mismatch' : 'matched', scenarios, issues };
}
