/// <mls fileReference="_102034_/l1/server/layer_1_external/events/organizationEvents.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import type { RequestContext, RequestSessionContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import type { IModuleDataRuntime } from '/_102034_/l1/server/layer_1_external/data/moduleDataRuntime.js';
import { deliverDueModuleEvents } from '/_102034_/l1/server/layer_1_external/events/deliverModuleEvents.js';
import { bindModuleDataContext } from '/_102034_/l1/server/layer_1_external/events/persistence.js';
import {
  MODULE_EVENT_DELIVERY_TABLE,
  MODULE_EVENT_TABLE,
  type ModuleEventDb,
} from '/_102034_/l1/server/layer_1_external/events/moduleEventQueue.js';
import {
  organizationCatalogEvents,
  rememberModuleEventsIndex,
} from '/_102034_/l1/server/layer_1_external/events/moduleEventsIndex.js';
import {
  moduleEventRefText,
  type ModuleEventEnvelope,
  type ModuleEventsIndex,
} from '/_102034_/l1/server/layer_1_external/events/types.js';
import type { DefsReader } from '/_102034_/l1/workflow/assistantCatalogDefs.js';
import { buildConsumesIndex, findConsumesRoute, moduleEventTechnicalId } from '/_102034_/l1/workflow/connectionServe.js';

const PROJECT = '900369';
const QUIET = '900370';
const NOW = new Date('2026-12-08T12:00:00.000Z');

interface EventRow {
  eventId: string;
  projectId: string;
  moduleId: string;
  event: string;
  payload: unknown;
  actorKind: 'person' | 'agent' | null;
  actorId: string | null;
  requestId: string | null;
  publishedAt: string;
}

interface DeliveryRow {
  eventId: string;
  consumerModule: string;
  attempts: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  result: string;
  reason: string | null;
  deliveredAt: string | null;
}

function catalogIndex(subscribers: readonly string[]): ModuleEventsIndex {
  const publishes = new Map<string, { to: string }>();
  const consumers = new Map<string, string[]>();
  for (const event of organizationCatalogEvents()) {
    const ref = moduleEventRefText({ module: 'organization', eventId: event.eventId });
    publishes.set(ref, { to: 'any' });
    consumers.set(ref, [...subscribers]);
  }
  return { publishes, consumers };
}

function context(projectId: string, actorId = 'person-1'): RequestContext {
  const ctx = createRequestContext(createMemoryDataRuntime(), {
    moduleId: 'compras',
    sessionContext: { project: { projectId }, actorId } as RequestSessionContext,
  });
  ctx.requestMeta = { actorType: 'user', requestId: 'req-org', source: 'test' };
  return ctx;
}

async function queue(ctx: RequestContext): Promise<{ events: EventRow[]; deliveries: DeliveryRow[] }> {
  const events = await ctx.data.moduleData.getTable<EventRow>(MODULE_EVENT_TABLE);
  const deliveries = await ctx.data.moduleData.getTable<DeliveryRow>(MODULE_EVENT_DELIVERY_TABLE);
  return { events: await events.findMany(), deliveries: await deliveries.findMany() };
}

function infoSpy(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  return { lines, restore: () => { console.info = info; } };
}

function eventId(on: string): string {
  const found = organizationCatalogEvents().find((event) => event.on === on);
  if (!found) throw new Error(on);
  return found.eventId;
}

function refOf(on: string): string {
  return `organization.${eventId(on)}`;
}

function person(name: string, docId: string) {
  return {
    subtype: 'Person' as const,
    name,
    countryCode: 'US',
    docType: 'CPF',
    docId,
    tags: ['buyer'],
  };
}

before(() => {
  rememberModuleEventsIndex(PROJECT, catalogIndex(['compras']));
});

describe('organization catalogue events', () => {
  it('enqueues mdmCreated for a new entity and not when it already exists', async () => {
    const ctx = context(PROJECT);
    const created = await ctx.mdm.entity.create({ details: person('Ada', '100') });
    const again = await ctx.mdm.entity.create({ details: person('Ada', '100') });
    assert.equal(again.alreadyExists, true);
    const stored = await queue(ctx);
    const createdRows = stored.events.filter((row) => row.event === refOf('MdmEntity.create'));
    assert.equal(createdRows.length, 1);
    assert.equal((createdRows[0]?.payload as { mdmId?: string }).mdmId, created.mdmId);
    assert.deepEqual(stored.deliveries.map((row) => row.consumerModule), ['compras']);
  });

  it('enqueues mdmUpdated for update, attachRole and reactivate, and mdmInactivated for inactivate', async () => {
    const ctx = context(PROJECT);
    const created = await ctx.mdm.entity.create({ details: person('Grace', '200') });
    await ctx.mdm.entity.update({
      mdmId: created.mdmId,
      expectedVersion: created.version,
      patch: { name: 'Grace H' },
    });
    const attached = await ctx.mdm.entity.attachRole(created.mdmId, 'Cliente');
    const inactive = await ctx.mdm.entity.inactivate({ mdmId: created.mdmId, expectedVersion: attached.version });
    await ctx.mdm.entity.reactivate({ mdmId: created.mdmId, expectedVersion: inactive.version });
    const stored = await queue(ctx);
    const of = (on: string) => stored.events.filter((row) => {
      const payload = row.payload as { mdmId?: string };
      return row.event === refOf(on) && payload.mdmId === created.mdmId;
    });
    assert.equal(of('MdmEntity.create').length, 1);
    assert.equal(of('MdmEntity.update').length, 3);
    assert.equal(of('MdmEntity.inactivate').length, 1);
  });

  it('does not throw or enqueue when the project id is not digits', async () => {
    const spy = infoSpy();
    try {
      const ctx = context('app-a');
      const created = await ctx.mdm.entity.create({ details: person('Local', '800') });
      await ctx.mdm.entity.update({
        mdmId: created.mdmId,
        expectedVersion: created.version,
        patch: { name: 'Local B' },
      });
      const stored = await queue(ctx);
      assert.equal(stored.events.length, 0);
      assert.equal(stored.deliveries.length, 0);
      assert.equal(spy.lines.filter((line) => line.includes('consumers=0')).length, 2);
    } finally {
      spy.restore();
    }
  });

  it('logs consumers=0 and writes no delivery when nobody subscribes', async () => {
    const spy = infoSpy();
    try {
      const ctx = context(QUIET);
      await ctx.mdm.entity.create({ details: person('Lin', '300') });
      const stored = await queue(ctx);
      assert.equal(stored.events.length, 0);
      assert.equal(stored.deliveries.length, 0);
      assert.equal(spy.lines.some((line) => line.includes('consumers=0') && line.includes(refOf('MdmEntity.create'))), true);
    } finally {
      spy.restore();
    }
  });

  it('stores a payload without details', async () => {
    const ctx = context(PROJECT);
    const created = await ctx.mdm.entity.create({ details: person('Ids', '400') });
    const stored = await queue(ctx);
    const row = stored.events.find((item) => {
      const payload = item.payload as { mdmId?: string };
      return payload.mdmId === created.mdmId && item.event === refOf('MdmEntity.create');
    });
    assert.ok(row);
    assert.deepEqual(row.payload, {
      mdmId: created.mdmId,
      version: created.version,
      status: created.index.status,
      tags: created.details.tags,
    });
    assert.equal(Object.prototype.hasOwnProperty.call(row.payload, 'details'), false);
    assert.equal(row.requestId, 'req-org');
    assert.deepEqual({ kind: row.actorKind, id: row.actorId }, { kind: 'person', id: 'person-1' });
  });

  it('does not publish a write made by the organization delivery actor', async () => {
    const spy = infoSpy();
    try {
      const ctx = context(PROJECT, moduleEventTechnicalId('organization'));
      const created = await ctx.mdm.entity.create({ details: person('Echo', '500') });
      const stored = await queue(ctx);
      const own = stored.events.filter((row) => (row.payload as { mdmId?: string }).mdmId === created.mdmId);
      assert.equal(own.length, 0);
      assert.equal(spy.lines.some((line) => line.includes('[events] organization echo suppressed') && line.includes(created.mdmId)), true);
    } finally {
      spy.restore();
    }
  });

  it('leaves the queue unchanged when the write fails', async () => {
    const ctx = context(PROJECT);
    const created = await ctx.mdm.entity.create({ details: person('Fail', '600') });
    const beforeCount = (await queue(ctx)).events.length;
    await assert.rejects(() => ctx.mdm.entity.update({
      mdmId: created.mdmId,
      expectedVersion: created.version + 9,
      patch: { name: 'Nope' },
    }));
    assert.equal((await queue(ctx)).events.length, beforeCount);
  });

  it('does not publish a prospect write', async () => {
    const ctx = context(PROJECT);
    const beforeCount = (await queue(ctx)).events.length;
    await ctx.mdm.prospect.create({
      details: { subtype: 'Person', name: 'Prospect', countryCode: 'US', tags: [] },
    });
    assert.equal((await queue(ctx)).events.length, beforeCount);
  });

  it('delivers the envelope to the route that consumes organization.mdmCreated', async () => {
    const ctx = context(PROJECT);
    const created = await ctx.mdm.entity.create({ details: person('Delivered', '700') });
    const stored = await queue(ctx);
    const row = stored.events.find((item) => (item.payload as { mdmId?: string }).mdmId === created.mdmId && item.event === refOf('MdmEntity.create'));
    assert.ok(row);
    const mark = refOf('MdmEntity.create');
    const files = new Map<string, unknown>([
      ['l1/compras/layer_2_application/requests/inbox.defs.js', {
        data: { requests: [{ route: 'compras.inbox.take', consumes: mark }] },
      }],
    ]);
    const reader: DefsReader = {
      list: (folder) => [...files.keys()].filter((file) => file.startsWith(`${folder}/`)).map((file) => file.slice(folder.length + 1)).sort(),
      read: async (file) => files.get(file),
      json: () => undefined,
      text: () => undefined,
    };
    const consumes = await buildConsumesIndex(reader, ['compras']);
    const route = findConsumesRoute(consumes, 'compras', mark);
    assert.ok(route);
    const seen: ModuleEventEnvelope[] = [];
    await deliverDueModuleEvents({
      db: queueDb(ctx.data.moduleData),
      moduleData: ctx.data.moduleData,
      now: NOW,
      bindContext: bindModuleDataContext(ctx),
      findRoute: async (_projectId, consumer, wanted) => findConsumesRoute(consumes, consumer, wanted),
      callRoute: async (found, envelope) => {
        assert.equal(found.route, route.route);
        seen.push(envelope);
        return 200;
      },
    });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0]?.ref, { module: 'organization', eventId: eventId('MdmEntity.create') });
    assert.deepEqual(seen[0]?.payload, row.payload);
  });
});

function queueDb(moduleData: IModuleDataRuntime): ModuleEventDb {
  return {
    async query(statement) {
      if (!statement.startsWith('WITH due AS')) return { rows: [] };
      const events = await (await moduleData.getTable<EventRow>(MODULE_EVENT_TABLE)).findMany();
      const deliveries = await moduleData.getTable<DeliveryRow>(MODULE_EVENT_DELIVERY_TABLE);
      const pending = (await deliveries.findMany()).filter((item) => item.result === 'pending');
      const claimed = [];
      for (const delivery of pending) {
        const attempts = delivery.attempts + 1;
        await deliveries.update({
          where: { eventId: delivery.eventId, consumerModule: delivery.consumerModule, result: 'pending' },
          patch: { result: 'delivering', attempts, leaseUntil: NOW.toISOString() },
        });
        const event = events.find((item) => item.eventId === delivery.eventId);
        if (!event) continue;
        claimed.push({
          ...event,
          consumerModule: delivery.consumerModule,
          attempts,
          nextAttemptAt: delivery.nextAttemptAt,
        });
      }
      return { rows: claimed };
    },
    async transaction(work) {
      return work(this);
    },
  };
}
