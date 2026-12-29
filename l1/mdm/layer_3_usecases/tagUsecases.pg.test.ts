/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/tagUsecases.pg.test.ts" enhancement="_blank" />
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import type { AppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { tableDefinitions } from '/_102034_/l1/mdm/persistence.js';
import { buildCreateIndexSql, buildCreateTableSql, migrateModuleInPlace } from '/_102034_/l1/server/layer_1_external/persistence/schemaBootstrap.js';
import type { ResolvedTableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';

/** Real Postgres, in a schema of its own inside the local test database (a tunnel to it), dropped at the end. */
const integration = process.env.RUN_INTEGRATION_TESTS === 'true' && (process.env.WORKFLOW_TEST_PG_URL ?? '') !== '';

function localTestUrl(): string {
  const raw = process.env.WORKFLOW_TEST_PG_URL ?? '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('WORKFLOW_TEST_PG_URL must be a local collab_app_test URL');
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ''));
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname) || database !== 'collab_app_test') {
    throw new Error('WORKFLOW_TEST_PG_URL must be a local collab_app_test URL');
  }
  return raw;
}

let pool: Pool | undefined;
let schema = '';

after(async () => {
  if (!pool) return;
  const closing = pool;
  pool = undefined;
  try {
    await closing.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await closing.end();
  }
});

test('real Postgres: the old tag unique index is replaced and the same value lives in two namespaces', { skip: !integration, timeout: 60_000 }, async () => {
  schema = `tag_ns_${randomBytes(8).toString('hex')}`;
  const url = new URL(localTestUrl());
  url.searchParams.set('options', `-c search_path=${schema}`);
  const db = new Pool({ connectionString: url.toString(), max: 4 });
  pool = db;
  const source = tableDefinitions.find((definition) => definition.tableName === 'mdm_tag');
  if (!source) throw new Error('mdm_tag definition is missing');
  const resolved: ResolvedTableDefinition = {
    ...source,
    projectId: 'rt413',
    repositoryName: 'mdmTag',
    logicalTableName: 'mdm_tag',
    dynamoResolvedTableName: null,
  };
  const client = await db.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(buildCreateTableSql(resolved));
    for (const sql of buildCreateIndexSql(resolved)) await client.query(sql);
    await client.query('DROP INDEX "idx_mdm_tag_unique"');
    await client.query('CREATE UNIQUE INDEX "idx_mdm_tag_unique" ON "mdm_tag" ("entityType", "entityId", "tag", "module")');
    await client.query(
      `INSERT INTO "mdm_tag" ("id", "entityType", "entityId", "tag", "namespace", "module", "createdBy", "createdByType", "createdAt")
       VALUES ('row-a', 'MdmEntity', 'p1', 'kept', 'Product.sku', 'organization', 'fixture', 'system', NOW())`,
    );
  } finally {
    client.release();
  }

  const before = await db.query('SELECT id, tag, namespace FROM "mdm_tag" ORDER BY id');
  const outcome = await migrateModuleInPlace(db, {
    moduleId: 'mdm',
    definitions: [resolved],
    timescaleAvailable: false,
    dropViews: async () => {},
  });
  assert.deepEqual(outcome.steps, [
    'mdm_tag: drop index idx_mdm_tag_unique',
    'mdm_tag: create unique index idx_mdm_tag_unique',
  ]);
  const afterRows = await db.query('SELECT id, tag, namespace FROM "mdm_tag" ORDER BY id');
  assert.deepEqual(afterRows.rows, before.rows);

  await db.query(
    `INSERT INTO "mdm_tag" ("id", "entityType", "entityId", "tag", "namespace", "module", "createdBy", "createdByType", "createdAt")
     VALUES ('row-b', 'MdmEntity', 'p1', 'kept', 'Contact.EMAIL', 'organization', 'fixture', 'system', NOW())`,
  );
  await assert.rejects(
    () => db.query(
      `INSERT INTO "mdm_tag" ("id", "entityType", "entityId", "tag", "namespace", "module", "createdBy", "createdByType", "createdAt")
       VALUES ('row-c', 'MdmEntity', 'p1', 'kept', 'Contact.EMAIL', 'organization', 'fixture', 'system', NOW())`,
    ),
    (error: unknown) => (error as { code?: string }).code === '23505',
  );
  await db.query(
    `INSERT INTO "mdm_tag" ("id", "entityType", "entityId", "tag", "namespace", "module", "createdBy", "createdByType", "createdAt")
     VALUES
       ('login-1', 'MdmEntity', 'p1', 'ana@mail.com', 'login', 'organization', 'fixture', 'system', NOW()),
       ('mail-1', 'MdmEntity', 'p1', 'ana@mail.com', 'Contact.EMAIL', 'organization', 'fixture', 'system', NOW())`,
  );
  const shared = await db.query(`SELECT namespace FROM "mdm_tag" WHERE tag = 'ana@mail.com' ORDER BY namespace`);
  assert.deepEqual(shared.rows.map((row) => row.namespace), ['Contact.EMAIL', 'login']);

  const longTag = `a ${'b'.repeat(252)}`;
  await db.query(
    `INSERT INTO "mdm_tag" ("id", "entityType", "entityId", "tag", "namespace", "module", "createdBy", "createdByType", "createdAt")
     VALUES ('long-1', 'MdmEntity', 'p1', $1, 'Product.sku', 'organization', 'fixture', 'system', NOW())`,
    [longTag],
  );
  const long = await db.query('SELECT tag FROM "mdm_tag" WHERE id = $1', ['long-1']);
  assert.equal(long.rows[0]?.tag, longTag);
});
