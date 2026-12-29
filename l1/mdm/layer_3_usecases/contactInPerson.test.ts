/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/contactInPerson.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';

const phone = { type: 'PHONE', value: '11 99999-0000', label: 'mobile' };
const email = { type: 'EMAIL', value: 'Ana@Mail.com' };

function personCtx() {
  const runtime = createMemoryDataRuntime();
  return { runtime, ctx: createRequestContext(runtime) };
}

async function rejectField(run: () => Promise<unknown>, field: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.equal(error.statusCode, 400);
    assert.equal((error.details as { field?: string }).field, field);
    return;
  }
  assert.fail(`expected VALIDATION_ERROR at ${field}`);
}

test('create stores both contacts as received and a later list replaces them', async () => {
  const { ctx } = personCtx();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [phone, email] },
  });
  assert.deepEqual(created.details.contacts, [phone, email]);
  const read = await ctx.mdm.entity.get({ mdmId: created.mdmId });
  assert.deepEqual(read.details.contacts, [phone, email]);

  const replaced = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: read.version,
    patch: { contacts: [{ type: 'EMAIL', value: 'other@mail.com' }] },
  });
  assert.deepEqual(replaced.details.contacts, [{ type: 'EMAIL', value: 'other@mail.com' }]);
});

test('an empty list and null remove every contact; a name change keeps them', async () => {
  const { ctx } = personCtx();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [phone, email] },
  });
  const named = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { name: 'Ana Maria' },
  });
  assert.equal(named.details.name, 'Ana Maria');
  assert.deepEqual(named.details.contacts, [phone, email]);

  const cleared = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: named.version,
    patch: { contacts: [] },
  });
  assert.deepEqual(cleared.details.contacts, []);

  const again = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: cleared.version,
    patch: { contacts: [email] },
  });
  const nulled = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: again.version,
    patch: { contacts: null } as never,
  });
  assert.deepEqual(nulled.details.contacts, []);
});

test('phone and mail are stored without trim or case change', async () => {
  const { ctx } = personCtx();
  const created = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name: 'Ana',
      tags: [],
      contacts: [
        { type: 'PHONE', value: '11 99999-0000' },
        { type: 'EMAIL', value: 'Ana@Mail.com ' },
      ],
    },
  });
  assert.deepEqual(created.details.contacts, [
    { type: 'PHONE', value: '11 99999-0000' },
    { type: 'EMAIL', value: 'Ana@Mail.com ' },
  ]);
});

test('each refused contact names its position', async () => {
  const { ctx } = personCtx();
  const before = (await ctx.data.mdmEntityIndex.findMany({})).length;
  const base = { subtype: 'Person', name: 'Ana', tags: [] };
  await rejectField(
    () => ctx.mdm.entity.create({ details: { ...base, contacts: [email, 'x'] } } as never),
    'contacts[1]',
  );
  await rejectField(
    () => ctx.mdm.entity.create({ details: { ...base, contacts: [{ type: '', value: 'a' }, email] } }),
    'contacts[0].type',
  );
  await rejectField(
    () => ctx.mdm.entity.create({ details: { ...base, contacts: [email, { type: 'PHONE', value: '' }] } }),
    'contacts[1].value',
  );
  await rejectField(
    () => ctx.mdm.entity.create({
      details: { ...base, contacts: [{ type: 'PHONE', value: 'x'.repeat(255) }] },
    }),
    'contacts[0].value',
  );
  await rejectField(
    () => ctx.mdm.entity.create({
      details: { ...base, contacts: [{ type: 'PHONE', value: '1', label: 1 }] },
    } as never),
    'contacts[0].label',
  );
  assert.equal((await ctx.data.mdmEntityIndex.findMany({})).length, before);
});

test('an old contact can be stored, joined with a new one, and removed', async () => {
  const { ctx } = personCtx();
  const old = { mdmId: 'ch-old', title: 'desk' };
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [old] },
  });
  assert.deepEqual(created.details.contacts, [old]);

  const joined = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { contacts: [old, email] },
  });
  assert.deepEqual(joined.details.contacts, [old, email]);

  const removed = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: joined.version,
    patch: { contacts: [email] },
  });
  assert.deepEqual(removed.details.contacts, [email]);
});

test('one list can hold an old contact and a new contact', async () => {
  const { ctx } = personCtx();
  const old = { mdmId: 'ch-old', title: 'desk' };
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [old, phone] },
  });
  assert.deepEqual(created.details.contacts, [old, phone]);
});

test('a mixed or incomplete old contact is refused at its position', async () => {
  const { ctx } = personCtx();
  const base = { subtype: 'Person', name: 'Ana', tags: [] };
  await rejectField(
    () => ctx.mdm.entity.create({
      details: { ...base, contacts: [{ type: 'EMAIL', value: 'a@b.c', mdmId: 'ch', title: 'desk' }] },
    } as never),
    'contacts[0]',
  );
  await rejectField(
    () => ctx.mdm.entity.create({
      details: { ...base, contacts: [email, { mdmId: 'ch-old' }] },
    } as never),
    'contacts[1]',
  );
});

test('undefined leaves contacts alone and null clears them, on create and on update', async () => {
  const { ctx } = personCtx();
  const absent = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: undefined },
  });
  assert.deepEqual(absent.details.contacts, []);
  const clearedOnCreate = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: null } as never,
  });
  assert.deepEqual(clearedOnCreate.details.contacts, []);

  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [phone] },
  });
  const kept = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { contacts: undefined },
  });
  assert.deepEqual(kept.details.contacts, [phone]);
  const nulled = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: kept.version,
    patch: { contacts: null } as never,
  });
  assert.deepEqual(nulled.details.contacts, []);
});

test('a person stored with the old contact shape can still change its name', async () => {
  const { runtime, ctx } = personCtx();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [] },
  });
  const document = await runtime.mdmDocument.get({ mdmId: created.mdmId });
  assert.ok(document);
  await runtime.mdmDocument.put({
    record: {
      ...document,
      details: { ...document.details, contacts: [{ mdmId: 'ch-old', title: 'desk' }] },
    },
    expectedVersion: document.version,
  });
  const updated = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { name: 'Ana Maria' },
  });
  assert.equal(updated.details.name, 'Ana Maria');
  assert.deepEqual(updated.details.contacts, [{ mdmId: 'ch-old', title: 'desk' }]);
});
