/// <mls fileReference="_102034_/l1/server/layer_1_external/transport/http/msgProxyAttachment.test.ts" enhancement="_blank" />
// rt364: PUT /msg/attachments/* is forwarded raw (any Content-Type, up to 25 MB); the rest of /msg stays JSON.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import Fastify from 'fastify';
import {
  ATTACHMENT_BODY_LIMIT,
  registerMsgProxy,
  setLocalTestProxyConfigLoaderForTests,
} from '/_102034_/l1/server/layer_1_external/transport/http/msgProxy.js';
import { setLocalTestConfigLoaderForTests } from '/_102034_/l1/server/layer_1_external/auth/localTestSession.js';

const ENV_KEYS = ['MSG_PROXY_TARGET', 'MSG_PROXY_TOKEN', 'MSG_PROXY_USER_ID', 'MSG_PROXY_ORG_ID', 'MSG_PROXY_ENABLED'] as const;

interface Hit {
  method: string;
  url: string;
  contentType: string;
  authorization: string;
  authorities: string | null;
  body: Buffer;
}

async function setup(t: test.TestContext) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  const hits: Hit[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      hits.push({
        method: req.method ?? '',
        url: req.url ?? '',
        contentType: String(req.headers['content-type'] ?? ''),
        authorization: String(req.headers.authorization ?? ''),
        authorities: typeof req.headers['x-user-authorities'] === 'string' ? req.headers['x-user-authorities'] : null,
        body: Buffer.concat(chunks),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('upstream address missing');
  process.env.MSG_PROXY_TARGET = `http://127.0.0.1:${address.port}`;
  process.env.MSG_PROXY_TOKEN = 'rt364-token';
  process.env.MSG_PROXY_USER_ID = 'user-desenv';
  process.env.MSG_PROXY_ORG_ID = 'org-1';
  delete process.env.MSG_PROXY_ENABLED;
  const off = () => ({ enabled: false }) as never;
  setLocalTestConfigLoaderForTests(off);
  setLocalTestProxyConfigLoaderForTests(off);
  const app = Fastify();
  registerMsgProxy(app);
  t.after(async () => {
    setLocalTestConfigLoaderForTests();
    setLocalTestProxyConfigLoaderForTests();
    for (const key of ENV_KEYS) {
      const previous = saved.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    await app.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  return { app, hits };
}

test('rt364: a binary PUT reaches the upstream byte by byte with its Content-Type and the injected identity', async (t) => {
  const { app, hits } = await setup(t);
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x89, 0x50, 0x4e, 0x47]);
  const res = await app.inject({
    method: 'PUT',
    url: '/msg/attachments/key-1?exp=1&sig=abc',
    headers: { 'content-type': 'image/png', 'x-user-authorities': '["forged"]' },
    payload: bytes,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].method, 'PUT');
  assert.equal(hits[0].url, '/msg/attachments/key-1?exp=1&sig=abc');
  assert.equal(hits[0].contentType, 'image/png');
  assert.deepEqual([...hits[0].body], [...bytes]);
  assert.equal(hits[0].authorization, 'Bearer rt364-token');
  assert.notEqual(hits[0].authorities, '["forged"]');
});

test('rt364: a PUT above the limit answers 413 and the upstream is not called', async (t) => {
  const { app, hits } = await setup(t);
  const res = await app.inject({
    method: 'PUT',
    url: '/msg/attachments/key-2',
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.alloc(ATTACHMENT_BODY_LIMIT + 1, 1),
  });
  assert.equal(res.statusCode, 413);
  assert.equal(hits.length, 0);
});

test('rt364: a JSON POST under /msg stays as it was (JSON body, JSON Content-Type)', async (t) => {
  const { app, hits } = await setup(t);
  const res = await app.inject({ method: 'POST', url: '/msg/rooms', payload: { name: 'a' } });
  assert.equal(res.statusCode, 200);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].contentType, 'application/json');
  assert.equal(hits[0].body.toString('utf8'), '{"name":"a"}');
});
