/// <mls fileReference="_102034_/l2/shared/money.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MoneyError,
  moneyAdd,
  moneyCompare,
  moneyMul,
  moneyRound,
  moneyScale,
  moneySub,
  moneySum,
} from '/_102034_/l2/shared/money.js';

test('rt347: 0.1 + 0.2 is exact', () => {
  assert.equal(moneyAdd('0.1', '0.2', 2), '0.30');
  assert.equal(0.1 + 0.2 === 0.3, false, 'the float does not');
});

test('rt347: rounding is half away from zero', () => {
  assert.equal(moneyRound('1.005', 2), '1.01');
  assert.equal(moneyRound('-1.005', 2), '-1.01');
  assert.equal(moneyRound('1.004', 2), '1.00');
  assert.equal(moneyRound('2.5', 0), '3');
  assert.equal(moneyRound('-2.5', 0), '-3');
  assert.equal(moneyRound('0.004', 2), '0.00', 'no negative zero');
  assert.equal(moneyRound('-0.004', 2), '0.00', 'no negative zero');
  assert.equal(moneyRound('12', 2), '12.00');
});

test('rt347: multiply by a quantity, rounded once', () => {
  assert.equal(moneyMul('19.99', '3', 2), '59.97');
  assert.equal(moneyMul('10.00', '0.333', 2), '3.33');
  assert.equal(moneyMul('0.10', '0.5', 2), '0.05');
  assert.equal(moneyMul('-19.99', '2', 2), '-39.98');
});

test('rt347: subtract and compare', () => {
  assert.equal(moneySub('1.00', '1.10', 2), '-0.10');
  assert.equal(moneyCompare('1.10', '1.1'), 0);
  assert.equal(moneyCompare('1.09', '1.1'), -1);
  assert.equal(moneyCompare('-1', '-2'), 1);
});

test('rt347: the sum of 1.000 values of 0.01 is 10.00', () => {
  assert.equal(moneySum(Array.from({ length: 1000 }, () => '0.01'), 2), '10.00');
  assert.equal(moneySum([], 2), '0.00');
});

test('rt347: values above Number.MAX_SAFE_INTEGER in cents are exact', () => {
  const big = '90071992547409.93'; // 9007199254740993 cents: one more than MAX_SAFE_INTEGER
  assert.equal(moneyAdd(big, '0.01', 2), '90071992547409.94');
  assert.equal(moneySum([big, big], 2), '180143985094819.86');
  assert.equal(moneyMul(big, '2', 2), '180143985094819.86');
});

test('rt347: the scale of the currency', () => {
  assert.equal(moneyScale('BRL'), 2);
  assert.equal(moneyScale('JPY'), 0);
  assert.equal(moneyScale('KWD'), 3);
  assert.equal(moneyScale(undefined), 2);
  assert.equal(moneyScale(''), 2);
  assert.equal(moneyScale('not-a-currency'), 2);
  assert.equal(moneyAdd('1', '2', moneyScale('JPY')), '3');
  assert.equal(moneyAdd('1', '2', moneyScale('KWD')), '3.000');
});

test('rt347: an invalid value throws MONEY_INVALID with the value, never a default', () => {
  for (const bad of ['', 'abc', 'NaN', '1,5', '1.', '.5', '+1', '1e3', ' 1', '--1']) {
    assert.throws(() => moneyAdd(bad, '1', 2), (error: unknown) => error instanceof MoneyError && error.code === 'MONEY_INVALID' && error.message.includes(JSON.stringify(bad)), bad);
  }
  assert.throws(() => moneyAdd(1.5 as unknown as string, '1', 2), MoneyError, 'a number is not an amount');
  assert.throws(() => moneyRound('1', -1), MoneyError);
  assert.throws(() => moneyRound('1', 1.5), MoneyError);
  assert.throws(() => moneyRound('1', 19), MoneyError);
});
