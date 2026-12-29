/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/registrationCandidates.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { findRegistrationCandidates } from '/_102034_/l1/mdm/layer_3_usecases/registrationCandidates.js';

function ctxAt(day: string): RequestContext {
  const ctx = createRequestContext();
  ctx.clock = { nowIso: () => `${day}T15:00:00.000Z` };
  return ctx;
}

async function person(ctx: RequestContext, name: string, value?: string, type = 'EMAIL'): Promise<string> {
  const created = await ctx.mdm.entity.create({
    details: {
      subtype: 'Person',
      name,
      countryCode: 'BR',
      ...(value ? { contacts: [{ type, value }] } : {}),
    },
  });
  return created.mdmId;
}

test('lists every person with the same contact value and does not keep only the first', async () => {
  const ctx = ctxAt('2026-10-17');
  const ada = await person(ctx, 'Ada', 'Ada@Mail.com ');
  const grace = await person(ctx, 'Grace', 'ada@mail.com');
  const found = await findRegistrationCandidates(ctx, '  ada@mail.com ');
  assert.deepEqual(found.map((item) => item.mdmId), [ada, grace].sort());
});

test('the contact type is ignored when the value matches the email', async () => {
  const ctx = ctxAt('2026-10-17');
  const ada = await person(ctx, 'Ada', 'ada@example.com', 'WHATSAPP');
  assert.deepEqual(await findRegistrationCandidates(ctx, 'ada@example.com'), [{ mdmId: ada }]);
});

test('a person that only has the legacy channel is not a candidate', async () => {
  const ctx = ctxAt('2026-10-17');
  const ada = await person(ctx, 'Ada');
  const mail = await ctx.mdm.entity.create({
    details: { subtype: 'ContactChannel', name: 'ada@example.com', contactType: 'Email', value: 'ada@example.com', countryCode: 'BR' },
  });
  await ctx.mdm.entity.link({ fromId: ada, toId: mail.mdmId, type: 'HasContact' });
  const current = await ctx.mdm.entity.get({ mdmId: ada });
  await ctx.mdm.entity.update({
    mdmId: ada,
    expectedVersion: current.version,
    patch: { contacts: [{ mdmId: mail.mdmId, title: 'email' }] },
  });
  assert.deepEqual(await findRegistrationCandidates(ctx, 'ada@example.com'), []);
});

test('a company with the same contact stays out', async () => {
  const ctx = ctxAt('2026-10-17');
  const ada = await person(ctx, 'Ada', 'ada@example.com');
  await ctx.mdm.entity.create({
    details: {
      subtype: 'Company',
      name: 'Acme',
      legalName: 'Acme Ltd',
      countryCode: 'BR',
      companyKind: 'LegalEntity',
      contacts: [{ type: 'EMAIL', value: 'ada@example.com' }],
    },
  });
  assert.deepEqual(await findRegistrationCandidates(ctx, 'ada@example.com'), [{ mdmId: ada }]);
});

test('the same person is listed once, in mdmId order', async () => {
  const ctx = ctxAt('2026-10-17');
  const ada = await person(ctx, 'Ada', 'ada@example.com');
  const grace = await person(ctx, 'Grace', 'ada@example.com');
  const found = await findRegistrationCandidates(ctx, 'ada@example.com');
  assert.deepEqual(found, [ada, grace].sort().map((mdmId) => ({ mdmId })));
});

test('blank email yields no candidates', async () => {
  const ctx = ctxAt('2026-10-17');
  await person(ctx, 'Ada', 'ada@example.com');
  assert.deepEqual(await findRegistrationCandidates(ctx, '   '), []);
});
