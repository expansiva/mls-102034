/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeSessionOrganization.test.ts" enhancement="_blank" />
// rt338 s1: the app session always opens in the organization of the project file (one organization per VM).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import Fastify from 'fastify';

const PROJECT = '102047';
const PROJECT_ORG = 'org-project';
const OTHER_ORG = 'org-other';

function projectFile(dir: string, orgId: string): void {
  writeFileSync(join(dir, `${PROJECT}.json`), JSON.stringify({
    schema: 1,
    generatedAt: '2026-11-29T00:00:00Z',
    org: { orgId, slug: 'proj', name: 'Project Org', createdAt: '2026-01-01T00:00:00Z' },
    project: { projectId: PROJECT, domain: 'x.example.invalid', appEnv: null, language: null, type: 'app', createdAt: '2026-01-01T00:00:00Z' },
  }));
}

void test('session organization is the project one', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' };
  const issuer = 'https://fixture.invalid';
  const now = Math.floor(Date.now() / 1000);
  const sign = (sub: string, extra: Record<string, unknown>, expired = false) =>
    new SignJWT({ email: 'fixture@example.invalid', ...extra })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .setSubject(sub)
      .setIssuer(issuer)
      .setIssuedAt(now - 3600)
      .setExpirationTime(expired ? now - 5 : now + 3600)
      .sign(privateKey);

  // The fake collab-auth: select-org and refresh answer for the members of PROJECT_ORG only.
  const requested: Array<{ url: string; org: unknown }> = [];
  let refreshAnswer: 'member' | 'no-org' = 'member';
  let selectMode: 'normal' | 'unauthorized' | 'server-error' | 'garbage' = 'normal';
  const server = createServer(async (request, reply) => {
    if (request.url === '/.well-known/jwks.json') {
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const parsed = JSON.parse(body) as { org_id?: unknown };
    requested.push({ url: String(request.url), org: parsed.org_id });
    reply.setHeader('content-type', 'application/json');
    if (request.url === '/auth/select-org') {
      if (selectMode === 'unauthorized') { reply.statusCode = 401; reply.end('{}'); return; }
      if (selectMode === 'server-error') { reply.statusCode = 502; reply.end('{}'); return; }
      if (selectMode === 'garbage') { reply.end('{"nothing":true}'); return; }
      const member = String(request.headers.authorization).includes(memberMarker.value) && parsed.org_id === PROJECT_ORG;
      if (!member) { reply.statusCode = 403; reply.end('{}'); return; }
      reply.end(JSON.stringify({ access_token: await sign('user', { active_org: { id: PROJECT_ORG } }) }));
      return;
    }
    if (request.url === '/auth/token/refresh') {
      const token = refreshAnswer === 'member' && parsed.org_id === PROJECT_ORG
        ? await sign('user', { active_org: { id: PROJECT_ORG } })
        : await sign('user', { orgs: [{ id: PROJECT_ORG, name: 'P' }] });
      reply.end(JSON.stringify({ access_token: token }));
      return;
    }
    reply.statusCode = 404; reply.end('{}');
  });
  const memberMarker = { value: '' };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dir = mkdtempSync(join(tmpdir(), 'rt338-'));
  projectFile(dir, PROJECT_ORG);
  const saved = { ...process.env };
  Object.assign(process.env, {
    COLLAB_AUTH_BASE_URL: `http://127.0.0.1:${address.port}`,
    COLLAB_AUTH_JWKS_URL: `http://127.0.0.1:${address.port}/.well-known/jwks.json`,
    COLLAB_AUTH_ISSUER: issuer,
    CBE_PROJECT_FILES_DIR: dir,
    COLLAB_PROJECT_ID: PROJECT,
    BFF_JWT_ENABLED: 'true',
  });
  delete process.env.AUTH_JWT_ENABLED;
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });

  const { registerCbeRoutes } = await import('/_102034_/l1/server/layer_1_external/cbe/cbeRoutes.js');
  const { resolveJwtSession } = await import('/_102034_/l1/server/layer_1_external/cbe/cbeAuthJwt.js');
  const { resolveBffSession } = await import('/_102034_/l1/server/layer_1_external/auth/bffAuth.js');
  const app = Fastify();
  registerCbeRoutes(app);
  t.after(() => app.close());
  const login = (body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/exec', payload: { action: 'authSession', ...body } });
  const cookiesOf = (res: { headers: Record<string, unknown> }): string[] => {
    const raw = res.headers['set-cookie'];
    return raw === undefined ? [] : Array.isArray(raw) ? (raw as string[]) : [String(raw)];
  };

  await t.test('login with the right organization: 200, token used as is, no select-org call', async () => {
    const token = await sign('user', { active_org: { id: PROJECT_ORG } });
    requested.length = 0;
    const res = await login({ access_token: token, refresh_token: 'r' });
    assert.equal(res.statusCode, 200);
    assert.ok(cookiesOf(res).some((c) => c.startsWith(`cauth=${token}`)));
    assert.equal(requested.length, 0);
  });

  await t.test('login in another organization with membership: 200 with the project organization token', async () => {
    const token = await sign('user', { active_org: { id: OTHER_ORG } });
    memberMarker.value = token;
    requested.length = 0;
    const res = await login({ access_token: token, refresh_token: 'r' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(requested, [{ url: '/auth/select-org', org: PROJECT_ORG }]);
    const cauth = cookiesOf(res).find((c) => c.startsWith('cauth='));
    assert.ok(cauth && !cauth.startsWith(`cauth=${token}`));
  });

  await t.test('login without membership: 403 ORG_NOT_MEMBER with the org name, cookies cleared, no session', async () => {
    const token = await sign('stranger', { orgs: [{ id: OTHER_ORG, name: 'O' }] });
    memberMarker.value = 'nobody';
    const res = await login({ access_token: token });
    assert.equal(res.statusCode, 403);
    const body = res.json() as { code: string; orgName: string };
    assert.equal(body.code, 'ORG_NOT_MEMBER');
    assert.equal(body.orgName, 'Project Org');
    const set = cookiesOf(res);
    assert.ok(set.some((c) => c.startsWith('cauth=') && c.includes('Expires=')));
    assert.ok(!set.some((c) => /^cauth=[^;]+\./.test(c)));
  });

  await t.test('select-org reasons: 403 not-member, 401 invalid-token, 5xx or invalid answer unavailable', async () => {
    const token = await sign('user', { active_org: { id: OTHER_ORG } });
    memberMarker.value = token;
    const { selectOrganizationResult } = await import('/_102034_/l1/server/layer_1_external/cbe/cbeAuthJwt.js');
    const { verifyAccessToken } = await import('/_102034_/l1/server/layer_1_external/cbe/cbeAuthJwt.js');
    const original = await verifyAccessToken(token);
    const reasonOf = async (mode: typeof selectMode, who = token) => {
      selectMode = mode;
      const r = await selectOrganizationResult(who, original, PROJECT_ORG);
      return r.ok ? 'ok' : r.reason;
    };
    try {
      assert.equal(await reasonOf('normal'), 'ok');
      assert.equal(await reasonOf('normal', 'not-the-member'), 'not-member');
      assert.equal(await reasonOf('unauthorized'), 'invalid-token');
      assert.equal(await reasonOf('server-error'), 'unavailable');
      assert.equal(await reasonOf('garbage'), 'unavailable');
    } finally {
      selectMode = 'normal';
    }
  });

  await t.test('login answers 403 ORG_NOT_MEMBER, 401 or 503 AUTH_UNAVAILABLE by the reason', async () => {
    const token = await sign('user', { active_org: { id: OTHER_ORG } });
    memberMarker.value = token;
    try {
      selectMode = 'unauthorized';
      const invalid = await login({ access_token: token });
      assert.equal(invalid.statusCode, 401);
      assert.equal((invalid.json() as { code?: string }).code, undefined);
      selectMode = 'server-error';
      const down = await login({ access_token: token });
      assert.equal(down.statusCode, 503);
      assert.equal((down.json() as { code: string }).code, 'AUTH_UNAVAILABLE');
      assert.ok(!cookiesOf(down).some((c) => c.startsWith('cauth=') && /^cauth=[^;]+\./.test(c)));
      selectMode = 'garbage';
      assert.equal((await login({ access_token: token })).statusCode, 503);
    } finally {
      selectMode = 'normal';
    }
    memberMarker.value = 'nobody';
    assert.equal((await login({ access_token: token })).statusCode, 403);
  });

  await t.test('org_id in the body is ignored', async () => {
    const token = await sign('user', { active_org: { id: OTHER_ORG } });
    memberMarker.value = token;
    requested.length = 0;
    const res = await login({ access_token: token, org_id: OTHER_ORG });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(requested, [{ url: '/auth/select-org', org: PROJECT_ORG }]);
  });

  await t.test('cookie session of another organization is anonymous', async () => {
    const stale = await sign('user', { active_org: { id: OTHER_ORG } });
    assert.deepEqual(await resolveJwtSession(stale, ''), {});
    const good = await sign('user', { active_org: { id: PROJECT_ORG } });
    assert.equal((await resolveJwtSession(good, '')).orgId, PROJECT_ORG);
  });

  await t.test('refresh asks for the project organization, not the previous one', async () => {
    const expired = await sign('user', { active_org: { id: OTHER_ORG } }, true);
    refreshAnswer = 'member';
    requested.length = 0;
    const session = await resolveJwtSession(expired, 'refresh');
    assert.deepEqual(requested, [{ url: '/auth/token/refresh', org: PROJECT_ORG }]);
    assert.equal(session.orgId, PROJECT_ORG);
    assert.ok(session.newAccessToken);
  });

  await t.test('refresh answered without an active organization is anonymous', async () => {
    const expired = await sign('user', { active_org: { id: PROJECT_ORG } }, true);
    refreshAnswer = 'no-org';
    assert.deepEqual(await resolveJwtSession(expired, 'refresh'), {});
    refreshAnswer = 'member';
  });

  await t.test('Bearer of another organization is refused; of the project organization is accepted', async () => {
    const other = await sign('user', { active_org: { id: OTHER_ORG } });
    const refused = await resolveBffSession({ authorization: `Bearer ${other}` });
    assert.equal(refused.reject, true);
    const good = await sign('user', { active_org: { id: PROJECT_ORG } });
    const accepted = await resolveBffSession({ authorization: `Bearer ${good}` });
    assert.equal(accepted.reject, false);
    assert.equal(accepted.reason, 'ok');
  });

  await t.test('without a project file: as before (token organization accepted, 409 asks for the choice)', async (t) => {
    const empty = mkdtempSync(join(tmpdir(), 'rt338-empty-'));
    t.after(() => { rmSync(empty, { recursive: true, force: true }); });
    process.env.CBE_PROJECT_FILES_DIR = empty;
    const token = await sign('user', { active_org: { id: OTHER_ORG } });
    const ok = await login({ access_token: token });
    assert.equal(ok.statusCode, 200);
    assert.equal((await resolveJwtSession(token, '')).orgId, OTHER_ORG);
    const choose = await login({ access_token: await sign('user', { orgs: [{ id: OTHER_ORG, name: 'O' }] }) });
    assert.equal(choose.statusCode, 409);
    assert.equal((choose.json() as { code: string }).code, 'ORG_SELECTION_REQUIRED');
    assert.equal((await resolveBffSession({ authorization: `Bearer ${token}` })).reject, false);
  });
});
