/// <mls fileReference="_102034_/l2/shared/money.ts" enhancement="_blank" />
/**
 * Exact money arithmetic. The ONE place the platform adds, multiplies, compares and rounds an amount.
 *
 * An amount is a decimal TEXT (`"-12.30"`), the same value the `NUMERIC` column of Postgres returns (`pg` has no
 * parser for the oid 1700, so it arrives as a string) and the same type the ontology gives `money`. It is never a
 * `number`: `0.1 + 0.2` is `0.30000000000000004` and `1.005.toFixed(2)` is `"1.00"`.
 *
 * Pure code (no `node:`, no I/O): it runs on the server and in the browser. Inside, a value is a `BigInt` of units of
 * 10^-decimals; there is no `Number` and no floating point on the way. Every result is written with exactly `scale`
 * decimals.
 *
 * Where the number of decimals comes from: the currency of the app, `ctx.organization.currency` (filled by the BFF
 * from `env.organizationCurrency`). Generated code does `const scale = moneyScale(ctx.organization.currency)`, then
 * passes `scale` to every function below. There is no field for it in the L4.
 *
 * import { moneyScale, moneyAdd, moneyMul, moneyRound } from '/_102034_/l2/shared/money.js';
 */

/** The rounding rule, for every function: half away from zero (the commercial rule). `1.005` → `1.01`, `-1.005` → `-1.01`. */
export const MONEY_ROUNDING = 'half-away-from-zero';

/** The scale when the app has no currency, or a currency that `Intl` does not know. */
export const MONEY_DEFAULT_SCALE = 2;

/** The error of every function here: a value that is not a decimal text, or a scale that is not a small integer. */
export class MoneyError extends Error {
  readonly code = 'MONEY_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

const DECIMAL = /^-?\d+(\.\d+)?$/u;
const MAX_SCALE = 18;

/** A decimal as `units / 10^decimals`. */
interface Decimal {
  units: bigint;
  decimals: number;
}

function invalid(what: string, value: unknown): never {
  throw new MoneyError(`MONEY_INVALID: ${what} ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`);
}

function checkScale(scale: number): number {
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE) invalid('scale is not an integer from 0 to 18:', scale);
  return scale;
}

function parse(text: string): Decimal {
  if (typeof text !== 'string' || !DECIMAL.test(text)) invalid('not a decimal text:', text);
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const units = BigInt(`${whole}${fraction}`);
  return { units: negative ? -units : units, decimals: fraction.length };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const decimals = Math.max(a.decimals, b.decimals);
  return [a.units * pow10(decimals - a.decimals), b.units * pow10(decimals - b.decimals), decimals];
}

/** Units of 10^-scale, rounded half away from zero. */
function toScale(value: Decimal, scale: number): bigint {
  if (value.decimals <= scale) return value.units * pow10(scale - value.decimals);
  const divisor = pow10(value.decimals - scale);
  const quotient = value.units / divisor; // truncates toward zero
  const remainder = value.units % divisor;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < divisor) return quotient;
  return value.units < 0n ? quotient - 1n : quotient + 1n;
}

function format(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${negative ? '-' : ''}${whole}${scale > 0 ? `.${fraction}` : ''}`;
}

const result = (value: Decimal, scale: number): string => format(toScale(value, checkScale(scale)), scale);

/** Decimal places of a currency (`BRL` 2, `JPY` 0, `KWD` 3). No currency, or one `Intl` rejects, gives 2. */
export function moneyScale(currency?: string): number {
  if (typeof currency !== 'string' || currency.trim() === '') return MONEY_DEFAULT_SCALE;
  try {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency: currency.trim() }).resolvedOptions().maximumFractionDigits;
    return typeof digits === 'number' ? digits : MONEY_DEFAULT_SCALE;
  } catch {
    return MONEY_DEFAULT_SCALE;
  }
}

/** `a + b`, written with `scale` decimals. */
export function moneyAdd(a: string, b: string, scale: number): string {
  const [x, y, decimals] = align(parse(a), parse(b));
  return result({ units: x + y, decimals }, scale);
}

/** `a - b`, written with `scale` decimals. */
export function moneySub(a: string, b: string, scale: number): string {
  const [x, y, decimals] = align(parse(a), parse(b));
  return result({ units: x - y, decimals }, scale);
}

/** The sum of the values, exact, rounded once at the end. An empty list is `"0.00"` (with `scale` decimals). */
export function moneySum(values: readonly string[], scale: number): string {
  let total: Decimal = { units: 0n, decimals: 0 };
  for (const value of values) {
    const [x, y, decimals] = align(total, parse(value));
    total = { units: x + y, decimals };
  }
  return result(total, scale);
}

/** `a × quantity` (a decimal text or an integer: kilo, hour), exact, rounded once to `scale`. */
export function moneyMul(a: string, quantity: string, scale: number): string {
  const x = parse(a);
  const q = parse(quantity);
  return result({ units: x.units * q.units, decimals: x.decimals + q.decimals }, scale);
}

/** `-1`, `0` or `1`, exact (no rounding). */
export function moneyCompare(a: string, b: string): -1 | 0 | 1 {
  const [x, y] = align(parse(a), parse(b));
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The value written with `scale` decimals, rounded half away from zero. */
export function moneyRound(a: string, scale: number): string {
  return result(parse(a), scale);
}
