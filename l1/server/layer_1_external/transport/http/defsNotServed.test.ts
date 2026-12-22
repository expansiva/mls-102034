/// <mls fileReference="_102034_/l1/server/layer_1_external/transport/http/defsNotServed.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleHttpRequest } from '/_102034_/l1/server/layer_1_external/transport/http/startServer.js';

const get = async (url: string) => {
  const answer = await handleHttpRequest('GET', url, undefined, undefined, {});
  return { status: answer.statusCode, code: (answer.body as { error?: { code?: string } }).error?.code };
};

test('a request for a defs file that was never built is a 404 that says why', async () => {
  assert.deepEqual(await get('/_102047_/l4/sales/module.defs.js'), { status: 404, code: 'DEFS_NOT_SERVED' });
  assert.deepEqual(await get('/_102047_/l2/sales/web/pages/list.defs.js?v=1'), { status: 404, code: 'DEFS_NOT_SERVED' });
  assert.deepEqual(await get('/_102047_/l2/sales/web/pages/list.js'), { status: 404, code: 'NOT_FOUND' });
});
