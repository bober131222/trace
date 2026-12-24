import { vi } from 'vitest';
import { snapshot, type Json, type Observation } from './observation.js';

type Options = {
  id: string;
  point: string;
  input: unknown;
  target: object;
  method: string;
  run: () => unknown;
};

// Inspect the descriptor without invoking accessors during setup.
function originalMethod(target: object, key: string) {
  for (let obj: object | null = target; obj; obj = Object.getPrototypeOf(obj)) {
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (!descriptor) continue;
    if (typeof descriptor.value !== 'function') break;
    // A second observation of the same method would otherwise reuse the live spy.
    if (vi.isMockFunction(descriptor.value)) {
      throw new Error(`Cannot observe ${key}: already mocked or under observation`);
    }
    return descriptor.value as (...args: unknown[]) => unknown;
  }
  throw new Error(`Cannot observe ${key}: expected a method`);
}

function errorMessage(error: unknown): string {
  try {
    return (error instanceof Error ? error.message : String(error)) || 'Unknown error';
  } catch {
    return 'Unprintable error';
  }
}

/** Run one scenario. The caller must await all work that belongs to it. */
export async function observe(options: Options): Promise<Observation> {
  const { id, point, target, method, run } = options;
  const identity = { id, point, input: snapshot(options.input) };
  let attached = false;
  try {
    if (!method || !point.endsWith('.' + method) || point.length <= method.length + 1) {
      throw new Error('Observation point must be qualified and match the method');
    }
    const original = originalMethod(target, method);
    const calls: Json[][] = [];
    let captureFailed = false;
    function record(this: unknown, ...args: unknown[]) {
      // Vitest keeps references. Take a copy before the real method mutates them.
      try {
        calls.push(args.map(arg => snapshot(arg)));
      } catch {
        // A recorder failure must not change the application's control flow.
        captureFailed = true;
      }
      return Reflect.apply(original, this, args);
    }

    const receiver = target as Record<string, typeof original>;
    const spy = vi.spyOn(receiver, method);
    try {
      spy.mockImplementation(record);
      attached = true;
      const result = snapshot(await run());
      if (captureFailed) throw new Error(`Non-JSON arguments for ${method}`);
      if (receiver[method] !== spy || spy.getMockImplementation() !== record ||
          spy.mock.calls.length !== calls.length) {
        throw new Error(`Observation interrupted for ${method}`);
      }
      return { ...identity, status: 'observed', attached: true, calls: calls.slice(), result };
    } finally {
      spy.mockRestore();
    }
  } catch (error) {
    return {
      ...identity,
      status: 'unverified',
      attached,
      error: errorMessage(error),
    };
  }
}
