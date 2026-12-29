/// <mls fileReference="_102034_/l1/mdm/layer_1_external/queue/RestoreFromDynamoUsecase.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import { RestoreFromDynamoUsecase } from '/_102034_/l1/mdm/layer_1_external/queue/RestoreFromDynamoUsecase.js';
import type { MdmDocumentRecord } from '/_102034_/l1/mdm/module.js';

function document(status: 'Active' | 'New'): MdmDocumentRecord {
  return {
    mdmId: 'person-1',
    version: 1,
    details: {
      mdmId: 'person-1',
      subtype: 'Person',
      name: 'Ana',
      status,
      countryCode: 'BR',
      tags: [],
      aliases: [],
      addresses: [],
      relationshipRefs: {},
      contacts: [{ type: 'EMAIL', value: 'Ana@Mail.com' }],
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
  };
}

function usecaseWith(runtime: ReturnType<typeof createMemoryDataRuntime>): RestoreFromDynamoUsecase {
  const usecase = Object.create(RestoreFromDynamoUsecase.prototype) as RestoreFromDynamoUsecase;
  (usecase as unknown as { runtime: ReturnType<typeof createMemoryDataRuntime> }).runtime = runtime;
  return usecase;
}

test('restoring a registry document writes the contact tag in the same transaction', async () => {
  const runtime = createMemoryDataRuntime();
  await usecaseWith(runtime).restoreDocument(document('Active'));
  const rows = await runtime.mdmTag.findMany({ where: { entityType: 'MdmEntity', entityId: 'person-1' } });
  assert.deepEqual(
    rows.filter((row) => row.namespace === 'contact').map((row) => row.tag),
    ['ana@mail.com'],
  );
});

test('restoring an interested party does not write a contact tag', async () => {
  const runtime = createMemoryDataRuntime();
  await usecaseWith(runtime).restoreDocument(document('New'));
  const rows = await runtime.mdmTag.findMany({ where: { entityType: 'MdmEntity', entityId: 'person-1' } });
  assert.equal(rows.filter((row) => row.namespace === 'contact').length, 0);
});
