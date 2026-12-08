/// <mls fileReference="_102034_/l1/server/layer_1_external/transport/http/connectionCacheAuthorization.test.ts" enhancement="_blank" />
// rt367 s1 test 4 (the leader's request): the authorization comes BEFORE the cache. With the entry already in the cache,
// a call of someone with no authority in the module is refused 403 and nothing reaches the cache or the epoch.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execBff } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import {
  connectionCacheKey,
  createConnectionCache,
  createMemoryEpochStore,
  resetProductionConnectionCacheForTests,
  setProductionConnectionCacheForTests,
  type EpochStore,
} from '/_102034_/l1/server/layer_1_external/connections/connectionCache.js';
import { resetModuleRouterCache } from '/_102034_/l1/server/layer_2_controllers/moduleRegistry.js';

test('rt367: a 403 of the route never reaches the cache, even with the entry stored', async () => {
  process.env.APP_ENV = 'development';
  process.env.RUNTIME_MODE = 'memory';
  process.env.WRITE_BEHIND_ENABLED = 'false';
  resetModuleRouterCache();
  const memory = createMemoryEpochStore();
  const touched: string[] = [];
  const epochs: EpochStore = {
    read: async (ref) => { touched.push('read'); return memory.read(ref); },
    bump: async (ref) => { touched.push('bump'); return memory.bump(ref); },
  };
  const cache = createConnectionCache({ epochs });
  const lookups: string[] = [];
  const counting = { ...cache, lookup: async (...args: Parameters<typeof cache.lookup>) => { lookups.push('lookup'); return cache.lookup(...args); } };
  setProductionConnectionCacheForTests(counting, epochs);
  const ref = { projectId: '102047', moduleId: 'conteudo', systemId: 'github' };
  const key = connectionCacheKey({ ref, operationId: 'listFolders', organizationId: 'org', input: { path: '' } });
  cache.store(key, 0, { ok: true, output: { folders: ['a'] } });
  process.env.BFF_ACTORS_ENFORCED = 'true';
  try {
    const result = await execBff({
      routine: 'mdm.entity.create',
      params: {},
      meta: { source: 'http', verifiedUserId: 'auth-sub', verifiedEmail: 'a@b.c' },
    });
    assert.equal(result.statusCode, 403);
    assert.equal(result.response.error?.code, 'FORBIDDEN_ACTOR');
    assert.deepEqual(lookups, [], 'the cache was not asked');
    assert.deepEqual(touched, [], 'the epoch was not read or bumped');
    // The entry is still there: it is the refusal that kept it away, not an empty cache.
    const kept = await cache.lookup(ref, key);
    assert.equal(kept.kind, 'hit');
  } finally {
    delete process.env.BFF_ACTORS_ENFORCED;
    resetProductionConnectionCacheForTests();
  }
});
