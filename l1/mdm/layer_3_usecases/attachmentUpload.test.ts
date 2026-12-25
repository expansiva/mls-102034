/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/attachmentUpload.test.ts" enhancement="_blank" />

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { handleHttpRequest } from '/_102034_/l1/server/layer_1_external/transport/http/startServer.js';
import { assertPermanentAttachmentKey } from '/_102034_/l1/server/layer_1_external/storage/attachmentKey.js';
import { MemoryObjectStore } from '/_102034_/l1/server/layer_1_external/storage/objectStore.js';
import { resolveObjectBuckets } from '/_102034_/l1/server/layer_1_external/storage/objectBuckets.js';
import {
  getAttachmentReadUrl, resetAttachmentStorage, uploadAttachment,
} from '/_102034_/l1/mdm/layer_3_usecases/attachmentUpload.js';

const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex').toString('base64');
const JPEG_BYTES = Buffer.from('ffd8ffe000104a464946', 'hex');
const DRAFT_SECRET = 'attachment-http-test-secret';
let attachmentDir = '';

test.beforeEach(() => {
  process.env.APP_ENV = 'development';
  process.env.RUNTIME_MODE = 'memory';
  process.env.PROJECT_ID = '102047';
  attachmentDir = mkdtempSync(join(tmpdir(), 'att-'));
  process.env.ATTACHMENT_LOCAL_DIR = attachmentDir;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  delete process.env.S3_BUCKET;
  resetAttachmentStorage();
});

test.afterEach(() => {
  rmSync(attachmentDir, { recursive: true, force: true });
});

function draftHeaders(email: string): Record<string, string> {
  const secret = process.env.COLLAB_DRAFT_IDENTITY_SECRET ?? DRAFT_SECRET;
  const encoded = Buffer.from(JSON.stringify({
    sub: `sub-${email}`,
    email,
    active_org: { id: 'org-test' },
  })).toString('base64url');
  return {
    'x-collab-draft-identity-secret': secret,
    'x-collab-draft-identity': encoded,
  };
}

async function withVerifiedEmail<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.COLLAB_DRAFT_IDENTITY_SECRET;
  if (!previous) process.env.COLLAB_DRAFT_IDENTITY_SECRET = DRAFT_SECRET;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.COLLAB_DRAFT_IDENTITY_SECRET;
    else process.env.COLLAB_DRAFT_IDENTITY_SECRET = previous;
  }
}

async function personWithLogin(ctx: RequestContext, name: string, email: string): Promise<string> {
  const created = await ctx.mdm.entity.create({
    details: { subtype: 'Person', name, status: 'Active' },
  });
  await ctx.mdm.identity.setLogin(created.mdmId, email);
  return created.mdmId;
}

function errorCode(body: unknown): string {
  if (!body || typeof body !== 'object' || !('error' in body)) return '';
  const error = (body as { error: { code?: string } | null }).error;
  return error?.code ?? '';
}

function storage() {
  const store = new MemoryObjectStore();
  const buckets = resolveObjectBuckets({ projectId: '102047' });
  return { store, buckets };
}

test('upload writes the permanent prefix, never a URL, and never tmp', async () => {
  const ctx = createRequestContext();
  const pet = await ctx.mdm.entity.create({
    details: { subtype: 'Animal', name: 'Rex', tags: ['petShop'], moduleTypes: ['petShop.Pet'] },
  });
  const { store, buckets } = storage();
  const result = await uploadAttachment(ctx, {
    entityType: 'MdmEntity',
    entityId: pet.mdmId,
    fileName: 'before.jpg',
    mimeType: 'image/jpeg',
    category: 'before',
    base64: JPEG,
  }, { store, buckets });

  assert.equal(result.record.storageProvider, 'local');
  assert.match(result.record.storageKey, /^attachments\/102047\/MdmEntity\//u);
  assert.equal(result.record.storageKey.includes('tmp'), false);
  assert.equal(result.bucket, 'local-102047');
  const serialized = JSON.stringify(result.record);
  assert.equal(serialized.includes('https://'), false);
  assert.equal(serialized.includes('X-Amz-'), false);
  assert.ok(store.objects.has(`${result.bucket}/${result.record.storageKey}`));

  const read = await getAttachmentReadUrl(ctx, result.record.id, { store, buckets });
  assert.equal(read.storageKey, result.record.storageKey);
  assert.equal(read.url.startsWith('/attachments/'), true);
  assert.equal(JSON.stringify(result.record).includes(read.url), false);
});

test('mimeType and size are rejected before any object is stored', async () => {
  const ctx = createRequestContext();
  const { store, buckets } = storage();
  await assert.rejects(
    () => uploadAttachment(ctx, {
      entityType: 'MdmEntity', entityId: 'pet-1', fileName: 'x.txt', mimeType: 'text/plain', base64: JPEG,
    }, { store, buckets }),
    (error: unknown) => error instanceof AppError && error.message.includes('not allowed'),
  );
  await assert.rejects(
    () => uploadAttachment(ctx, {
      entityType: 'MdmEntity', entityId: 'pet-1', fileName: 'x.jpg', mimeType: 'image/jpeg', base64: JPEG,
    }, { store, buckets, limits: { maxBytes: 4, allowedMime: ['image/jpeg'] } }),
    (error: unknown) => error instanceof AppError && /maximum is 4/.test(error.message),
  );
  assert.equal(store.objects.size, 0);
});

test('a tmp key is refused — that prefix expires and would leave a dead mdm_attachment row', () => {
  assert.throws(
    () => assertPermanentAttachmentKey('images/tmp/pet/before.jpg'),
    (error: unknown) => error instanceof AppError && /cannot use a tmp/.test(error.message),
  );
});

test('POST /attachments then GET url never persists the signed path on the record', async () => {
  await withVerifiedEmail(async () => {
  const ctx = createRequestContext();
  const ownerId = await personWithLogin(ctx, 'Mia Owner', 'mia.owner@attachment.test');
  const pet = await ctx.mdm.entity.create({
    details: { subtype: 'Animal', name: 'Mia', tags: ['petShop'], moduleTypes: ['petShop.Pet'] },
  });
  const posted = await handleHttpRequest('POST', '/attachments', {
    entityType: 'MdmEntity',
    entityId: pet.mdmId,
    fileName: 'after.png',
    mimeType: 'image/png',
    category: 'after',
    base64: Buffer.from('png').toString('base64'),
  }, ctx, draftHeaders('mia.owner@attachment.test'));
  assert.equal(posted.statusCode, 200);
  const body = posted.body as { ok: boolean; data: { record: { id: string; storageKey: string } } };
  assert.equal(body.ok, true);
  assert.match(body.data.record.storageKey, /^attachments\/102047\//u);
  assert.equal(JSON.stringify(body.data.record).includes('https://'), false);

  const read = await handleHttpRequest('GET', `/attachments/${body.data.record.id}/url`, undefined, ctx, draftHeaders('mia.owner@attachment.test'));
  assert.equal(read.statusCode, 200);
  const readBody = read.body as { ok: boolean; data: { url: string; storageKey: string } };
  assert.equal(readBody.data.storageKey, body.data.record.storageKey);
  assert.equal(JSON.stringify(body.data.record).includes(readBody.data.url), false);
  assert.equal((body.data.record as { uploadedBy?: string }).uploadedBy, ownerId);
  });
});

test('only the uploader reads url and file; uploadedBy is the mdmId', async () => {
  await withVerifiedEmail(async () => {
  const ctx = createRequestContext();
  const ownerId = await personWithLogin(ctx, 'Owner', 'owner@attachment.test');
  const otherId = await personWithLogin(ctx, 'Other', 'other@attachment.test');
  const posted = await handleHttpRequest('POST', '/attachments', {
    entityType: 'MdmEntity',
    entityId: 'entity-1',
    fileName: 'before.jpg',
    mimeType: 'image/jpeg',
    base64: JPEG,
  }, ctx, draftHeaders('owner@attachment.test'));
  assert.equal(posted.statusCode, 200);
  const record = (posted.body as { data: { record: { id: string; uploadedBy: string } } }).data.record;
  assert.equal(record.uploadedBy, ownerId);
  assert.notEqual(record.uploadedBy, 'owner@attachment.test');
  assert.notEqual(ownerId, otherId);

  const urlRead = await handleHttpRequest('GET', `/attachments/${record.id}/url`, undefined, ctx, draftHeaders('owner@attachment.test'));
  assert.equal(urlRead.statusCode, 200);
  const fileRead = await handleHttpRequest('GET', `/attachments/${record.id}/file`, undefined, ctx, draftHeaders('owner@attachment.test'));
  assert.equal(fileRead.statusCode, 200);
  assert.ok(Buffer.isBuffer(fileRead.body));
  assert.deepEqual(fileRead.body, JPEG_BYTES);

  for (const tail of ['url', 'file'] as const) {
    const foreign = await handleHttpRequest('GET', `/attachments/${record.id}/${tail}`, undefined, ctx, draftHeaders('other@attachment.test'));
    const missing = await handleHttpRequest('GET', `/attachments/missing-attachment/${tail}`, undefined, ctx, draftHeaders('owner@attachment.test'));
    assert.equal(foreign.statusCode, 403);
    assert.equal(missing.statusCode, 403);
    assert.equal(errorCode(foreign.body), 'ATTACHMENT_FORBIDDEN');
    assert.equal(JSON.stringify(foreign.body), JSON.stringify(missing.body));
    assert.equal(JSON.stringify(missing.body).includes('not found'), false);
    assert.equal(JSON.stringify(missing.body).includes(record.id), false);
  }

  const stranger = 'stranger@attachment.test';
  const strangerCtx = createRequestContext(ctx.data);
  const writeDenied = await handleHttpRequest('POST', '/attachments', {
    entityType: 'MdmEntity',
    entityId: 'entity-1',
    fileName: 'before.jpg',
    mimeType: 'image/jpeg',
    base64: JPEG,
  }, strangerCtx, draftHeaders(stranger));
  const readDenied = await handleHttpRequest('GET', `/attachments/${record.id}/file`, undefined, strangerCtx, draftHeaders(stranger));
  assert.equal(writeDenied.statusCode, 403);
  assert.equal(readDenied.statusCode, 403);
  assert.equal(errorCode(writeDenied.body), 'ATTACHMENT_FORBIDDEN');
  assert.equal(errorCode(readDenied.body), 'ATTACHMENT_FORBIDDEN');
  });
});
