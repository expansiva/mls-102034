/// <mls fileReference="_102034_/l2/shared/quantity.ts" enhancement="_blank" />
/**
 * Exact sum of quantities (stock, weight, hours). A `number` sum leaves a binary residue; this is the one place that
 * adds them. Pure code (no `node:`, no I/O): it runs on the server and in the browser.
 *
 * import { quantitySum } from '/_102034_/l2/shared/quantity.js';
 */

/** A value that is not a finite quantity, or a decimal count that is not an integer from 0 to 18. */
export class QuantityError extends Error {
  readonly code = 'QUANTITY_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'QuantityError';
  }
}

const MAX_DECIMALS = 18;
const NUMBER_TEXT = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/iu;

interface Units {
  units: bigint;
  decimals: number;
}

function invalid(what: string, value: unknown): never {
  const shown = typeof value === 'string' ? JSON.stringify(value) : String(value);
  throw new QuantityError(`QUANTITY_INVALID: ${what} ${shown}`);
}

function parseQuantity(value: number): Units {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid('not a finite number:', value);
  const match = NUMBER_TEXT.exec(String(value));
  if (!match) invalid('not a finite number:', value);
  const fraction = match[3] ?? '';
  const exp = match[4] === undefined ? 0 : Number(match[4]);
  let digits = `${match[2]}${fraction}`;
  let decimals = fraction.length - exp;
  if (decimals < 0) {
    digits += '0'.repeat(-decimals);
    decimals = 0;
  }
  digits = digits.replace(/^0+/, '') || '0';
  const units = BigInt(digits);
  return { units: match[1] === '-' ? -units : units, decimals };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** Units of 10^-scale, rounded half away from zero. */
function toScale(value: Units, scale: number): bigint {
  if (value.decimals <= scale) return value.units * pow10(scale - value.decimals);
  const divisor = pow10(value.decimals - scale);
  const quotient = value.units / divisor;
  const remainder = value.units % divisor;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < divisor) return quotient;
  return value.units < 0n ? quotient - 1n : quotient + 1n;
}

function checkDecimals(decimals: number): number {
  if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    invalid('decimals is not an integer from 0 to 18:', decimals);
  }
  return decimals;
}

function toNumber(units: bigint, decimals: number): number {
  if (units === 0n) return 0;
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals > 0 ? `.${digits.slice(digits.length - decimals)}` : '';
  const n = Number(`${negative ? '-' : ''}${whole}${fraction}`);
  if (!Number.isFinite(n)) invalid('sum is larger than a number holds:', n);
  return Object.is(n, -0) ? 0 : n;
}

/**
 * The exact sum of quantities (stock, weight, hours), with no binary residue: `quantitySum([0.1, 0.2])` is `0.3`, and
 * `quantitySum([0.1, 0.2, -0.3])` is `0`. Use it for every sum of `number` quantities instead of `+`, `+=` or `reduce`.
 * To subtract, pass the value as negative: `quantitySum([balance, -quantity])`. Pass all the values in one call.
 * Not for money: an amount is decimal text and uses `moneySum`.
 *
 * @param values The quantities, positive or negative. An empty list gives `0`.
 * @param decimals Decimal places of the result, an integer from 0 to 18, rounded once at the end, half away from zero.
 *   Without it, the sum keeps the decimals the values have.
 * @returns A finite `number`, never `-0`.
 * @throws {QuantityError} `QUANTITY_INVALID` when a value is not a finite number, when `decimals` is not an integer from
 *   0 to 18, or when the sum is larger than a `number` holds.
 */
export function quantitySum(values: readonly number[], decimals?: number): number {
  const scale = decimals === undefined ? undefined : checkDecimals(decimals);
  let total: Units = { units: 0n, decimals: 0 };
  for (const value of values) {
    const item = parseQuantity(value);
    const places = Math.max(total.decimals, item.decimals);
    total = {
      units: total.units * pow10(places - total.decimals) + item.units * pow10(places - item.decimals),
      decimals: places,
    };
  }
  const units = scale === undefined ? total.units : toScale(total, scale);
  return toNumber(units, scale === undefined ? total.decimals : scale);
}
