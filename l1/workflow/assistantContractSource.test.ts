/// <mls fileReference="_102034_/l1/workflow/assistantContractSource.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseContractSource } from '/_102034_/l1/workflow/assistantContractSource.js';

const SOURCE = `
/** A row. */
export interface Row { id: string; readonly tags?: string[]; nested: { deep: 'a' | 'b'; flag: boolean } }
export type Mode = 'fast' | 'slow';
export interface PageContracts {
  /** Purpose: something. */
  'mod.page.cmdGo': {
    kind: 'cmd';
    writes: 'Row.go';
    input: { id: string; mode?: Mode; rows: Row[]; pair: [string, number] };
    output: { ok: boolean };
    rules: ['a', 'b'];
  };
  'mod.page.qryList': { kind: 'qry'; input: { page: number }; output: { items: Row[] } };
}
`;

test('the source gives its named types: interfaces, aliases, optional fields, literals, arrays and tuples', () => {
  const { types } = parseContractSource(SOURCE);
  assert.deepEqual(Object.keys(types), ['Row', 'Mode', 'PageContracts']);
  assert.deepEqual(types.Mode, { kind: 'literal', values: ['fast', 'slow'] });
  const row = types.Row;
  assert.ok(row.kind === 'object');
  assert.deepEqual(row.fields.map((field) => [field.name, field.optional, field.type.kind]), [['id', false, 'primitive'], ['tags', true, 'array'], ['nested', false, 'object']]);
});

test('a type the parser cannot read is left out and does not throw', () => {
  const { types } = parseContractSource('export interface Broken { a: ; }\nexport interface Fine { q: string }');
  assert.deepEqual(Object.keys(types), ['Fine']);
});
