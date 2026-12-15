/// <mls fileReference="_102034_/l1/server/layer_1_external/data/tableVersion.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { startDisposableCluster } from '/_102034_/l1/scripts/realDbProof.js';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import {
  createDefinedMemoryTableRepository,
  createDefinedPostgresTableRepository,
  type ITableRepository,
} from '/_102034_/l1/server/layer_1_external/data/moduleDataRuntime.js';
import type { ResolvedTableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';

const DEFAULT_PG_BIN = '/opt/homebrew/opt/postgresql@17/bin';

interface VersionedRow {
  id: string;
  label: string;
  version: number;
}

interface PlainRow {
  id: string;
  label: string;
}

function tableDefinition(tableName: string, withVersion: boolean): ResolvedTableDefinition {
  const columns = [
    { name: 'id', postgresType: 'text' },
    { name: 'label', postgresType: 'text' },
  ];
  if (withVersion) columns.push({ name: 'version', postgresType: 'integer' });
  return {
    moduleId: 'fixture',
    tableName,
    purpose: 'cadastro',
    description: withVersion ? 'rows with a version column' : 'rows without a version column',
    backupHot: false,
    storageProfile: 'postgres',
    writeMode: 'sync',
    columns,
    primaryKey: ['id'],
    version: 1,
    projectId: '0',
    repositoryName: tableName,
    logicalTableName: tableName,
    dynamoResolvedTableName: null,
  };
}

async function runVersionScript(
  versioned: ITableRepository<VersionedRow>,
  plain: ITableRepository<PlainRow>,
): Promise<void> {
  await versioned.insert({ record: { id: 'row-1', label: 'first', version: 1 } });
  await versioned.update({ where: { id: 'row-1', version: 1 }, patch: { label: 'second' } });
  await versioned.update({ where: { id: 'row-1', version: 2 }, patch: { label: 'third', version: 99 } });
  const moved = await versioned.findOne({ where: { id: 'row-1' } });
  assert.deepEqual(moved, { id: 'row-1', label: 'third', version: 3 });

  await assert.rejects(
    () => versioned.update({ where: { id: 'row-1', version: 1 }, patch: { label: 'stale' } }),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, 'CONFLICT');
      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.details, { version: 3 });
      return true;
    },
  );
  const kept = await versioned.findOne({ where: { id: 'row-1' } });
  assert.deepEqual(kept, { id: 'row-1', label: 'third', version: 3 });

  await assert.rejects(
    () => versioned.update({ where: { id: 'missing', version: 1 }, patch: { label: 'nope' } }),
    (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, 'NOT_FOUND');
      assert.equal(error.statusCode, 404);
      return true;
    },
  );

  await versioned.upsert({ record: { id: 'row-1', label: 'fourth', version: 1 } });
  await versioned.upsert({ record: { id: 'row-1', label: 'fifth', version: 1 } });
  const upserted = await versioned.findOne({ where: { id: 'row-1' } });
  assert.deepEqual(upserted, { id: 'row-1', label: 'fifth', version: 5 });

  await plain.insert({ record: { id: 'row-1', label: 'one' } });
  await plain.update({ where: { id: 'row-1' }, patch: { label: 'two' } });
  await plain.upsert({ record: { id: 'row-1', label: 'three' } });
  const plainRow = await plain.findOne({ where: { id: 'row-1' } });
  assert.deepEqual(plainRow, { id: 'row-1', label: 'three' });
}

test('a version column advances on write and a stale version is a conflict', async () => {
  await runVersionScript(
    createDefinedMemoryTableRepository<VersionedRow>(tableDefinition('versioned_rows', true), []),
    createDefinedMemoryTableRepository<PlainRow>(tableDefinition('plain_rows', false), []),
  );
});

test('the same version script on a disposable postgres cluster', async (t) => {
  const bin = process.env.PG_BIN && process.env.PG_BIN.trim() !== '' ? process.env.PG_BIN : DEFAULT_PG_BIN;
  if (!existsSync(join(bin, 'initdb')) || !existsSync(join(bin, 'pg_ctl'))) {
    console.warn('PostgreSQL binaries were not found; skipping the disposable-cluster proof.');
    t.skip('PostgreSQL binaries were not found');
    return;
  }
  const cluster = await startDisposableCluster(bin);
  const pool = new Pool({ connectionString: cluster.url });
  try {
    await pool.query(`CREATE TABLE "versioned_rows" (
      "id" text PRIMARY KEY,
      "label" text,
      "version" integer NOT NULL
    )`);
    await pool.query(`CREATE TABLE "plain_rows" (
      "id" text PRIMARY KEY,
      "label" text
    )`);
    await runVersionScript(
      createDefinedPostgresTableRepository<VersionedRow>(tableDefinition('versioned_rows', true), pool),
      createDefinedPostgresTableRepository<PlainRow>(tableDefinition('plain_rows', false), pool),
    );
  } finally {
    await pool.end();
    await cluster.stop();
  }
});
