/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/tagUsecases.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import type { MdmTagRecord } from '/_102034_/l1/mdm/module.js';
import {
  addTag,
  findTagsByEntity,
  findTagsByTag,
  removeTag,
} from '/_102034_/l1/mdm/layer_3_usecases/tagUsecases.js';

test('tag add normalizes lowercase, deduplicates, and can list by entity/tag', async () => {
  const runtime = createMemoryDataRuntime();
  const ctx = createRequestContext(runtime);

  const first = await addTag(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-1',
    tag: 'VIP',
    namespace: 'purchasing.rank',
    module: 'purchasing',
  });
  const duplicate = await addTag(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-1',
    tag: 'vip',
    namespace: 'purchasing.rank',
    module: 'purchasing',
  });

  assert.equal(first.alreadyExists, false);
  assert.equal(first.tag.tag, 'vip');
  assert.equal(duplicate.alreadyExists, true);

  const entityTags = await findTagsByEntity(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-1',
  });
  assert.equal(entityTags.length, 1);

  const tagRows = await findTagsByTag(ctx, {
    entityType: 'MdmCompany',
    tag: 'VIP',
    namespace: 'purchasing.rank',
    module: 'purchasing',
  });
  assert.equal(tagRows.length, 1);

  const auditRows = await runtime.mdmAuditLog.findMany({
    where: { entityType: 'MdmTag', action: 'create' },
  });
  assert.equal(auditRows.length, 1);
});

test('tag remove deletes local row and records audit', async () => {
  const runtime = createMemoryDataRuntime();
  const ctx = createRequestContext(runtime);

  const created = await addTag(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-2',
    tag: 'urgent',
    namespace: 'purchasing.rank',
    module: 'purchasing',
  });

  const removed = await removeTag(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-2',
    tag: 'urgent',
    namespace: 'purchasing.rank',
    module: 'purchasing',
  });

  assert.equal(removed.removed, true);
  assert.equal(removed.id, created.tag.id);

  const entityTags = await findTagsByEntity(ctx, {
    entityType: 'MdmCompany',
    entityId: 'entity-2',
  });
  assert.equal(entityTags.length, 0);

  const auditRows = await runtime.mdmAuditLog.findMany({
    where: { entityType: 'MdmTag', entityId: created.tag.id, action: 'delete' },
  });
  assert.equal(auditRows.length, 1);
});

function ctxOf() {
  const runtime = createMemoryDataRuntime();
  return { runtime, ctx: createRequestContext(runtime) };
}

const base = {
  entityType: 'MdmEntity',
  entityId: 'person-1',
  module: 'organization',
};

async function insertRow(
  ctx: ReturnType<typeof createRequestContext>,
  record: Pick<MdmTagRecord, 'tag' | 'namespace'> & Partial<MdmTagRecord>,
): Promise<MdmTagRecord> {
  const row: MdmTagRecord = {
    id: ctx.idGenerator.newId(),
    entityType: base.entityType,
    entityId: base.entityId,
    module: base.module,
    createdBy: 'fixture',
    createdByType: 'system',
    createdAt: ctx.clock.nowIso(),
    ...record,
  };
  await ctx.data.mdmTag.insert({ record: row });
  return row;
}

function isNamespaceRequired(error: unknown): boolean {
  return error instanceof AppError
    && error.code === 'VALIDATION_ERROR'
    && error.statusCode === 400
    && (error.details as { field?: string }).field === 'namespace';
}

test('the same value is stored once per namespace and a repeat returns that row', async () => {
  const { ctx } = ctxOf();
  const sku = await addTag(ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  const email = await addTag(ctx, { ...base, tag: 'ABC', namespace: 'Contact.EMAIL' });
  assert.equal(sku.alreadyExists, false);
  assert.equal(email.alreadyExists, false);
  assert.notEqual(sku.tag.id, email.tag.id);

  const skuAgain = await addTag(ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  const emailAgain = await addTag(ctx, { ...base, tag: 'abc', namespace: 'Contact.EMAIL' });
  assert.equal(skuAgain.alreadyExists, true);
  assert.equal(skuAgain.tag.id, sku.tag.id);
  assert.equal(emailAgain.alreadyExists, true);
  assert.equal(emailAgain.tag.id, email.tag.id);
});

test('add and find refuse a missing, null, blank or whitespace namespace', async () => {
  const { ctx } = ctxOf();
  const missing = { ...base, tag: 'abc' };
  for (const namespace of [undefined, null, '', '   '] as const) {
    const params = namespace === undefined ? missing : { ...base, tag: 'abc', namespace };
    await assert.rejects(() => addTag(ctx, params as never), isNamespaceRequired);
    await assert.rejects(
      () => findTagsByTag(ctx, { entityType: base.entityType, tag: 'abc', module: base.module, namespace: namespace as never }),
      isNamespaceRequired,
    );
  }
});

test('removeTag deletes the named namespace, the blank row, or the only open row', async () => {
  const named = ctxOf();
  await addTag(named.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  await addTag(named.ctx, { ...base, tag: 'abc', namespace: 'Contact.EMAIL' });
  const removedSku = await removeTag(named.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  assert.equal(removedSku.removed, true);
  const left = await findTagsByTag(named.ctx, { ...base, tag: 'abc', namespace: 'Contact.EMAIL' });
  assert.equal(left.length, 1);
  await assert.rejects(
    () => removeTag(named.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' }),
    (error: unknown) => error instanceof AppError && error.code === 'NOT_FOUND',
  );

  const blank = ctxOf();
  const blankRow = await insertRow(blank.ctx, { tag: 'abc', namespace: null });
  await addTag(blank.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  const removedBlank = await removeTag(blank.ctx, { ...base, tag: 'abc' });
  assert.equal(removedBlank.id, blankRow.id);
  assert.equal((await findTagsByEntity(blank.ctx, base)).length, 1);

  const only = ctxOf();
  const sku = await addTag(only.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  await insertRow(only.ctx, { tag: 'abc', namespace: 'login' });
  const removedOnly = await removeTag(only.ctx, { ...base, tag: 'abc', namespace: '   ' });
  assert.equal(removedOnly.id, sku.tag.id);
  const stillLogin = await findTagsByEntity(only.ctx, base);
  assert.deepEqual(stillLogin.map((row) => row.namespace), ['login']);

  const many = ctxOf();
  await addTag(many.ctx, { ...base, tag: 'abc', namespace: 'Product.sku' });
  await addTag(many.ctx, { ...base, tag: 'abc', namespace: 'Contact.EMAIL' });
  await assert.rejects(
    () => removeTag(many.ctx, { ...base, tag: 'abc', namespace: null }),
    (error: unknown) => isNamespaceRequired(error)
      && ((error as AppError).details as { namespaces: string[] }).namespaces.includes('Product.sku'),
  );
  assert.equal((await findTagsByEntity(many.ctx, base)).length, 2);
});

test('removeTag without namespace drops the SKU and keeps the login of the same value', async () => {
  const { ctx } = ctxOf();
  await addTag(ctx, { ...base, tag: 'ana@mail.com', namespace: 'login' });
  const sku = await addTag(ctx, { ...base, tag: 'ana@mail.com', namespace: 'Product.sku' });
  const removed = await removeTag(ctx, { ...base, tag: 'ana@mail.com' });
  assert.equal(removed.id, sku.tag.id);
  const rows = await findTagsByEntity(ctx, base);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.namespace, 'login');
});

test('a SKU replace without namespace ends with only the new tag', async () => {
  const { ctx } = ctxOf();
  await addTag(ctx, { ...base, tag: 'old-sku', namespace: 'Product.sku' });
  assert.equal((await findTagsByTag(ctx, { ...base, tag: 'old-sku', namespace: 'Product.sku' })).length, 1);
  await removeTag(ctx, { ...base, tag: 'old-sku' });
  await addTag(ctx, { ...base, tag: 'new-sku', namespace: 'Product.sku' });
  const rows = await findTagsByEntity(ctx, base);
  assert.deepEqual(rows.map((row) => row.tag), ['new-sku']);
});

test('a tag may hold 254 letters and a regular space, and refuses 255 or a tab', async () => {
  const runtime = createMemoryDataRuntime();
  const ctx = createRequestContext(runtime);
  const phone = '+55 11 98812-4035';
  const stored = await addTag(ctx, { ...base, tag: phone, namespace: 'Contact.PHONE' });
  const found = await findTagsByTag(ctx, { ...base, tag: phone, namespace: 'Contact.PHONE' });
  assert.equal(found.length, 1);
  assert.equal(found[0]?.id, stored.tag.id);
  assert.equal(found[0]?.tag, phone);

  const longTag = `a ${'b'.repeat(252)}`;
  assert.equal(longTag.length, 254);
  await addTag(ctx, { ...base, tag: longTag, namespace: 'Product.sku' });
  assert.equal((await findTagsByTag(ctx, { ...base, tag: longTag, namespace: 'Product.sku' })).length, 1);

  await assert.rejects(
    () => addTag(ctx, { ...base, tag: `${longTag}c`, namespace: 'Product.sku' }),
    (error: unknown) => error instanceof AppError && error.message === 'tag exceeds 254 chars',
  );
  for (const fn of [addTag, removeTag, findTagsByTag] as const) {
    await assert.rejects(
      () => fn(ctx, { ...base, tag: 'ab\tcd', namespace: 'Product.sku' }),
      (error: unknown) => error instanceof AppError && error.message === 'tag cannot contain whitespace other than spaces',
    );
  }
});
