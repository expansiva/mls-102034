/// <mls fileReference="_102034_/l2/shared/quantity.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { QuantityError, quantitySum } from '/_102034_/l2/shared/quantity.js';

const isZero = (value: number): void => {
  assert.equal(Object.is(value, 0), true);
};

test('rt409: 0.1 + 0.2 is 0.3 and the float comparison holds', () => {
  assert.equal(quantitySum([0.1, 0.2]), 0.3);
  assert.equal(quantitySum([1, -0.9, 0.7]), 0.8);
  assert.equal(quantitySum([1, -0.9, 0.7]) >= 0.8, true);
  isZero(quantitySum([0.1, 0.2, -0.3]));
});

test('rt409: empty, signed zero and rounding to zero are 0', () => {
  isZero(quantitySum([]));
  isZero(quantitySum([], 4));
  isZero(quantitySum([-0]));
  isZero(quantitySum([-0.00001], 4));
  isZero(quantitySum([0.1, 0.2], 0));
});

test('rt409: exponents and integers the float sum drops', () => {
  assert.equal(quantitySum([1e-7, 2e-7]), 3e-7);
  isZero(quantitySum([1e-7, -1e-7]));
  assert.equal(quantitySum([1e-7, 1], 4), 1);
  assert.equal(quantitySum([1e21, 1, -1e21]), 1);
  assert.equal(1e21 + 1 + -1e21, 0);
  assert.equal(quantitySum([9007199254740991, 1, -1]), 9007199254740991);
  assert.equal(quantitySum(Array.from({ length: 1000 }, () => 0.1)), 100);
});

test('rt409: rounds once, half away from zero, and keeps a stored residue', () => {
  assert.equal(quantitySum([1.00005], 4), 1.0001);
  assert.equal(quantitySum([-1.00005], 4), -1.0001);
  assert.equal(quantitySum([1.005], 2), 1.01);
  assert.equal(quantitySum([5.551115123125783e-17, 1, -1]), 5.551115123125783e-17);
});

test('rt409: rejects a value that is not a finite number', () => {
  for (const value of [NaN, Infinity, -Infinity, '1', null, undefined]) {
    assert.throws(() => quantitySum([value as number]), (error: unknown) => {
      assert.ok(error instanceof QuantityError);
      assert.equal(error.code, 'QUANTITY_INVALID');
      return true;
    });
  }
});

test('rt409: rejects decimals outside 0 to 18 and a sum a number cannot hold', () => {
  for (const decimals of [-1, 1.5, 19, NaN]) {
    assert.throws(() => quantitySum([1], decimals), QuantityError);
  }
  assert.throws(() => quantitySum([Number.MAX_VALUE, Number.MAX_VALUE]), QuantityError);
});

test('rt409: the list stays and the order does not change the result', () => {
  const values = [0.2, 1e-7, -0.1];
  const before = [...values];
  const forward = quantitySum(values);
  assert.deepEqual(values, before);
  assert.equal(forward, quantitySum([-0.1, 0.2, 1e-7]));
  assert.equal(forward, quantitySum([1e-7, -0.1, 0.2]));
});
