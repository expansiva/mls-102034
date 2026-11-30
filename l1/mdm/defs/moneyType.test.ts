/// <mls fileReference="_102034_/l1/mdm/defs/moneyType.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import type { InferGroup, MdmOntology } from '/_102034_/l1/mdm/defs/ontologyTypes.js';

// rt347: `money` is an exact decimal TEXT in the record the ontology derives. The compiler holds it: this file must compile.
const fields = { total: { type: 'money', required: true }, discount: { type: 'money' }, quantity: { type: 'integer', required: true } } as const;
type Line = InferGroup<typeof fields, MdmOntology>;

const line: Line = { total: '12.30', quantity: 2 };
// @ts-expect-error — a float is not an amount
const asFloat: Line = { total: 12.3, quantity: 2 };
// @ts-expect-error — an optional money is still text
const optionalFloat: Line = { total: '1.00', discount: 0.5, quantity: 1 };

test('rt347: the record derived from an ontology with money holds the amount as text', () => {
  assert.equal(typeof line.total, 'string');
  assert.equal(typeof asFloat.total, 'number', 'runtime does not check: the compiler does');
  assert.equal(typeof optionalFloat.discount, 'number');
});
