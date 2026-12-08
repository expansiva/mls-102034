/// <mls fileReference="_102034_/l1/server/layer_1_external/connections/connectionCacheEpochPostgres.test.ts" enhancement="_blank" />
// rt367 s2: the epoch of the cache on REAL Postgres (an isolated schema, dropped at the end), with the table the bootstrap
// builds from `connectionCacheEpochDefinition`. Skipped without RUN_INTEGRATION_TESTS=true and WORKFLOW_TEST_PG_URL.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, describe, it } from 'node:test';
import { Pool } from 'pg';
import {
  connectionCacheEpochDefinition,
  createConnectionCache,
  createPgEpochStore,
  type EpochStore,
} from '/_102034_/l1/server/layer_1_external/connections/connectionCache.js';
import type { ExternalRef } from '/_102034_/l1/server/layer_1_external/connections/external/sendExternal.js';
import { buildCreateIndexSql, buildCreateTableSql } from '/_102034_/l1/server/layer_1_external/persistence/schemaBootstrap.js';

const url = process.env.RUN_INTEGRATION_TESTS === 'true' ? process.env.WORKFLOW_TEST_PG_URL ?? '' : '';
const schema = `cacheepoch_${randomBytes(8).toString('hex')}`;
const ref: ExternalRef = { projectId: '102034', moduleId: 'conteudo', systemId: 'github' };
let pool: Pool | undefined;
let ready: Promise<Pool> | undefined;

function setup(): Promise<Pool> {
  ready ??= (async () => {
    const parsed = new URL(url);
    parsed.searchParams.set('options', `-c search_path=${schema}`);
    pool = new Pool({ connectionString: parsed.toString(), max: 8 });
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      const definition = { ...connectionCacheEpochDefinition, projectId: '102034', repositoryName: connectionCacheEpochDefinition.tableName, logicalTableName: connectionCacheEpochDefinition.tableName, dynamoResolvedTableName: null };
      await client.query(buildCreateTableSql(definition));
      for (const sql of buildCreateIndexSql(definition)) await client.query(sql);
    } finally {
      client.release();
    }
    return pool;
  })();
  return ready;
}

after(async () => {
  if (!pool) return;
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
});

describe('rt367 s2: the epoch on real Postgres', { skip: url === '' }, () => {
  async function epochs(): Promise<EpochStore> {
    const db = await setup();
    return createPgEpochStore({ query: async (sql, params) => db.query(sql, params as unknown[]) });
  }

  it('a system never touched has epoch 0; a bump is 1; 8 bumps at the same time make 9, none lost', async () => {
    const store = await epochs();
    assert.equal(await store.read(ref), 0);
    await store.bump(ref);
    assert.equal(await store.read(ref), 1);
    await Promise.all(Array.from({ length: 8 }, () => store.bump(ref)));
    assert.equal(await store.read(ref), 9);
    assert.equal((await (await setup()).query('SELECT count(*)::int AS n FROM connection_cache_epoch')).rows[0].n, 1, 'one row per system');
  });

  it('another system has its own epoch', async () => {
    const store = await epochs();
    assert.equal(await store.read({ ...ref, systemId: 'other' }), 0);
  });

  it('two caches on one Postgres: the bump of A invalidates the entry of B', async () => {
    const store = await epochs();
    const a = createConnectionCache({ epochs: store });
    const b = createConnectionCache({ epochs: await epochs() });
    const first = await b.lookup(ref, 'k');
    assert.equal(first.kind, 'miss');
    if (first.kind === 'miss') b.store('k', first.epoch, { ok: true, output: 1 });
    assert.equal((await b.lookup(ref, 'k')).kind, 'hit');
    await a.invalidate(ref);
    assert.equal((await b.lookup(ref, 'k')).kind, 'miss');
  });

  it('an epoch that Postgres cannot answer is a skip, never a hit', async () => {
    const db = await setup();
    const broken = createPgEpochStore({ query: async () => { throw new Error('connection terminated'); } });
    const cache = createConnectionCache({ epochs: broken });
    const lookup = await cache.lookup(ref, 'k');
    assert.deepEqual(lookup, { kind: 'skip', reason: 'epoch' });
    assert.ok(db);
  });
});
