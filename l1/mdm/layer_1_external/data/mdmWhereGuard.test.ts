/// <mls fileReference="_102034_/l1/mdm/layer_1_external/data/mdmWhereGuard.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { readAppEnv, type AppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import type { IDataRuntime, ITableRuntime } from '/_102034_/l1/server/layer_1_external/data/runtime.js';
import type { GuardedOperation } from '/_102034_/l1/server/layer_1_external/data/whereGuard.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import { createPostgresDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/postgres/MdmDataRuntimePostgres.js';
import { getMdmTableNames } from '/_102034_/l1/mdm/tableNames.js';
import type {
  MdmAttachmentRecord,
  MdmEntityIndexRecord,
  MdmProspectIndexRecord,
  MdmTagRecord,
} from '/_102034_/l1/mdm/module.js';

const OPEN_ID = 'mesa-1';
const EMPTY_ID = 'mesa-2';

interface Capture {
  clear(): void;
  sql(): string[];
  memory: boolean;
  unchanged(): Promise<void>;
}

function attachment(id: string, category: string | null, fileName = 'file'): MdmAttachmentRecord {
  return {
    id,
    entityType: 'MdmEntity',
    entityId: 'entity-1',
    fileName,
    mimeType: 'text/plain',
    sizeBytes: 1,
    storageKey: id,
    storageProvider: 'local',
    category,
    uploadedBy: 'user',
    uploadedAt: '2026-12-24T00:00:00.000Z',
  };
}

function prospect(mdmId: string, subtype: MdmProspectIndexRecord['subtype']): MdmProspectIndexRecord {
  return {
    mdmId,
    subtype,
    name: mdmId,
    status: 'New',
    countryCode: 'BR',
    tags: ['prospect'],
    promotionSource: 'test',
    dynamoPk: mdmId,
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  };
}

function entity(mdmId: string, subtype: MdmEntityIndexRecord['subtype']): MdmEntityIndexRecord {
  return {
    mdmId,
    subtype,
    name: mdmId,
    status: 'Active',
    countryCode: 'BR',
    tags: ['entity'],
    searchVector: mdmId,
    dynamoPk: mdmId,
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  };
}

function tag(id: string, namespace: string): MdmTagRecord {
  return {
    id,
    entityType: 'MdmEntity',
    entityId: 'entity-1',
    tag: 'vip',
    namespace,
    module: 'mdm',
    createdBy: 'user',
    createdByType: 'user',
    createdAt: '2026-12-24T00:00:00.000Z',
  };
}

async function expectMissing(
  table: string,
  capture: Capture,
  operation: GuardedOperation,
  fields: string[],
  run: () => Promise<unknown>,
): Promise<void> {
  capture.clear();
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'WHERE_VALUE_MISSING');
    assert.equal(error.statusCode, 400);
    assert.deepEqual(error.details, { table, operation, fields });
    assert.equal(error.message.includes(OPEN_ID), false);
    assert.equal(error.message.includes(table), true);
    assert.equal(error.message.includes(operation), true);
    for (const field of fields) {
      assert.equal(error.message.includes(field), true);
    }
    return true;
  });
  await capture.unchanged();
}

async function seedListings(runtime: IDataRuntime): Promise<void> {
  await runtime.mdmAttachment.insert({ record: attachment(OPEN_ID, 'photo') });
  await runtime.mdmAttachment.insert({ record: attachment(EMPTY_ID, null) });
  await runtime.mdmProspectIndex.insert({ record: prospect('prospect-person', 'Person') });
  await runtime.mdmProspectIndex.insert({ record: prospect('prospect-company', 'Company') });
  await runtime.mdmEntityIndex.insert({ record: entity('entity-person', 'Person') });
  await runtime.mdmEntityIndex.insert({ record: entity('entity-company', 'Company') });
  await runtime.mdmTag.insert({ record: tag('tag-login', 'login') });
  await runtime.mdmTag.insert({ record: tag('tag-agent', 'agent') });
}

/** The four listings that pass an optional filter as `undefined` stay as they are today. */
async function assertOptionalFilters(runtime: IDataRuntime, capture: Capture): Promise<void> {
  capture.clear();
  const attachments = await runtime.mdmAttachment.findMany({
    where: { entityType: 'MdmEntity', entityId: 'entity-1', category: undefined },
    orderBy: { field: 'uploadedAt', direction: 'asc' },
  });
  const prospects = await runtime.mdmProspectIndex.findMany({
    where: { subtype: undefined, status: undefined },
  });
  const entities = await runtime.mdmEntityIndex.findMany({
    where: { subtype: 'Company', status: undefined },
  });
  const tags = await runtime.mdmTag.findMany({
    where: { entityType: 'MdmEntity', tag: 'vip', module: 'mdm', namespace: undefined },
    orderBy: { field: 'createdAt', direction: 'asc' },
  });

  if (capture.memory) {
    assert.deepEqual(attachments.map((row) => row.id), [OPEN_ID, EMPTY_ID]);
    assert.deepEqual(prospects.map((row) => row.mdmId), ['prospect-person', 'prospect-company']);
    assert.equal(entities.some((row) => row.mdmId === 'entity-company'), true);
    assert.equal(entities.some((row) => row.mdmId === 'entity-person'), false);
    assert.deepEqual(tags.map((row) => row.id), ['tag-login', 'tag-agent']);
    return;
  }

  const sql = capture.sql();
  const attachmentSql = sql.find((statement) => statement.includes('mdm_attachment'));
  const prospectSql = sql.find((statement) => statement.includes('mdm_documents_prospects_index'));
  const entitySql = sql.find((statement) => statement.includes('mdm_documents_entities_index'));
  const tagSql = sql.find((statement) => statement.includes('"mdm_tag'));
  assert.equal(attachmentSql?.includes('"category"'), false);
  assert.equal(attachmentSql?.includes('"entityType"'), true);
  assert.equal(attachmentSql?.includes('"entityId"'), true);
  assert.equal(prospectSql !== undefined && /\bWHERE\b/.test(prospectSql), false);
  assert.equal(entitySql?.includes('"subtype"'), true);
  assert.equal(entitySql?.includes('"status"'), false);
  assert.equal(tagSql?.includes('"namespace"'), false);
  assert.equal(tagSql?.includes('"module"'), true);
}

async function runGuardScript(
  table: ITableRuntime<MdmAttachmentRecord>,
  tableName: string,
  capture: Capture,
): Promise<void> {
  await expectMissing(tableName, capture, 'findOne', ['id'], () => table.findOne({ where: { id: undefined } }));
  await expectMissing(tableName, capture, 'update', ['id'], () => table.update({
    where: { id: undefined },
    patch: { fileName: 'changed' },
  }));
  await expectMissing(tableName, capture, 'delete', ['id'], () => table.delete({ where: { id: undefined } }));

  await expectMissing(tableName, capture, 'update', ['category'], () => table.update({
    where: { id: OPEN_ID, category: undefined },
    patch: { fileName: 'changed' },
  }));
  await expectMissing(tableName, capture, 'update', ['category'], () => table.update({
    where: { id: OPEN_ID, category: undefined },
    patch: {},
  }));

  capture.clear();
  const byNull = await table.findOne({ where: { category: null } });
  if (capture.memory) {
    assert.equal(byNull?.id, EMPTY_ID);
  } else {
    assert.equal(capture.sql().some((statement) => statement.includes('"category" IS NULL')), true);
  }

  capture.clear();
  const byEmpty = await table.findOne({ where: {} });
  if (capture.memory) {
    assert.equal(byEmpty?.id, OPEN_ID);
  } else {
    assert.equal(capture.sql().some((statement) => /\bWHERE\b/.test(statement)), false);
  }

  capture.clear();
  const widened = await table.findMany({ where: { id: undefined } });
  if (capture.memory) {
    assert.deepEqual(widened.map((row) => row.id), [OPEN_ID, EMPTY_ID]);
  } else {
    assert.equal(capture.sql().some((statement) => statement.includes('"id"')), false);
  }

  const byValue = await table.findManyByValues({ field: 'id', values: [OPEN_ID] });
  if (capture.memory) {
    assert.deepEqual(byValue.map((row) => row.id), [OPEN_ID]);
  }

  await table.update({ where: { id: OPEN_ID }, patch: { fileName: undefined } });
  if (capture.memory) {
    const patched = await table.findOne({ where: { id: OPEN_ID } });
    assert.equal(patched?.fileName, undefined);
    assert.equal(patched?.category, 'photo');
  } else {
    assert.equal(capture.sql().some((statement) => statement.startsWith('UPDATE')), false);
  }
}

function memoryCapture(table: ITableRuntime<MdmAttachmentRecord>): Capture {
  return {
    memory: true,
    clear() {},
    sql: () => [],
    async unchanged() {
      const row = await table.findOne({ where: { id: OPEN_ID } });
      assert.equal(row?.fileName, 'file');
      assert.equal(row?.category, 'photo');
      const rows = await table.findMany();
      assert.deepEqual(rows.map((entry) => entry.id), [OPEN_ID, EMPTY_ID]);
    },
  };
}

function postgresCapture(sql: string[]): Capture {
  return {
    memory: false,
    clear() {
      sql.length = 0;
    },
    sql: () => [...sql],
    async unchanged() {
      assert.deepEqual(sql, []);
    },
  };
}

test('a missing filter value is refused on the memory master data and the optional listings stay', async () => {
  const runtime = createMemoryDataRuntime();
  const tableName = getMdmTableNames(readAppEnv().appEnv).attachment;
  await seedListings(runtime);
  const capture = memoryCapture(runtime.mdmAttachment);
  await assertOptionalFilters(runtime, capture);
  await runGuardScript(runtime.mdmAttachment, tableName, capture);
});

test('a missing filter value is refused before any SQL on the master data postgres runtime', async () => {
  const sql: string[] = [];
  const pool = {
    async query(text: string) {
      sql.push(String(text));
      return { rows: [] as Array<Record<string, unknown>> };
    },
    async connect() {
      return this;
    },
  };
  const env = { appEnv: 'development' } as AppEnv;
  const runtime = createPostgresDataRuntime(env, pool as unknown as Pool);
  const tableName = getMdmTableNames(env.appEnv).attachment;
  await seedListings(runtime);
  const capture = postgresCapture(sql);
  await assertOptionalFilters(runtime, capture);
  await runGuardScript(runtime.mdmAttachment, tableName, capture);
});
