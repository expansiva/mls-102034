/// <mls fileReference="_102034_/l1/monitor/layer_2_controllers/s3SelftestHandler.test.ts" enhancement="_blank" />
// rt366 s1: `monitor.messages.s3Selftest`. fetch is a fake; nothing touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessagesStatusHandler, createS3SelftestHandler } from '/_102034_/l1/monitor/layer_2_controllers/messagesHandlers.js';
import { createMonitorRouter } from '/_102034_/l1/monitor/layer_2_controllers/router.js';
import type { IRequestEnvelope } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

const ORIGIN = 'https://app.example.com';

function envelope(authorities: string[]): IRequestEnvelope {
  return { request: { meta: { verifiedAuthorities: authorities }, params: {} } } as unknown as IRequestEnvelope;
}

interface Call { url: string; method?: string; body?: string }

function fakeFetch(status: number, body: unknown): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const stepsOk = ['sign', 'preflight', 'put', 'get', 'delete'].map((step) => ({ step, ok: true, ms: 12 }));
const s3Body = (steps: unknown[], ok: boolean) => ({ ok, driver: 's3', bucket: 'b', region: 'us-east-1', origin: ORIGIN, key: 'selftest/k.txt', steps });

const admin = ['monitor:admin'];
const make = (f: ReturnType<typeof fakeFetch>, origin = ORIGIN) =>
  createS3SelftestHandler({ fetchFn: f.fetchFn, getTarget: () => 'http://127.0.0.1:8180', origin: () => origin });

test('rt366 s3Selftest: everything ok passes the steps as they came, and posts the origin to the loopback route', async () => {
  const f = fakeFetch(200, s3Body(stepsOk, true));
  const res = await make(f)(envelope(admin));
  assert.equal(res.ok, true);
  const data = res.data as { ok: boolean; steps: unknown[]; bucket: string };
  assert.equal(data.ok, true);
  assert.equal(data.steps.length, 5);
  assert.equal(data.bucket, 'b');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'http://127.0.0.1:8180/api/v1/storage/selftest');
  assert.equal(f.calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(f.calls[0].body ?? ''), { origin: ORIGIN });
});

test('rt366 s3Selftest: a failed preflight arrives with its reason and the other steps', async () => {
  const steps = [
    { step: 'sign', ok: true, ms: 1 },
    { step: 'preflight', ok: false, ms: 30, status: 403, reason: 'no Access-Control-Allow-Origin' },
    { step: 'put', ok: true, ms: 40 },
    { step: 'get', ok: true, ms: 20 },
    { step: 'delete', ok: true, ms: 10 },
  ];
  const res = await make(fakeFetch(200, s3Body(steps, false)))(envelope(admin));
  const data = res.data as { ok: boolean; steps: Array<{ step: string; ok: boolean; status?: number; reason?: string }> };
  assert.equal(data.ok, false);
  assert.deepEqual(data.steps[1], { step: 'preflight', ok: false, ms: 30, status: 403, reason: 'no Access-Control-Allow-Origin' });
  assert.equal(data.steps[2].ok, true);
});

test('rt366 s3Selftest: the local driver is "not applicable" (ok null, no steps)', async () => {
  const res = await make(fakeFetch(200, { ok: null, driver: 'local', skipped: 'o S3 não é usado neste host' }))(envelope(admin));
  assert.deepEqual(res.data, { ok: null, driver: 'local', steps: [], skipped: 'o S3 não é usado neste host' });
});

test('rt366 s3Selftest: 409 (already running), 400 and cm down become an error with the reason, never ok', async () => {
  await assert.rejects(make(fakeFetch(409, { msg: 'busy' }))(envelope(admin)), (e: { code?: string; statusCode?: number }) => e.code === 'SELFTEST_IN_PROGRESS' && e.statusCode === 409);
  await assert.rejects(make(fakeFetch(400, { msg: 'origin must be https://host' }))(envelope(admin)), (e: { message: string; statusCode?: number }) => e.statusCode === 400 && e.message.includes('origin must be https://host'));
  const down = createS3SelftestHandler({
    fetchFn: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch,
    getTarget: () => 'http://127.0.0.1:8180',
    origin: () => ORIGIN,
  });
  await assert.rejects(down(envelope(admin)), (e: { code?: string; message: string }) => e.code === 'CM_UNREACHABLE' && e.message.includes('ECONNREFUSED'));
});

test('rt366 s3Selftest: not an admin is denied and the cm is not called', async () => {
  const f = fakeFetch(200, s3Body(stepsOk, true));
  await assert.rejects(make(f)(envelope(['monitor:viewer'])), (e: { statusCode?: number }) => e.statusCode === 403);
  await assert.rejects(make(f)(envelope([])), (e: { statusCode?: number }) => e.statusCode === 403);
  assert.equal(f.calls.length, 0);
});

test('rt366 s3Selftest: no public domain does not call the cm', async () => {
  const f = fakeFetch(200, s3Body(stepsOk, true));
  await assert.rejects(make(f, '')(envelope(admin)), (e: { code?: string }) => e.code === 'NO_PUBLIC_DOMAIN');
  assert.equal(f.calls.length, 0);
});

test('rt366 s3Selftest: the monitor router has the key', () => {
  assert.equal(createMonitorRouter().has('monitor.messages.s3Selftest'), true);
});

test('rt366 s2: the status tells the card whether the caller is admin (the button is drawn only then)', async () => {
  const handler = createMessagesStatusHandler({
    fetchFn: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
    listPm2: () => [],
    getTarget: () => 'http://127.0.0.1:8180',
  });
  assert.equal(((await handler(envelope(admin))).data as { canS3Selftest: boolean }).canS3Selftest, true);
  assert.equal(((await handler(envelope(['monitor:viewer']))).data as { canS3Selftest: boolean }).canS3Selftest, false);
});
