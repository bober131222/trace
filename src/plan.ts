import { z } from 'zod';
import { snapshot, type Json } from './observation.js';

if (typeof window !== 'undefined') z.config({ jitless: true });

const label = z.string().min(1).refine(s => s.trim() === s && !/[\x00-\x1f]/.test(s),
  'Expected a non-empty label without surrounding whitespace or control characters');
const point = label.refine(s => s.split('.').length >= 2 && s.split('.').every(p => p.trim() === p && p.length),
  'Expected a qualified method, e.g. CashbackService.credit');
const testFile = label.refine(s =>
  !/[:\\]/.test(s) && s.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part)),
  'Expected a project-relative path with / separators and no traversal');

// Both parsers run snapshot first, including on values coming from JS rather
// than JSON text. A required field must also be present (null is valid).
const json = z.custom<Json>(v => v !== undefined, 'Missing JSON value');
const evidence = { calls: z.array(z.array(json)), result: json };
const identity = { id: label, input: json };

const endpoint=z.strictObject({file:testFile,symbol:label.optional()});
const schema = z.strictObject({
  expectedEdges:z.array(z.strictObject({kind:z.enum(['call','import','reexport']),from:endpoint,to:endpoint})).max(100).optional(),
  version: z.literal(1),
  task: label,
  testFile,
  point,
  scenarios: z.array(z.strictObject({
    ...identity,
    expected: z.strictObject(evidence),
  })).min(1),
}).superRefine(({ scenarios }, ctx) => {
  const seen = new Set<string>();
  scenarios.forEach(({ id }, index) => {
    if (seen.has(id)) ctx.addIssue({
      code: 'custom', path: ['scenarios', index, 'id'], message: 'Duplicate scenario ID',
    });
    seen.add(id);
  });
});

const observation = z.discriminatedUnion('status', [
  z.strictObject({ ...identity, point, status: z.literal('observed'), attached: z.literal(true), ...evidence }),
  z.strictObject({ ...identity, point, status: z.literal('unverified'), attached: z.boolean(), error: z.string().min(1) }),
]);

export type Plan = z.infer<typeof schema>;

export function parsePlan(value: unknown): Plan {
  return schema.parse(snapshot(value));
}

export function parseObservation(value: unknown) {
  return observation.parse(snapshot(value));
}
