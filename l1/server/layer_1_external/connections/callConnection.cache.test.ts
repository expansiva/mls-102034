/// <mls fileReference="_102034_/l1/server/layer_1_external/connections/callConnection.cache.test.ts" enhancement="_blank"/>
// rt367 s1 and s2: the cache of the reads of a system outside, inside `callConnection`. The adapter is a real module file;
// the sender is a fake that counts what would have gone to the system outside.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ConnectionContext } from '/_102034_/l2/shared/contracts/connections/types.js';
import { connectionCatalogs } from '/_102034_/l1/server/layer_1_external/connections/connectionCatalogs.js';
import { createConnectionCaller } from '/_102034_/l1/server/layer_1_external/connections/callConnection.js';
import {
  connectionCacheKey,
  createConnectionCache,
  createMemoryEpochStore,
  type ConnectionCache,
  type EpochStore,
} from '/_102034_/l1/server/layer_1_external/connections/connectionCache.js';
import { clearExternalSetting, setExternalSetting, type ExternalSystemsDeps } from '/_102034_/l1/monitor/layer_3_usecases/externalSystems.js';
import { handleExternalHook, type ExternalHookDeps } from '/_102034_/l1/server/layer_1_external/connections/external/externalHook.js';
import type { ExternalRef } from '/_102034_/l1/server/layer_1_external/connections/external/sendExternal.js';

const PROJECT = '900270';
const OWNER = 'ownerMod';
const root = mkdtempSync(path.join(tmpdir(), 'connection-cache-'));
const context: ConnectionContext = { organizationId: 'org', actorUserId: 'person' };
let previousCwd = '';

function distOf(): string {
  return path.join(root, 'dist', 'local', `_${PROJECT}_`);
}
function writeText(relative: string, text: string): void {
  const file = path.join(distOf(), relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
function writeJs(relative: string, body: unknown): void {
  writeText(relative, `export default ${JSON.stringify(body)};\n`);
}
function declaration(systemId: string, operations: unknown[]): unknown {
  return { schemaVersion: 'external-system-v1', systemId, title: systemId, description: 'rt367', hosts: [{ host: 'sibling.test' }], settings: [], operations };
}
const call = (operationId: string, kind: 'query' | 'command') => ({
  operationId, direction: 'call', kind, description: operationId, inputType: 'In', outputType: 'Out', methods: ['GET'], uses: { settings: [], secrets: [] }, reply: 'now',
});
const receive = { operationId: 'receive', direction: 'serve', kind: 'command', description: 'Inbound.', inputType: 'In', outputType: 'Out' };
const ADAPTER = `
  export default {
    async read(input, ctx) { const sent = await ctx.send('read', { method: 'GET', path: '/read' }); return { ok: true, output: { input, sent } }; },
    async write(input, ctx) { const sent = await ctx.send('write', { method: 'GET', path: '/write' }); return { ok: true, output: { input, sent } }; },
    async writeFails(input, ctx) { await ctx.send('writeFails', { method: 'GET', path: '/w' }); throw new Error('timed out after writing'); },
    async fails(input, ctx) { await ctx.send('fails', { method: 'GET', path: '/fails' }); return { ok: false, code: 'unavailable', message: 'down' }; },
    async big(input, ctx) { await ctx.send('big', { method: 'GET', path: '/big' }); return { ok: true, output: 'x'.repeat(300 * 1024) }; },
    async throws(input, ctx) { await ctx.send('throws', { method: 'GET', path: '/throws' }); throw new Error('boom'); },
  };
`;

before(() => {
  writeFileSync(path.join(root, 'config.json'), JSON.stringify({
    defaultProjectId: PROJECT,
    projects: { [PROJECT]: { root: '.', type: 'client' }, '102033': { root: '.', type: 'master frontend' }, '102034': { root: '.', type: 'master backend' } },
  }));
  writeJs(`l4/${OWNER}/integration.defs.js`, {
    externalSystems: ['cacheSystem', 'plainSystem'].map((id) => ({ id, title: id, description: id, settings: [], operations: [] })),
  });
  writeJs(`l1/${OWNER}/layer_1_external/connections/cacheSystem.js`, declaration('cacheSystem', [
    call('read', 'query'), call('write', 'command'), call('writeFails', 'command'), call('fails', 'query'), call('big', 'query'), call('throws', 'query'), receive,
  ]));
  // no `serve` operation: nothing can tell this system that its data changed
  writeJs(`l1/${OWNER}/layer_1_external/connections/plainSystem.js`, declaration('plainSystem', [call('read', 'query')]));
  writeText(`l1/${OWNER}/layer_1_external/connections/cacheSystemAdapter.js`, ADAPTER);
  writeText(`l1/${OWNER}/layer_1_external/connections/plainSystemAdapter.js`, `
    export default {
      async read(input, ctx) { const sent = await ctx.send('read', { method: 'GET', path: '/read' }); return { ok: true, output: { input, sent } }; },
    };
  `);
  previousCwd = process.cwd();
  process.chdir(root);
});

after(() => {
  process.chdir(previousCwd);
  rmSync(root, { recursive: true, force: true });
});

interface Harness {
  run: (systemId: string, operationId: string, input: unknown, ctx?: ConnectionContext) => ReturnType<ReturnType<typeof createConnectionCaller>>;
  sent: string[];
  lines: string[];
  cache: ConnectionCache;
}

function harness(options: { cache?: ConnectionCache; epochs?: EpochStore; enabled?: boolean; now?: () => number } = {}): Harness {
  const epochs = options.epochs ?? createMemoryEpochStore();
  const cache = options.cache ?? createConnectionCache({ epochs, enabled: options.enabled, now: options.now });
  const sent: string[] = [];
  const lines: string[] = [];
  const caller = createConnectionCaller({
    projectId: PROJECT,
    catalogOf: connectionCatalogs(),
    transports: {},
    settingOf: async () => undefined,
    sender: {
      async sendExternal(_ref, operationId) {
        sent.push(operationId);
        return { ok: true, output: { status: 200, headers: {}, body: '{}' } };
      },
    },
    cache,
    log: (line) => lines.push(line),
  });
  return { run: (systemId, operationId, input, ctx = context) => caller(systemId, operationId, input, ctx), sent, lines, cache };
}

describe('rt367 s1: the cache inside callConnection', () => {
  it('1. two equal reads make one call to the system, and the second says cache=hit', async () => {
    const h = harness();
    assert.equal((await h.run('cacheSystem', 'read', { path: 'a' })).ok, true);
    assert.equal((await h.run('cacheSystem', 'read', { path: 'a' })).ok, true);
    assert.deepEqual(h.sent, ['read']);
    assert.match(h.lines[0], /cache=miss/u);
    assert.match(h.lines[1], /cache=hit/u);
  });

  it('1b. the order of the keys of the input does not change the key', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { a: 1, b: { c: 2, d: 3 } });
    await h.run('cacheSystem', 'read', { b: { d: 3, c: 2 }, a: 1 });
    assert.equal(h.sent.length, 1);
  });

  it('2. another input, or another customer, is another read', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    await h.run('cacheSystem', 'read', { path: 'b' });
    await h.run('cacheSystem', 'read', { path: 'a' }, { ...context, customerId: 'c1' });
    await h.run('cacheSystem', 'read', { path: 'a' }, { ...context, customerId: 'c2' });
    assert.equal(h.sent.length, 4);
  });

  it('3. two actors with the same input make one call: who asks is not in the key', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' }, { ...context, actorUserId: 'ana' });
    await h.run('cacheSystem', 'read', { path: 'a' }, { ...context, actorUserId: 'bruno', agentId: 'ag', requestedBy: 'x' });
    assert.equal(h.sent.length, 1);
    const ref: ExternalRef = { projectId: PROJECT, moduleId: OWNER, systemId: 'cacheSystem' };
    const base = { ref, operationId: 'read', organizationId: 'org', input: {} };
    assert.notEqual(connectionCacheKey(base), connectionCacheKey({ ...base, organizationId: 'other' }));
    assert.notEqual(connectionCacheKey(base), connectionCacheKey({ ...base, ref: { ...ref, projectId: '1' } }));
  });

  it('5. a system with no serve operation never goes to the cache', async () => {
    const h = harness();
    const first = await h.run('plainSystem', 'read', { path: 'a' });
    await h.run('plainSystem', 'read', { path: 'a' });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(h.sent.length, 2);
    assert.equal(h.lines.some((line) => line.includes('cache=')), false);
  });

  it('6. a command never goes to the cache', async () => {
    const h = harness();
    await h.run('cacheSystem', 'write', { n: 1 });
    await h.run('cacheSystem', 'write', { n: 1 });
    assert.equal(h.sent.length, 2);
    assert.equal(h.lines.some((line) => line.includes('cache=')), false);
  });

  it('7. an error of the system is not stored, and the next read goes to the system', async () => {
    const h = harness();
    assert.equal((await h.run('cacheSystem', 'fails', {})).ok, false);
    assert.equal((await h.run('cacheSystem', 'fails', {})).ok, false);
    assert.equal((await h.run('cacheSystem', 'throws', {})).ok, false);
    assert.equal((await h.run('cacheSystem', 'throws', {})).ok, false);
    assert.deepEqual(h.sent, ['fails', 'fails', 'throws', 'throws']);
  });

  it('8. an answer above 256 KB is not stored', async () => {
    const h = harness();
    await h.run('cacheSystem', 'big', {});
    await h.run('cacheSystem', 'big', {});
    assert.deepEqual(h.sent, ['big', 'big']);
  });

  it('9. CONNECTION_CACHE=off (enabled false): every read goes live and the line says cache=off', async () => {
    const h = harness({ enabled: false });
    await h.run('cacheSystem', 'read', { path: 'a' });
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 2);
    assert.match(h.lines[0], /cache=off/u);
  });

  it('10. changing the object it got does not change the next answer of the cache', async () => {
    const h = harness();
    const first = await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(first.ok, true);
    if (first.ok) (first.output as { input: { path: string } }).input.path = 'changed';
    const second = await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(second.ok && (second.output as { input: { path: string } }).input.path, 'a');
    if (second.ok) (second.output as { input: { path: string } }).input.path = 'changed too';
    const third = await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(third.ok && (third.output as { input: { path: string } }).input.path, 'a');
    assert.equal(h.sent.length, 1);
  });

  it('the total ceiling throws out the least recently used entry', async () => {
    const epochs = createMemoryEpochStore();
    const cache = createConnectionCache({ epochs, maxTotalBytes: 250 });
    const h = harness({ cache });
    for (const path of ['a', 'b', 'c', 'd']) await h.run('cacheSystem', 'read', { path });
    h.sent.length = 0;
    await h.run('cacheSystem', 'read', { path: 'd' });
    assert.equal(h.sent.length, 0, 'the newest stays');
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 1, 'the oldest was thrown out');
  });
});

const ref: ExternalRef = { projectId: PROJECT, moduleId: OWNER, systemId: 'cacheSystem' };

describe('rt367 s2: the epoch of the system', () => {
  it('1. a notice received by worker A invalidates the cache of worker B (one epoch store, two caches)', async () => {
    const epochs = createMemoryEpochStore();
    const a = harness({ epochs });
    const b = harness({ epochs });
    await b.run('cacheSystem', 'read', { path: 'a' });
    await b.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(b.sent.length, 1);
    const hookDeps: ExternalHookDeps = {
      declarationOf: async () => ({ schemaVersion: 'external-system-v1', systemId: 'cacheSystem', title: 't', description: 'd', hosts: [], settings: [], operations: [{ operationId: 'receive', direction: 'serve', kind: 'command', description: 'x', inputType: 'In', outputType: 'Out', verify: { scheme: 'token', header: 'x-token', secret: 'tok' } }] }) as never,
      secretOf: async () => 'tok',
      seen: async () => true,
      forget: async () => undefined,
      organizationOf: () => 'org',
      record: async () => undefined,
      deliver: async () => ({ ok: true, output: null }),
      invalidate: (target) => a.cache.invalidate(target),
      now: () => new Date(),
      allow: () => true,
      log: () => undefined,
    };
    const response = await handleExternalHook({
      target: { projectId: PROJECT, moduleId: OWNER, systemId: 'cacheSystem', operationId: 'receive' },
      rawBody: Buffer.from('{}'),
      headers: { 'x-token': 'tok' },
      remoteAddress: '127.0.0.1',
    }, hookDeps);
    assert.equal(response.status, 200, JSON.stringify(response));
    await b.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(b.sent.length, 2, 'the notice made the next read go live');
    assert.match(b.lines[b.lines.length - 1], /cache=miss/u);
  });

  it('1b. the epoch goes up BEFORE the module is told', async () => {
    const epochs = createMemoryEpochStore();
    const order: string[] = [];
    const hookDeps = {
      declarationOf: async () => ({ schemaVersion: 'external-system-v1', systemId: 'cacheSystem', title: 't', description: 'd', hosts: [], settings: [], operations: [{ operationId: 'receive', direction: 'serve', kind: 'command', description: 'x', inputType: 'In', outputType: 'Out', verify: { scheme: 'token', header: 'x-token', secret: 'tok' } }] }) as never,
      secretOf: async () => 'tok',
      seen: async () => true,
      forget: async () => undefined,
      organizationOf: () => 'org',
      record: async () => undefined,
      deliver: async () => { order.push('deliver'); return { ok: true as const, output: null }; },
      invalidate: async (target: ExternalRef) => { order.push('invalidate'); await epochs.bump(target); },
      now: () => new Date(),
      allow: () => true,
      log: () => undefined,
    };
    await handleExternalHook({ target: { projectId: PROJECT, moduleId: OWNER, systemId: 'cacheSystem', operationId: 'receive' }, rawBody: Buffer.from('{}'), headers: { 'x-token': 'tok' }, remoteAddress: '127.0.0.1' }, hookDeps);
    assert.deepEqual(order, ['invalidate', 'deliver']);
  });

  it('2. a command on the system invalidates its reads', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    await h.run('cacheSystem', 'write', {});
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.deepEqual(h.sent, ['read', 'write', 'read']);
  });

  it('3. a command that failed (it threw after writing) invalidates too', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    const failed = await h.run('cacheSystem', 'writeFails', {});
    assert.equal(failed.ok, false);
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.deepEqual(h.sent, ['read', 'writeFails', 'read']);
  });

  it('4. an epoch that cannot be read goes live and says why; it never serves from the cache blind', async () => {
    const epochs = createMemoryEpochStore();
    let broken = false;
    const flaky: EpochStore = {
      read: async (target) => { if (broken) throw new Error('pg down'); return epochs.read(target); },
      bump: (target) => epochs.bump(target),
    };
    const h = harness({ epochs: flaky });
    await h.run('cacheSystem', 'read', { path: 'a' });
    broken = true;
    const result = await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(result.ok, true);
    assert.equal(h.sent.length, 2);
    assert.match(h.lines[h.lines.length - 1], /cache=skip reason=epoch/u);
  });

  it('5. after 10 minutes (fake clock) the entry is not served', async () => {
    let clock = 1_000_000;
    const h = harness({ now: () => clock });
    await h.run('cacheSystem', 'read', { path: 'a' });
    clock += 9 * 60_000;
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 1);
    clock += 2 * 60_000;
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 2);
  });
});

describe('rt367 c1: a change of the configuration of the system invalidates its reads', () => {
  const depsOf = (h: Harness, writes: { set: boolean; clear: boolean }): ExternalSystemsDeps => ({
    settings: {
      set: async () => (writes.set ? { ok: true as const } : { ok: false as const, code: 'refused' as const }),
      clear: async () => (writes.clear ? { ok: true as const } : { ok: false as const, code: 'refused' as const }),
    },
    invalidateReads: (target: ExternalRef) => h.cache.invalidate(target),
  } as unknown as ExternalSystemsDeps);

  it('full cache, then a setting is written: the next read is a miss and goes to the system', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 1);
    assert.deepEqual(await setExternalSetting(depsOf(h, { set: true, clear: true }), ref, 'repo', 'other/repo', 'admin'), { ok: true });
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 2);
    assert.match(h.lines[h.lines.length - 1], /cache=miss/u);
  });

  it('clearing a setting (a secret too) does the same', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.deepEqual(await clearExternalSetting(depsOf(h, { set: true, clear: true }), ref, 'token', 'admin'), { ok: true });
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 2);
  });

  it('a write that was refused changes nothing: the cache stays', async () => {
    const h = harness();
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal((await setExternalSetting(depsOf(h, { set: false, clear: false }), ref, 'repo', 'x', 'admin')).ok, false);
    assert.equal((await clearExternalSetting(depsOf(h, { set: false, clear: false }), ref, 'repo', 'admin')).ok, false);
    await h.run('cacheSystem', 'read', { path: 'a' });
    assert.equal(h.sent.length, 1);
  });

  it('an epoch that cannot be bumped does not hide the write that was made', async () => {
    const h = harness();
    const deps = { ...depsOf(h, { set: true, clear: true }), invalidateReads: async () => { throw new Error('pg down'); } } as unknown as ExternalSystemsDeps;
    assert.deepEqual(await setExternalSetting(deps, ref, 'repo', 'x', 'admin'), { ok: true });
  });
});
