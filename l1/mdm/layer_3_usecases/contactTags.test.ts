/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/contactTags.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import { mergeEntity } from '/_102034_/l1/mdm/layer_3_usecases/internal/entityPersistence.js';
import { contactTagKey, syncContactTags, contactTagWriter } from '/_102034_/l1/mdm/layer_3_usecases/contactTags.js';
import { MDM_ORGANIZATION_MODULE_ID, type MdmDetailRecord, type MdmTagRecord } from '/_102034_/l1/mdm/module.js';
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

const phone = '11 99999-0000';

function ctxOf() {
  return createRequestContext(createMemoryDataRuntime());
}

async function contactRows(ctx: RequestContext, mdmId: string): Promise<MdmTagRecord[]> {
  const rows = await ctx.data.mdmTag.findMany({
    where: { entityType: 'MdmEntity', entityId: mdmId },
  });
  return rows.filter(row => row.namespace === 'contact' && row.module === 'mdm');
}

async function loginRows(ctx: RequestContext, mdmId: string): Promise<MdmTagRecord[]> {
  const rows = await ctx.data.mdmTag.findMany({
    where: { entityType: 'MdmEntity', entityId: mdmId },
  });
  return rows.filter(row => row.namespace === 'login' && row.module === MDM_ORGANIZATION_MODULE_ID);
}

test('the same phone on two people and one company returns the three, ordered by mdmId', async () => {
  const ctx = ctxOf();
  const ana = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [{ type: 'PHONE', value: phone }] },
  });
  const bia = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Bia', tags: [], contacts: [{ type: 'PHONE', value: phone }] },
  });
  const acme = await ctx.mdm.entity.create({
    details: {
      subtype: 'Company',
      name: 'Acme',
      legalName: 'Acme Ltda',
      tags: [],
      contacts: [{ type: 'PHONE', value: phone }],
    },
  });
  const found = await ctx.mdm.entity.listByContact(phone);
  assert.deepEqual(found.map(item => item.mdmId), [acme.mdmId, ana.mdmId, bia.mdmId].sort());
  assert.deepEqual(await ctx.mdm.entity.listByContact(''), []);
  assert.deepEqual(await ctx.mdm.entity.listByContact('   '), []);
});

test('a stored address with different case and a trailing space is found by the trimmed key', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name: 'Ana',
      tags: [],
      contacts: [{ type: 'EMAIL', value: 'Ana@Mail.com ' }],
    },
  });
  const found = await ctx.mdm.entity.listByContact('ana@mail.com');
  assert.deepEqual(found.map(item => item.mdmId), [created.mdmId]);
  assert.equal(contactTagKey('11 99999-0000') === contactTagKey('11999990000'), false);
});

test('phone and whatsapp with the same number share one tag; removing one keeps it', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name: 'Ana',
      tags: [],
      contacts: [
        { type: 'PHONE', value: phone },
        { type: 'WHATSAPP', value: phone },
      ],
    },
  });
  const [only] = await contactRows(ctx, created.mdmId);
  assert.equal((await contactRows(ctx, created.mdmId)).length, 1);
  const kept = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { contacts: [{ type: 'WHATSAPP', value: phone }] },
  });
  const afterOne = await contactRows(ctx, created.mdmId);
  assert.equal(afterOne.length, 1);
  assert.equal(afterOne[0]?.id, only?.id);
  const cleared = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: kept.version,
    patch: { contacts: [] },
  });
  assert.equal((await contactRows(ctx, created.mdmId)).length, 0);
  assert.deepEqual(cleared.details.contacts, []);
});

test('login and contact with the same email both exist, in either order', async () => {
  const ctx = ctxOf();
  const mail = 'ana@mail.com';
  const first = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [{ type: 'EMAIL', value: mail }] },
  });
  await ctx.mdm.identity.setLogin(first.mdmId, mail);
  assert.equal((await contactRows(ctx, first.mdmId)).length, 1);
  assert.equal((await loginRows(ctx, first.mdmId)).length, 1);

  const second = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Bia', tags: [] },
  });
  await ctx.mdm.identity.setLogin(second.mdmId, 'bia@mail.com');
  const withContact = await ctx.mdm.entity.update({
    mdmId: second.mdmId,
    expectedVersion: second.version,
    patch: { contacts: [{ type: 'EMAIL', value: 'bia@mail.com' }] },
  });
  assert.equal((await contactRows(ctx, second.mdmId)).length, 1);
  assert.equal((await loginRows(ctx, second.mdmId)).length, 1);

  await ctx.mdm.entity.update({
    mdmId: first.mdmId,
    expectedVersion: first.version,
    patch: { contacts: [] },
  });
  assert.equal((await contactRows(ctx, first.mdmId)).length, 0);
  assert.equal((await loginRows(ctx, first.mdmId)).length, 1);

  await ctx.mdm.identity.setLogin(second.mdmId, 'bia.nova@mail.com');
  assert.equal((await contactRows(ctx, second.mdmId)).length, 1);
  assert.equal((await loginRows(ctx, second.mdmId))[0]?.tag, 'bia.nova@mail.com');
  assert.equal(withContact.details.contacts[0]?.value, 'bia@mail.com');
});

test('a name change does not rewrite the contact tag', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [{ type: 'PHONE', value: phone }] },
  });
  const before = await contactRows(ctx, created.mdmId);
  const named = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { name: 'Ana Maria' },
  });
  const after = await contactRows(ctx, created.mdmId);
  assert.equal(named.details.name, 'Ana Maria');
  assert.equal(after[0]?.id, before[0]?.id);
  assert.equal(after[0]?.createdAt, before[0]?.createdAt);
});

test('merge drops the loser tags, delete drops only contact tags, promote writes them', async () => {
  const ctx = ctxOf();
  const winner = await ctx.mdm.entity.create({
    details: {
      subtype: 'Company',
      name: 'Winner',
      legalName: 'Winner LLC',
      tags: [],
      contacts: [{ type: 'PHONE', value: '111' }],
    },
  });
  const loser = await ctx.mdm.entity.create({
    details: {
      subtype: 'Company',
      name: 'Loser',
      legalName: 'Loser LLC',
      tags: [],
      contacts: [{ type: 'PHONE', value: '222' }],
    },
  });
  await ctx.mdm.identity.setLogin(loser.mdmId, 'loser@mail.com');
  await mergeEntity(ctx, { winnerMdmId: winner.mdmId, loserMdmId: loser.mdmId });
  assert.equal((await contactRows(ctx, loser.mdmId)).length, 0);
  assert.deepEqual((await ctx.mdm.entity.listByContact('222')).map(item => item.mdmId), []);
  assert.deepEqual((await ctx.mdm.entity.listByContact('111')).map(item => item.mdmId), [winner.mdmId]);
  const winnerContact = (await ctx.mdm.entity.get({ mdmId: winner.mdmId })).details.contacts;
  assert.deepEqual(winnerContact, [{ type: 'PHONE', value: '111' }]);
  await ctx.data.mdmTag.insert({
    record: {
      id: ctx.idGenerator.newId(),
      entityType: 'MdmEntity',
      entityId: loser.mdmId,
      tag: contactTagKey('222'),
      namespace: 'contact',
      module: 'mdm',
      createdBy: 'system',
      createdByType: 'system',
      createdAt: ctx.clock.nowIso(),
    },
  });
  assert.deepEqual(await ctx.mdm.entity.listByContact('222'), []);

  const gone = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name: 'Gone',
      tags: [],
      contacts: [{ type: 'EMAIL', value: 'gone@mail.com' }],
    },
  });
  await ctx.mdm.identity.setLogin(gone.mdmId, 'gone.login@mail.com');
  await ctx.mdm.entity.delete({ mdmId: gone.mdmId });
  assert.equal((await contactRows(ctx, gone.mdmId)).length, 0);
  assert.equal((await loginRows(ctx, gone.mdmId)).length, 1);

  const prospect = await ctx.mdm.prospect.create({
    details: {
      subtype: 'Person',
      name: 'Lead',
      tags: ['crm.Lead'],
      moduleTypes: ['crm.Lead'],
      promotionSource: 'form',
      contacts: [{ type: 'EMAIL', value: 'lead@mail.com' }],
    },
  });
  assert.deepEqual(await ctx.mdm.entity.listByContact('lead@mail.com'), []);
  const promoted = await ctx.mdm.prospect.promoteToEntity({ mdmId: prospect.mdmId });
  assert.equal(promoted.promoted, true);
  assert.deepEqual(
    (await ctx.mdm.entity.listByContact('lead@mail.com')).map(item => item.mdmId),
    [prospect.mdmId],
  );
});

test('a rejected stale version leaves the contact tags as they were', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [{ type: 'PHONE', value: phone }] },
  });
  const before = await contactRows(ctx, created.mdmId);
  await assert.rejects(
    ctx.mdm.entity.update({
      mdmId: created.mdmId,
      expectedVersion: 99,
      patch: { contacts: [{ type: 'EMAIL', value: 'other@mail.com' }] },
    }),
    /Version mismatch/,
  );
  const after = await contactRows(ctx, created.mdmId);
  assert.equal(after[0]?.id, before[0]?.id);
  assert.deepEqual((await ctx.mdm.entity.listByContact(phone)).map(item => item.mdmId), [created.mdmId]);
  assert.deepEqual(await ctx.mdm.entity.listByContact('other@mail.com'), []);
});

test('a hand-written tag without the contact on the record is not returned', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [] },
  });
  await ctx.data.mdmTag.insert({
    record: {
      id: ctx.idGenerator.newId(),
      entityType: 'MdmEntity',
      entityId: created.mdmId,
      tag: contactTagKey('orphan@mail.com'),
      namespace: 'contact',
      module: 'mdm',
      createdBy: 'system',
      createdByType: 'system',
      createdAt: ctx.clock.nowIso(),
    },
  });
  assert.deepEqual(await ctx.mdm.entity.listByContact('orphan@mail.com'), []);
});

test('a value with spaces and a value of 200 characters is stored and found', async () => {
  const ctx = ctxOf();
  const longValue = 'A'.repeat(200);
  const created = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name: 'Ana',
      tags: [],
      contacts: [
        { type: 'PHONE', value: '11 99999-0000' },
        { type: 'NOTE', value: longValue },
      ],
    },
  });
  assert.equal(created.details.contacts[1]?.value, longValue);
  assert.deepEqual((await ctx.mdm.entity.listByContact('11 99999-0000')).map(item => item.mdmId), [created.mdmId]);
  assert.deepEqual((await ctx.mdm.entity.listByContact(longValue)).map(item => item.mdmId), [created.mdmId]);
  assert.deepEqual(await ctx.mdm.entity.listByContact('11999990000'), []);
});

test('an inactive record is returned and a legacy contact item is not tagged', async () => {
  const ctx = ctxOf();
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name: 'Ana', tags: [], contacts: [{ type: 'PHONE', value: phone }] },
  });
  const inactive = await ctx.mdm.entity.update({
    mdmId: created.mdmId,
    expectedVersion: created.version,
    patch: { status: 'Inactive' },
  });
  assert.equal(inactive.details.status, 'Inactive');
  assert.deepEqual((await ctx.mdm.entity.listByContact(phone)).map(item => item.mdmId), [created.mdmId]);

  const read = await ctx.mdm.entity.get({ mdmId: created.mdmId });
  await syncContactTags(ctx.data, contactTagWriter(ctx), {
    ...read.details,
    contacts: [
      { mdmId: 'old', title: 'home' },
      { type: 'EMAIL', value: 'keep@mail.com' },
    ],
  } as MdmDetailRecord);
  const rows = await contactRows(ctx, created.mdmId);
  assert.deepEqual(rows.map(row => row.tag), [contactTagKey('keep@mail.com')]);
});
