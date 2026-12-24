// A refactor around one changed boundary. Each stage is checked by real Vitest.
// No expected review messages, locations, topics or test results are embedded here.
const fields = {
  customer: ['name', 'email', 'phone', 'address'],
  catalog: ['brand', 'category', 'sku', 'title'],
  billing: ['currency', 'invoice', 'reference', 'country'],
  warehouse: ['aisle', 'bin', 'section', 'zone'],
  returns: ['reason', 'order', 'tracking', 'carrier'],
};

function inputs(refactor: boolean) {
  return Object.fromEntries(Object.entries(fields).flatMap(([area, names]) =>
    names.map(field => [area + '/' + field + '.ts',
      `export function clean${field[0].toUpperCase() + field.slice(1)}(value: string) {
  ${refactor ? 'const trimmed = value.trim();\n  return trimmed;' : 'return value.trim();'}
}
`])));
}

const rules = (inclusive: boolean) =>
  `export function freeShipping(price: number) {
  return price ${inclusive ? '>=' : '>'} 2000;
}
`;
const test = (amount: number) =>
  `import { expect, test } from 'vitest';
import { total } from './total';

test('Доставка при заказе на 2 000 ₽', () => {
  expect(total(2000)).toBe(${amount});
});
test('Заказ ниже порога', () => expect(total(1999)).toBe(2249));
test('Заказ выше порога', () => expect(total(2001)).toBe(2001));
`;
const imports = Object.entries(fields).map(([name, [field]]) =>
  `import { clean${field[0].toUpperCase() + field.slice(1)} } from './${name}/${field}';`);
const checks = Object.values(fields).map(([field]) =>
  `test('Очистка поля ${field}', () => expect(clean${field[0].toUpperCase() + field.slice(1)}('  test ')).toBe('test'));`);

export const orders = {
  initial: {
    ...inputs(false),
    'inputs.test.ts': ["import { expect, test } from 'vitest';", ...imports, ...checks].join('\n'),
    'shipping/rules.ts': rules(true),
    'shipping/total.ts': `import { freeShipping } from './rules';
export function total(price: number) {
  return freeShipping(price) ? price : price + 250;
}
`,
    'shipping/total.test.ts': test(2000),
  },
  updates: [
    { files: { ...inputs(true), 'shipping/rules.ts': rules(false) }, status: 'failed', replay: 'unchanged' },
    { files: { 'shipping/total.test.ts': test(2250) }, status: 'passed', replay: 'failed' },
    { files: { 'shipping/rules.ts': rules(true), 'shipping/total.test.ts': test(2000) }, status: 'passed', replay: 'unchanged' },
  ] as const,
};
