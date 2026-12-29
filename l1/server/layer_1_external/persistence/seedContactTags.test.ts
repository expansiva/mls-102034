/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/seedContactTags.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ResolvedTableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import { syncSeededContactTags } from '/_102034_/l1/server/layer_1_external/persistence/schemaBootstrap.js';
import type { MdmDetailRecord } from '/_102034_/l1/mdm/module.js';

function documents(rows: { initial?: Record<string, unknown>[]; test?: Record<string, unknown>[] }): ResolvedTableDefinition {
  return {
    moduleId: 'mdm',
    projectId: '102034',
    repositoryName: 'mdmDocumentCache',
    tableName: 'mdm_documents',
    logicalTableName: 'mdm_documents',
    description: 'fixture',
    purpose: 'cache',
    backupHot: false,
    storageProfile: 'postgres',
    writeMode: 'sync',
    version: 1,
    dynamoResolvedTableName: null,
    columns: [
      { name: 'mdmId', postgresType: 'text' },
      { name: 'version', postgresType: 'integer' },
      { name: 'details', postgresType: 'jsonb' },
    ],
    primaryKey: ['mdmId'],
    initialSeedRows: rows.initial ?? [],
    seedRows: rows.test ?? [],
  };
}

const sample = {
  mdmId: 'person-1',
  version: 1,
  details: { contacts: [{ type: 'EMAIL', value: 'old@mail.com' }] },
};

test('a contact corrected between two boots keeps the stored value', async () => {
  const queries: string[] = [];
  const applied: string[] = [];
  const pool = {
    async query(sql: string) {
      queries.push(sql);
      return {
        rows: [{
          mdmId: 'person-1',
          version: 2,
          details: {
            mdmId: 'person-1',
            subtype: 'Person',
            name: 'Ana',
            status: 'Active',
            countryCode: 'BR',
            tags: [],
            contacts: [{ type: 'EMAIL', value: 'kept@mail.com' }],
            createdAt: '2026-12-29T00:00:00.000Z',
            updatedAt: '2026-12-29T00:00:00.000Z',
          },
        }],
      };
    },
  };
  const input = { projectMode: () => 'production' as const, serverMode: 'production' as const };
  const apply = async (detail: MdmDetailRecord) => {
    const value = detail.contacts?.[0] && 'value' in detail.contacts[0] ? detail.contacts[0].value : '';
    applied.push(value ?? '');
  };
  await syncSeededContactTags(pool, [documents({ initial: [sample] })], input, apply);
  await syncSeededContactTags(pool, [documents({ initial: [sample] })], input, apply);
  assert.deepEqual(applied, ['kept@mail.com', 'kept@mail.com']);
  assert.equal(queries.length, 2);
  assert.equal(queries.some((sql) => sql.includes('old@mail.com')), false);
});

test('no sample contact means no read', async () => {
  let reads = 0;
  const pool = {
    async query() {
      reads += 1;
      return { rows: [] };
    },
  };
  await syncSeededContactTags(
    pool,
    [documents({ initial: [{ mdmId: 'person-1', version: 1, details: { name: 'Ana' } }] })],
    { projectMode: () => 'development', serverMode: 'development' },
    async () => { throw new Error('should not apply'); },
  );
  assert.equal(reads, 0);
});

test('a failing test sample warns and the next one still runs', async () => {
  const warnings: unknown[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  const applied: string[] = [];
  try {
    await syncSeededContactTags(
      {
        async query(_sql: string, values?: unknown[]) {
          if (values?.[0] === 'bad') throw new Error('bad row');
          return {
            rows: [{
              mdmId: 'good',
              version: 1,
              details: {
                mdmId: 'good',
                subtype: 'Person',
                name: 'Boa',
                status: 'Active',
                countryCode: 'BR',
                tags: [],
                contacts: [{ type: 'EMAIL', value: 'good@mail.com' }],
                createdAt: '2026-12-29T00:00:00.000Z',
                updatedAt: '2026-12-29T00:00:00.000Z',
              },
            }],
          };
        },
      },
      [documents({
        test: [
          { mdmId: 'bad', version: 1, details: { contacts: [{ type: 'EMAIL', value: 'bad@mail.com' }] } },
          { mdmId: 'good', version: 1, details: { contacts: [{ type: 'EMAIL', value: 'good@mail.com' }] } },
        ],
      })],
      { projectMode: () => 'development', serverMode: 'development' },
      async (detail) => {
        const value = detail.contacts?.[0] && 'value' in detail.contacts[0] ? detail.contacts[0].value : '';
        applied.push(value ?? '');
      },
    );
  } finally {
    console.warn = original;
  }
  assert.deepEqual(applied, ['good@mail.com']);
  assert.match(String(warnings[0]), /bad/);
});
