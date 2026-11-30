/// <mls fileReference="_102034_/l1/server/layer_1_external/data/postgres/moneyNumeric.pg.test.ts" enhancement="_blank" />
/**
 * rt347 — a NUMERIC column returns a STRING through the pg of the platform, so `money` as decimal text needs no parser.
 * Off by default. Real Postgres (the test database of the lima, through the tunnel):
 *
 *   RUN_INTEGRATION_TESTS=true WORKFLOW_TEST_PG_URL=<url> TSX_TSCONFIG_PATH=test/tsconfig.runtime.json \
 *     tsx --import ./test/register-hooks.mjs --import ./test/setup-l1.ts --test <this file>
 *
 * The test works in its own schema (`money_rt347_<random>`) and drops it at the end. It never touches `public`.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
// Importing pg.ts is what installs the platform's type parsers (date, timestamp). There is none for the oid 1700.
import '/_102034_/l1/server/layer_1_external/data/postgres/pg.js';
import { moneyAdd, moneySum } from '/_102034_/l2/shared/money.js';

const URL = process.env.WORKFLOW_TEST_PG_URL ?? '';
const ENABLED = process.env.RUN_INTEGRATION_TESTS === 'true' && URL !== '';
const SCHEMA = `money_rt347_${randomBytes(4).toString('hex')}`;

describe('rt347: money as NUMERIC in a real Postgres', { skip: !ENABLED }, () => {
  let pool: pg.Pool;

  before(async () => {
    const host = new globalThis.URL(URL).hostname;
    assert.ok(['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host), 'only a local database');
    pool = new pg.Pool({ connectionString: URL, max: 1 });
    await pool.query(`CREATE SCHEMA "${SCHEMA}"`);
    await pool.query(`SET search_path TO "${SCHEMA}"`);
    await pool.query('CREATE TABLE line (id text PRIMARY KEY, total NUMERIC(20,2) NOT NULL, price NUMERIC NOT NULL)');
  });

  after(async () => {
    if (!pool) return;
    await pool.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await pool.end();
  });

  it('writes "12.30" and reads "12.30", a string', async () => {
    await pool.query('INSERT INTO line (id, total, price) VALUES ($1, $2, $3)', ['a', '12.30', '19.99']);
    const read = await pool.query<{ total: unknown; price: unknown }>('SELECT total, price FROM line WHERE id = $1', ['a']);
    assert.equal(typeof read.rows[0]?.total, 'string');
    assert.equal(read.rows[0]?.total, '12.30');
    assert.equal(typeof read.rows[0]?.price, 'string');
    assert.equal(read.rows[0]?.price, '19.99');
  });

  it('a value with more decimals than the scale is rounded by Postgres half away from zero, like moneyRound', async () => {
    await pool.query('INSERT INTO line (id, total, price) VALUES ($1, $2, $3), ($4, $5, $6)', ['b', '1.005', '0', 'c', '-1.005', '0']);
    const read = await pool.query<{ id: string; total: string }>('SELECT id, total FROM line WHERE id IN ($1, $2) ORDER BY id', ['b', 'c']);
    assert.deepEqual(read.rows.map((row) => row.total), ['1.01', '-1.01']);
  });

  it('what comes back goes straight into the money functions, and SUM stays exact', async () => {
    const read = await pool.query<{ total: string }>('SELECT total FROM line WHERE id IN ($1, $2) ORDER BY id', ['a', 'b']);
    const values = read.rows.map((row) => row.total);
    assert.equal(moneyAdd(values[0] as string, values[1] as string, 2), '13.31');
    const sum = await pool.query<{ sum: string }>('SELECT SUM(total) AS sum FROM line WHERE id IN ($1, $2)', ['a', 'b']);
    assert.equal(sum.rows[0]?.sum, moneySum(values, 2));
  });
});
