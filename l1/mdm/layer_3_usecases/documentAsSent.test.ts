/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/documentAsSent.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import { AppError, type RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';

const FORMATTED = '318.604.927-40';
const GREEK = 'ΑΖ 123456';
const CYRILLIC = 'АВ 123456';

function newContext(): RequestContext {
  return createRequestContext(createMemoryDataRuntime());
}

function person(ctx: RequestContext, docId: string, name = 'Ana') {
  return ctx.mdm.entity.create({ details: { subtype: 'Person', name, tags: [], docType: 'NationalId', docId } });
}

async function storedDocId(ctx: RequestContext, mdmId: string): Promise<string | null | undefined> {
  return (await ctx.data.mdmDocument.get({ mdmId }))?.details.docId;
}

test('a document number is stored and found exactly as sent', async () => {
  const ctx = newContext();
  for (const docId of [FORMATTED, GREEK, CYRILLIC]) {
    const created = await person(ctx, docId);
    assert.equal(await storedDocId(ctx, created.mdmId), docId);
    assert.equal((await ctx.data.mdmEntityIndex.findOne({ where: { mdmId: created.mdmId } }))?.docId, docId);
    assert.equal((await ctx.mdm.entity.findByDocument('NationalId', docId))?.mdmId, created.mdmId);
  }
});

test('numbers that differ only in alphabet belong to two people', async () => {
  const ctx = newContext();
  const greek = await person(ctx, GREEK);
  const cyrillic = await person(ctx, CYRILLIC);
  assert.notEqual(cyrillic.alreadyExists, true);
  assert.notEqual(greek.mdmId, cyrillic.mdmId);
});

test('only the exact same text is a repeated document', async () => {
  const ctx = newContext();
  const first = await person(ctx, FORMATTED);
  const again = await person(ctx, FORMATTED);
  assert.equal(again.alreadyExists, true);
  assert.equal(again.mdmId, first.mdmId);

  assert.equal(await ctx.mdm.entity.findByDocument('NationalId', '31860492740'), null);
  const digitsOnly = await person(ctx, '31860492740');
  assert.notEqual(digitsOnly.alreadyExists, true);
  assert.notEqual(digitsOnly.mdmId, first.mdmId);
});

test('update keeps, replaces or clears the number as asked', async () => {
  const ctx = newContext();
  const owner = await person(ctx, FORMATTED);
  const other = await person(ctx, GREEK, 'Bia');
  const update = async (mdmId: string, patch: { name?: string; docId?: string | null }) =>
    ctx.mdm.entity.update({ mdmId, expectedVersion: (await ctx.mdm.entity.get({ mdmId })).version, patch });

  await update(owner.mdmId, { name: 'Ana Maria' });
  assert.equal(await storedDocId(ctx, owner.mdmId), FORMATTED);

  await assert.rejects(
    () => update(other.mdmId, { docId: FORMATTED }),
    (error: unknown) => error instanceof AppError && error.code === 'DUPLICATE_RECORD',
  );

  await update(owner.mdmId, { docId: null });
  assert.equal(await storedDocId(ctx, owner.mdmId), FORMATTED);

  await update(owner.mdmId, { docId: '' });
  assert.equal(await storedDocId(ctx, owner.mdmId), null);
});

test('any document type is accepted, and its case tells people apart', async () => {
  const ctx = newContext();
  const create = (docType: string, docId: string) =>
    ctx.mdm.entity.create({ details: { subtype: 'Person', name: 'Ana', tags: [], docType, docId } });

  const rut = await create('RUT', '12.345.678-5');
  assert.equal((await ctx.mdm.entity.findByDocument('RUT', '12.345.678-5'))?.mdmId, rut.mdmId);

  const lower = await create('cpf', FORMATTED);
  const upper = await create('CPF', FORMATTED);
  assert.notEqual(upper.alreadyExists, true);
  assert.notEqual(upper.mdmId, lower.mdmId);
  assert.equal((await ctx.mdm.entity.findByDocument('cpf', FORMATTED))?.mdmId, lower.mdmId);
  assert.equal((await ctx.mdm.entity.findByDocument('CPF', FORMATTED))?.mdmId, upper.mdmId);
});
