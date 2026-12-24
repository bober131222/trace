export type Json = null | boolean | string | number | Json[] | { [key: string]: Json };

type Identity = { id: string; point: string; input: Json };

export type Observation = Identity & (
  | { status: 'observed'; attached: true; calls: Json[][]; result: Json }
  | { status: 'unverified'; attached: boolean; error: string }
);

// JSON.stringify alone drops undefined, calls toJSON and turns NaN into null.
// Fail closed instead of creating plausible but incorrect evidence.
export function snapshot(value: unknown, path = '$', seen = new Set<object>()): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const invalid = () => new TypeError(`${path}: expected a JSON value`);
  if (typeof value !== 'object' || seen.has(value)) throw invalid();
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!array && prototype !== Object.prototype && prototype !== null) throw invalid();

  seen.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) throw invalid();
    const entries: [string, Json][] = [];
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || (array && key !== String(entries.length))) throw invalid();
      const prop = Object.getOwnPropertyDescriptor(value, key);
      if (!prop?.enumerable || !('value' in prop)) throw invalid();
      entries.push([key, snapshot(prop.value, `${path}.${key}`, seen)]);
    }
    return array ? entries.map(([, item]) => item) : Object.fromEntries(entries);
  } finally {
    seen.delete(value);
  }
}
