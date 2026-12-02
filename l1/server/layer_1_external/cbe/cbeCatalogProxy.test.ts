/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeCatalogProxy.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import {
  CATALOG_ACTIONS,
  CBE_CATALOG_DOWNLOAD_TIMEOUT_MS,
  CBE_CATALOG_PACKAGE_MAX_BYTES,
  CBE_CATALOG_TIMEOUT_MS,
  callCatalog,
  planCatalogCall,
  projectModuleDirExists,
  type CatalogCaller,
  type CatalogPlanContext,
} from '/_102034_/l1/server/layer_1_external/cbe/cbeCatalogProxy.js';
import { storePart, UPLOAD_TTL_MS } from '/_102034_/l1/server/layer_1_external/cbe/cbeUploads.js';
import { registerCbeRoutes, sessionHooks } from '/_102034_/l1/server/layer_1_external/cbe/cbeRoutes.js';

const SENTINEL = 'cct_SENTINELA';
const BROWSER_TOKEN = 'cct_FROM_BROWSER';
const ORG = 'org_project';
const EMAIL = 'ana@x.com';

let nextProjectId = 198851;

function caller(over: Partial<CatalogCaller> = {}): CatalogCaller {
  return { email: EMAIL, orgId: ORG, ...over };
}

function ctx(over: Partial<CatalogPlanContext> = {}): CatalogPlanContext {
  return {
    caller: caller(),
    projectOrgId: ORG,
    moduleExists: (moduleName) => moduleName === 'billing',
    ...over,
  };
}

function projectFile(projectId: number, token: string | null): object {
  return {
    schema: 1,
    generatedAt: '2026-12-01T00:00:00.000Z',
    org: { orgId: ORG, slug: 'acme', name: 'Acme', createdAt: '2026-01-01T00:00:00.000Z' },
    project: {
      projectId: String(projectId),
      domain: null,
      appEnv: null,
      language: null,
      type: 'client',
      createdAt: '2026-02-01T00:00:00.000Z',
    },
    ...(token ? { catalog: { token } } : {}),
  };
}

function withProject<T>(token: string | null, fn: (projectId: number) => Promise<T> | T): Promise<T> | T {
  const root = mkdtempSync(join(tmpdir(), 'cbe-catalog-proxy-'));
  const projectId = nextProjectId;
  nextProjectId += 1;
  const prev = process.env.CBE_PROJECT_FILES_DIR;
  process.env.CBE_PROJECT_FILES_DIR = root;
  writeFileSync(join(root, `${projectId}.json`), JSON.stringify(projectFile(projectId, token)));
  const finish = () => {
    if (prev === undefined) delete process.env.CBE_PROJECT_FILES_DIR;
    else process.env.CBE_PROJECT_FILES_DIR = prev;
    rmSync(root, { recursive: true, force: true });
  };
  try {
    const result = fn(projectId);
    if (result && typeof (result as Promise<T>).then === 'function') {
      return (result as Promise<T>).finally(finish);
    }
    finish();
    return result;
  } catch (err) {
    finish();
    throw err;
  }
}

function capture<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string[] }> {
  const logs: string[] = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const spy = ((...args: unknown[]) => { logs.push(args.map(String).join(' ')); }) as typeof console.log;
  console.log = console.info = console.warn = console.error = console.debug = spy;
  return fn().then(
    (result) => {
      Object.assign(console, orig);
      return { result, logs };
    },
    (err) => {
      Object.assign(console, orig);
      throw err;
    },
  );
}

function assertNoSecret(text: string): void {
  assert.equal(text.includes(SENTINEL), false);
  assert.equal(text.includes(BROWSER_TOKEN), false);
  assert.equal(text.includes('bucket.example'), false);
  assert.equal(text.toLowerCase().includes('bearer'), false);
}

test('catalog actions are the closed list of nine', () => {
  assert.deepEqual([...CATALOG_ACTIONS], [
    'catalogExport', 'catalogExported', 'catalogFacets', 'catalogSearch', 'catalogItem',
    'catalogCopy', 'catalogStar', 'catalogComment', 'catalogReport',
  ]);
  assert.equal(CBE_CATALOG_TIMEOUT_MS, 15_000);
  assert.equal(CBE_CATALOG_DOWNLOAD_TIMEOUT_MS, 60_000);
  assert.equal(CBE_CATALOG_PACKAGE_MAX_BYTES, 10_485_760);
  const unknown = planCatalogCall('catalogNope', { action: 'catalogNope' }, ctx());
  assert.deepEqual(unknown, { ok: false, statusCode: 400, code: 'catalog.invalid_action', msg: 'Unknown catalog action' });
});

test('catalog plan refuses a missing person, another organization, and a module outside the project', () => {
  assert.equal(planCatalogCall('catalogFacets', {}, ctx({ caller: { email: '  ' } })).ok, false);
  const missing = planCatalogCall('catalogFacets', {}, ctx({ caller: {} }));
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'catalog.unauthorized');

  const otherOrg = planCatalogCall('catalogFacets', {}, ctx({ caller: caller({ orgId: 'org_other' }) }));
  assert.equal(otherOrg.ok, false);
  if (!otherOrg.ok) assert.equal(otherOrg.code, 'catalog.forbidden_organization');
  assert.equal(planCatalogCall('catalogFacets', {}, ctx({ caller: caller({ orgId: undefined }) })).ok, true);

  const badName = planCatalogCall('catalogExported', { module: '../billing' }, ctx());
  assert.equal(badName.ok, false);
  if (!badName.ok) assert.equal(badName.code, 'catalog.invalid_module');
  const missingDir = planCatalogCall('catalogExported', { module: 'unknown' }, ctx());
  assert.equal(missingDir.ok, false);
  if (!missingDir.ok) {
    assert.equal(missingDir.statusCode, 400);
    assert.equal(missingDir.code, 'catalog.invalid_module');
  }
});

test('package actions are planned after the module check and drop browser identity', () => {
  const ready = planCatalogCall('catalogExport', {
    module: 'billing',
    uploadId: '11111111-1111-4111-8111-111111111111',
    proposed: { name: 'Billing' },
    exportedAt: '2026-12-01T12:00:00.000Z',
    itemId: 'item_1',
    userEmail: 'evil@x',
    source: { orgId: 'evil', projectId: 9, module: 'nope' },
  }, ctx());
  assert.equal(ready.ok && ready.kind, 'export');
  if (ready.ok && ready.kind === 'export') {
    assert.deepEqual(ready.exportPlan, {
      uploadId: '11111111-1111-4111-8111-111111111111',
      proposed: { name: 'Billing' },
      exportedAt: '2026-12-01T12:00:00.000Z',
      moduleName: 'billing',
      itemId: 'item_1',
    });
  }
  const copy = planCatalogCall('catalogCopy', { module: 'fresh', itemId: 'item_1', version: 3, userEmail: 'evil@x' }, ctx());
  assert.equal(copy.ok && copy.kind, 'copy');
  if (copy.ok && copy.kind === 'copy') {
    assert.deepEqual(copy.copyPlan, { itemId: 'item_1', moduleName: 'fresh', version: 3 });
  }
  const bad = planCatalogCall('catalogExport', { module: 'nope' }, ctx());
  assert.equal(bad.ok, false);
  const badUpload = planCatalogCall('catalogExport', { module: 'billing', uploadId: 'u' }, ctx());
  assert.equal(badUpload.ok, false);
  if (!badUpload.ok) assert.equal(badUpload.code, 'catalog.invalid_upload');
});

test('each catalog action builds the sites method, path and server identity', () => {
  const forged = { userEmail: 'evil@x', userName: 'Evil', orgId: 'evil', projectId: 1, source: { module: 'nope' } };
  const facets = planCatalogCall('catalogFacets', { action: 'catalogFacets', ...forged }, ctx());
  assert.deepEqual(facets, { ok: true, kind: 'call', call: { method: 'GET', path: '/catalog/facets' } });

  const exported = planCatalogCall('catalogExported', { module: 'billing', ...forged }, ctx());
  assert.deepEqual(exported, {
    ok: true, kind: 'call', call: { method: 'GET', path: '/catalog/mine?module=billing' },
  });

  const search = planCatalogCall('catalogSearch', {
    q: 'invoice', country: 'BR', includeOtherCountries: true, category: 'finance',
    language: 'pt', sort: 'recent', limit: 20, cursor: 'c 1', lang: 'en', ...forged,
  }, ctx());
  assert.equal(search.ok && search.kind, 'call');
  if (search.ok && search.kind === 'call') {
    assert.equal(search.call.method, 'GET');
    assert.equal(search.call.body, undefined);
    const url = new URL(`http://sites.local${search.call.path}`);
    assert.equal(url.pathname, '/catalog/items');
    assert.equal(url.searchParams.get('q'), 'invoice');
    assert.equal(url.searchParams.get('country'), 'BR');
    assert.equal(url.searchParams.get('includeOtherCountries'), 'true');
    assert.equal(url.searchParams.get('category'), 'finance');
    assert.equal(url.searchParams.get('language'), 'pt');
    assert.equal(url.searchParams.get('sort'), 'recent');
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(url.searchParams.get('cursor'), 'c 1');
    assert.equal(url.searchParams.get('lang'), 'en');
    assert.equal(url.searchParams.get('userEmail'), null);
    assert.equal(url.searchParams.get('orgId'), null);
  }

  const item = planCatalogCall('catalogItem', { itemId: 'item_1', lang: 'pt', ...forged }, ctx());
  assert.deepEqual(item, { ok: true, kind: 'call', call: { method: 'GET', path: '/catalog/items/item_1?lang=pt' } });

  const star = planCatalogCall('catalogStar', { itemId: 'item_1', stars: 4, ...forged }, ctx({ caller: caller({ name: '  ' }) }));
  assert.deepEqual(star, {
    ok: true,
    kind: 'call',
    call: { method: 'PUT', path: '/catalog/items/item_1/stars', body: { userEmail: EMAIL, stars: 4 } },
  });

  const comment = planCatalogCall('catalogComment', { itemId: 'item_1', text: ' hello ', language: 'en', ...forged }, ctx({ caller: caller({ name: 'Ana Lucia' }) }));
  assert.deepEqual(comment, {
    ok: true,
    kind: 'call',
    call: {
      method: 'POST',
      path: '/catalog/items/item_1/comments',
      body: { userEmail: EMAIL, userName: 'Ana Lucia', text: 'hello', language: 'en' },
    },
  });

  const report = planCatalogCall('catalogReport', {
    targetType: 'comment', targetId: 'cmt_1', reason: 'spam', text: 'because', ...forged,
  }, ctx());
  assert.deepEqual(report, {
    ok: true,
    kind: 'call',
    call: {
      method: 'POST',
      path: '/catalog/reports',
      body: { userEmail: EMAIL, targetType: 'comment', targetId: 'cmt_1', reason: 'spam', text: 'because' },
    },
  });
});

test('a project module is a directory l4/<name> and the name is one safe segment', () => {
  const root = mkdtempSync(join(tmpdir(), 'cbe-catalog-modules-'));
  const prev = process.env.CBE_PROJECTS_DIR;
  const projectId = nextProjectId;
  nextProjectId += 1;
  process.env.CBE_PROJECTS_DIR = root;
  mkdirSync(join(root, `mls-${projectId}`, 'l4', 'billing'), { recursive: true });
  writeFileSync(join(root, `mls-${projectId}`, 'l4', 'notadir'), 'x');
  try {
    assert.equal(projectModuleDirExists(projectId, 'billing'), true);
    assert.equal(projectModuleDirExists(projectId, 'missing'), false);
    assert.equal(projectModuleDirExists(projectId, 'notadir'), false);
    assert.equal(projectModuleDirExists(projectId, '../billing'), false);
    assert.equal(projectModuleDirExists(projectId, 'billing/extra'), false);
  } finally {
    if (prev === undefined) delete process.env.CBE_PROJECTS_DIR;
    else process.env.CBE_PROJECTS_DIR = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test('callCatalog uses the project credential, drops browser identity, and hides the token', async () => {
  await withProject(SENTINEL, async (projectId) => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const { result, logs } = await capture(() => callCatalog('catalogComment', {
      itemId: 'item_1',
      text: 'hello',
      userEmail: 'evil@x',
      userName: 'Evil',
      orgId: 'evil',
      projectId: 9,
      source: { orgId: 'evil', projectId: 9, module: 'nope' },
    }, {
      projectId,
      caller: caller({ name: 'Ana Lucia' }),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
    }, async (input, init) => {
      seen = { url: String(input), init };
      return new Response(JSON.stringify({
        statusCode: 201,
        id: 'c1',
        token: SENTINEL,
        authorization: `Bearer ${SENTINEL}`,
        url: 'https://bucket.example/secret',
        note: `kept ${SENTINEL} end`,
      }), { status: 201 });
    }));
    assert.equal(result.statusCode, 201);
    assert.deepEqual(result.body, { statusCode: 201, id: 'c1', note: 'kept  end' });
    assert.equal(seen?.url, 'http://127.0.0.1:9/catalog/items/item_1/comments');
    assert.equal(seen?.init?.method, 'POST');
    assert.equal(seen?.init?.redirect, 'manual');
    const headers = seen?.init?.headers as Record<string, string>;
    assert.deepEqual(headers, {
      Accept: 'application/json',
      Authorization: `Bearer ${SENTINEL}`,
      'Content-Type': 'application/json',
    });
    assert.deepEqual(JSON.parse(String(seen?.init?.body)), {
      userEmail: EMAIL, userName: 'Ana Lucia', text: 'hello',
    });
    assertNoSecret(JSON.stringify(result));
    assertNoSecret(logs.join('\n'));
  });
});

test('callCatalog returns 503 without configuration and does not fetch', async () => {
  await withProject(null, async (projectId) => {
    let fetches = 0;
    const { result, logs } = await capture(() => callCatalog('catalogFacets', {}, {
      projectId,
      caller: caller(),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
    }, async () => {
      fetches += 1;
      return new Response('{}', { status: 200 });
    }));
    assert.equal(fetches, 0);
    assert.deepEqual(result.body, {
      statusCode: 503, code: 'catalog.not_configured', msg: 'The catalog is not configured',
    });
    assertNoSecret(logs.join('\n'));
  });
});

test('callCatalog returns 403 from the project file organization before fetching', async () => {
  await withProject(SENTINEL, async (projectId) => {
    let fetches = 0;
    const result = await callCatalog('catalogFacets', { orgId: ORG }, {
      projectId,
      caller: caller({ orgId: 'org_other' }),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
    }, async () => {
      fetches += 1;
      return new Response('{}', { status: 200 });
    });
    assert.equal(fetches, 0);
    assert.equal(result.statusCode, 403);
    assert.equal(result.body.code, 'catalog.forbidden_organization');
  });
});

test('sites down, timeout and a sites 4xx keep the token out of the response and the log', async () => {
  await withProject(SENTINEL, async (projectId) => {
    const env = { CATALOG_URL: 'http://127.0.0.1:9', CBE_CATALOG_TIMEOUT_MS: '30' };
    const down = await capture(() => callCatalog('catalogFacets', {}, {
      projectId, caller: caller(), env,
    }, async () => {
      throw new Error(`connect ECONNREFUSED ${SENTINEL}`);
    }));
    assert.equal(down.result.statusCode, 503);
    assert.equal(down.result.body.code, 'catalog.transport_unavailable');
    assert.match(down.logs.join('\n'), /ECONNREFUSED/);
    assertNoSecret(JSON.stringify(down.result) + down.logs.join('\n'));

    const timed = await capture(() => callCatalog('catalogFacets', {}, {
      projectId, caller: caller(), env,
    }, (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })));
    assert.equal(timed.result.body.code, 'catalog.transport_unavailable');
    assert.match(timed.logs.join('\n'), /catalog timed out/);
    assertNoSecret(timed.logs.join('\n'));

    const refused = await capture(() => callCatalog('catalogStar', { itemId: 'item_1', stars: 5 }, {
      projectId, caller: caller(), env,
    }, async () => new Response(JSON.stringify({
      statusCode: 403,
      code: 'CATALOG_STAR_REQUIRES_COPY',
      error: `Only a copied item can be starred at https://bucket.example/x ${SENTINEL}`,
    }), { status: 403 })));
    assert.equal(refused.result.statusCode, 403);
    assert.equal(refused.result.body.code, 'CATALOG_STAR_REQUIRES_COPY');
    assert.equal(refused.result.body.error, 'Only a copied item can be starred at [redacted] ');
    assert.equal(refused.result.body.msg, refused.result.body.error);
    assertNoSecret(JSON.stringify(refused.result) + refused.logs.join('\n'));
  });
});

test('the project credential is read on every action: a token changed between two calls is the one used', async () => {
  await withProject('cct_FIRST', async (projectId) => {
    const file = join(process.env.CBE_PROJECT_FILES_DIR as string, `${projectId}.json`);
    const seen: string[] = [];
    const call = () => callCatalog('catalogFacets', {}, {
      projectId, caller: caller(), env: { CATALOG_URL: 'http://127.0.0.1:9' },
    }, async (_input, init) => {
      seen.push((init?.headers as Record<string, string>).Authorization);
      return new Response('{}', { status: 200 });
    });
    await call();
    writeFileSync(file, JSON.stringify(projectFile(projectId, 'cct_SECOND')));
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    await call();
    assert.deepEqual(seen, ['Bearer cct_FIRST', 'Bearer cct_SECOND']);
  });
});

test('a sites 401 means the project credential was refused: 503, never a login problem', async () => {
  await withProject(SENTINEL, async (projectId) => {
    const { result, logs } = await capture(() => callCatalog('catalogFacets', {}, {
      projectId, caller: caller(), env: { CATALOG_URL: 'http://127.0.0.1:9' },
    }, async () => new Response(JSON.stringify({ error: 'Invalid or expired token' }), { status: 401 })));
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.code, 'catalog.credential_rejected');
    assertNoSecret(JSON.stringify(result) + logs.join('\n'));
  });
});

test('POST /exec sends the nine catalog actions through the session hook', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cbe-catalog-route-'));
  const projectId = nextProjectId;
  nextProjectId += 1;
  writeFileSync(join(root, `${projectId}.json`), JSON.stringify(projectFile(projectId, SENTINEL)));
  const prevProject = process.env.COLLAB_PROJECT_ID;
  const prevFiles = process.env.CBE_PROJECT_FILES_DIR;
  process.env.COLLAB_PROJECT_ID = String(projectId);
  process.env.CBE_PROJECT_FILES_DIR = root;
  const origEmail = sessionHooks.emailOf;
  const origFetch = globalThis.fetch;
  const logs: string[] = [];
  const origInfo = console.info;
  console.info = ((...args: unknown[]) => { logs.push(args.map(String).join(' ')); }) as typeof console.info;
  let outboundAuth = '';
  globalThis.fetch = (async (_input, init) => {
    outboundAuth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '');
    return new Response(JSON.stringify({ statusCode: 200, facets: ['finance'] }), { status: 200 });
  }) as typeof fetch;
  const app = Fastify();
  registerCbeRoutes(app);
  try {
    sessionHooks.emailOf = async () => undefined;
    const anonymous = await app.inject({
      method: 'POST', url: '/exec', payload: { action: 'catalogFacets' },
    });
    assert.equal(anonymous.statusCode, 401);
    assert.equal(anonymous.json().code, 'catalog.unauthorized');

    const unknown = await app.inject({
      method: 'POST', url: '/exec', payload: { action: 'catalogNope' },
    });
    assert.equal(unknown.statusCode, 400);
    assert.equal(unknown.json().code, 'catalog.invalid_action');
    assert.equal(String(unknown.json().msg).includes('not handled'), false);

    const untouched = await app.inject({
      method: 'POST', url: '/exec', payload: { action: 'notACatalogAction' },
    });
    assert.equal(String(untouched.json().msg).includes('not handled'), true);

    sessionHooks.emailOf = async () => EMAIL;
    const unfinished = await app.inject({
      method: 'POST', url: '/exec', payload: { action: 'catalogExport', module: 'nope' },
    });
    assert.equal(unfinished.statusCode, 400);
    assert.equal(unfinished.json().code, 'catalog.invalid_module');
    const ok = await app.inject({
      method: 'POST',
      url: '/exec',
      headers: { authorization: `Bearer ${BROWSER_TOKEN}` },
      payload: { action: 'catalogFacets', userEmail: 'evil@x', orgId: 'evil' },
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.match(String(ok.headers['content-type']), /application\/json/);
    assert.deepEqual(ok.json(), { statusCode: 200, facets: ['finance'] });
    assert.equal(outboundAuth, `Bearer ${SENTINEL}`);
    assertNoSecret(JSON.stringify(ok.json()));
    assert.equal(logs.some((line) => line.includes('routes registered') && line.includes('catalogExport') && line.includes('catalogReport')), true);
  } finally {
    sessionHooks.emailOf = origEmail;
    globalThis.fetch = origFetch;
    console.info = origInfo;
    if (prevProject === undefined) delete process.env.COLLAB_PROJECT_ID;
    else process.env.COLLAB_PROJECT_ID = prevProject;
    if (prevFiles === undefined) delete process.env.CBE_PROJECT_FILES_DIR;
    else process.env.CBE_PROJECT_FILES_DIR = prevFiles;
    rmSync(root, { recursive: true, force: true });
    await app.close();
  }
});

const UPLOAD_ID = '11111111-1111-4111-8111-111111111111';
const EXPORT_AT = '2026-12-01T12:00:00.000Z';
const BUCKET = 'http://bucket.example/pkg?sig=1';

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function uploadDirOf(base: string, projectId: number): string {
  return join(base, '.cbe-uploads', String(projectId), 'draft-ana', UPLOAD_ID);
}

function plantPackage(base: string, projectId: number, bytes: Buffer): void {
  const text = bytes.toString('base64');
  const partChars = 3 * 1024 * 1024;
  const total = Math.max(1, Math.ceil(text.length / partChars));
  for (let index = 0; index < total; index += 1) {
    const stored = storePart(base, projectId, 'draft-ana', {
      uploadId: UPLOAD_ID,
      index,
      total,
      data: text.slice(index * partChars, (index + 1) * partChars),
    });
    assert.equal(stored.ok, true);
  }
}

function exportBody(): Record<string, unknown> {
  return {
    module: 'billing',
    uploadId: UPLOAD_ID,
    proposed: { name: 'Billing' },
    exportedAt: EXPORT_AT,
    itemId: 'item_1',
    userEmail: 'evil@x',
    userName: 'Evil',
    orgId: 'evil',
    projectId: 9,
    source: { orgId: 'evil', projectId: 9, module: 'nope' },
  };
}

/** Sites refuses an export whose source.projectId is not the token's project id as text. */
function sitesRefuseExport(request: Record<string, unknown>, projectId: number): Response | null {
  const source = request.source;
  const pid = source && typeof source === 'object' && !Array.isArray(source)
    ? (source as Record<string, unknown>).projectId
    : undefined;
  if (typeof pid !== 'string' || pid !== String(projectId)) {
    return new Response(JSON.stringify({
      statusCode: 403,
      code: 'CATALOG_IDENTITY_MISMATCH',
      error: 'projectId does not match the project token',
    }), { status: 403 });
  }
  return null;
}

/** Sites accepts a copy version only as a positive integer, and only when the browser sent one. */
function sitesRefuseCopyVersion(body: string): Response | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return new Response(JSON.stringify({
      statusCode: 400, code: 'catalog.invalid_body', error: 'version must be a positive integer',
    }), { status: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const version = (parsed as Record<string, unknown>).version;
  if (version === undefined) return null;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return new Response(JSON.stringify({
      statusCode: 400, code: 'catalog.invalid_body', error: 'version must be a positive integer',
    }), { status: 400 });
  }
  return null;
}

function packageOptions(projectId: number, base: string) {
  return {
    projectId,
    caller: caller({ name: 'Ana Lucia' }),
    env: { CATALOG_URL: 'http://127.0.0.1:9' },
    moduleExists: (moduleName: string) => moduleName === 'billing',
    uploads: { base, scope: 'draft-ana' },
  };
}

test('catalogExport sends a 10 MB zip with the server source and deletes the parts', async () => {
  const bytes = Buffer.alloc(CBE_CATALOG_PACKAGE_MAX_BYTES, 1);
  await withProject(SENTINEL, async (projectId) => {
    const base = mkdtempSync(join(tmpdir(), 'cbe-catalog-zip-'));
    plantPackage(base, projectId, bytes);
    const dir = uploadDirOf(base, projectId);
    try {
      let seen: { request: Record<string, unknown>; size: number; auth: string } | undefined;
      const { result, logs } = await capture(() => callCatalog('catalogExport', exportBody(), packageOptions(projectId, base), async (_input, init) => {
        const form = init?.body;
        assert.ok(form instanceof FormData);
        const file = form.get('file');
        assert.ok(file instanceof Blob);
        const request = JSON.parse(String(form.get('request'))) as Record<string, unknown>;
        const refused = sitesRefuseExport(request, projectId);
        if (refused) return refused;
        seen = {
          request,
          size: file.size,
          auth: String((init?.headers as Record<string, string>).Authorization),
        };
        assert.equal((init?.headers as Record<string, string>)['Content-Type'], undefined);
        return new Response(JSON.stringify({
          statusCode: 201,
          requestId: 'r1',
          url: 'https://bucket.example/out',
          token: SENTINEL,
        }), { status: 201 });
      }));
      assert.equal(seen?.size, CBE_CATALOG_PACKAGE_MAX_BYTES);
      assert.equal(seen?.auth, `Bearer ${SENTINEL}`);
      assert.deepEqual(seen?.request, {
        userEmail: EMAIL,
        userName: 'Ana Lucia',
        exportedAt: EXPORT_AT,
        source: { orgId: ORG, projectId: String(projectId), module: 'billing' },
        proposed: { name: 'Billing' },
        itemId: 'item_1',
      });
      assert.equal(result.statusCode, 201);
      assert.equal(result.body.requestId, 'r1');
      assert.equal(result.body.url, undefined);
      assert.equal(result.body.token, undefined);
      assert.equal(existsSync(dir), false);
      assertNoSecret(JSON.stringify(result) + logs.join('\n'));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

test('catalogExport rejects 10 MB + 1 byte and deletes the parts without calling sites', async () => {
  const bytes = Buffer.alloc(CBE_CATALOG_PACKAGE_MAX_BYTES + 1, 1);
  await withProject(SENTINEL, async (projectId) => {
    const base = mkdtempSync(join(tmpdir(), 'cbe-catalog-zip-'));
    plantPackage(base, projectId, bytes);
    const dir = uploadDirOf(base, projectId);
    try {
      let fetches = 0;
      const { result, logs } = await capture(() => callCatalog('catalogExport', exportBody(), packageOptions(projectId, base), async () => {
        fetches += 1;
        return new Response('{}', { status: 201 });
      }));
      assert.equal(fetches, 0);
      assert.equal(result.statusCode, 413);
      assert.equal(result.body.code, 'catalog.package_too_large');
      assert.equal(existsSync(dir), false);
      assertNoSecret(JSON.stringify(result) + logs.join('\n'));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

test('catalogExport deletes the parts when sites fails, and an unknown or expired upload is 400', async () => {
  const bytes = Buffer.from('zip');
  await withProject(SENTINEL, async (projectId) => {
    const base = mkdtempSync(join(tmpdir(), 'cbe-catalog-zip-'));
    const dir = uploadDirOf(base, projectId);
    try {
      plantPackage(base, projectId, bytes);
      const failed = await callCatalog('catalogExport', exportBody(), packageOptions(projectId, base), async () => new Response('down', { status: 500 }));
      assert.equal(failed.statusCode, 503);
      assert.equal(failed.body.code, 'catalog.transport_unavailable');
      assert.equal(existsSync(dir), false);

      const unknown = await callCatalog('catalogExport', exportBody(), packageOptions(projectId, base), async () => new Response('{}', { status: 201 }));
      assert.equal(unknown.statusCode, 400);
      assert.equal(unknown.body.code, 'catalog.invalid_upload');
      assert.match(String(unknown.body.msg), /unknown/);

      plantPackage(base, projectId, bytes);
      const old = new Date(Date.now() - UPLOAD_TTL_MS - 5_000);
      for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
      const expired = await callCatalog('catalogExport', exportBody(), packageOptions(projectId, base), async () => new Response('{}', { status: 201 }));
      assert.equal(expired.statusCode, 400);
      assert.match(String(expired.body.msg), /expired/);
      assert.equal(existsSync(dir), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

test('catalogCopy returns a 10 MB package and keeps the bucket address off the response', async () => {
  const bytes = Buffer.alloc(CBE_CATALOG_PACKAGE_MAX_BYTES, 2);
  const hash = sha256(bytes);
  await withProject(SENTINEL, async (projectId) => {
    let bucketAuth: string | undefined;
    const { result, logs } = await capture(() => callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1', version: 4, userEmail: 'evil@x', source: { module: 'nope' },
    }, {
      projectId,
      caller: caller({ name: 'Ana Lucia' }),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName) => moduleName === 'billing',
    }, async (input, init) => {
      const url = String(input);
      if (url.endsWith('/download')) {
        const refused = sitesRefuseCopyVersion(String(init?.body));
        if (refused) return refused;
        assert.deepEqual(JSON.parse(String(init?.body)), { userEmail: EMAIL, userName: 'Ana Lucia', version: 4 });
        assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${SENTINEL}`);
        return new Response(JSON.stringify({
          url: BUCKET,
          expiresInSeconds: 300,
          version: 4,
          sha256: hash,
          sizeBytes: bytes.length,
          firstCopyOfProject: true,
          token: SENTINEL,
        }), { status: 200 });
      }
      bucketAuth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      assert.equal(url, BUCKET);
      return new Response(bytes, { status: 200 });
    }));
    assert.equal(bucketAuth, undefined);
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.encoding, 'base64');
    assert.equal(result.body.sha256, hash);
    assert.equal(result.body.sizeBytes, CBE_CATALOG_PACKAGE_MAX_BYTES);
    assert.equal(result.body.firstCopyOfProject, true);
    assert.equal(result.body.version, 4);
    assert.equal(typeof result.body.version, 'number');
    assert.equal(result.body.url, undefined);
    const decoded = Buffer.from(String(result.body.data), 'base64');
    assert.equal(decoded.length, bytes.length);
    assert.equal(sha256(decoded), hash);
    assertNoSecret(JSON.stringify(result) + logs.join('\n'));
  });
});

test('catalogCopy rejects 10 MB + 1 byte from the bucket', async () => {
  const bytes = Buffer.alloc(CBE_CATALOG_PACKAGE_MAX_BYTES + 1, 3);
  await withProject(SENTINEL, async (projectId) => {
    const { result, logs } = await capture(() => callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1',
    }, {
      projectId,
      caller: caller(),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName) => moduleName === 'billing',
    }, async (input, init) => {
      if (String(input).endsWith('/download')) {
        const refused = sitesRefuseCopyVersion(String(init?.body));
        if (refused) return refused;
        return new Response(JSON.stringify({
          url: BUCKET, version: 1, sha256: sha256(bytes), sizeBytes: bytes.length, firstCopyOfProject: false,
        }), { status: 200 });
      }
      return new Response(bytes, { status: 200 });
    }));
    assert.equal(result.statusCode, 413);
    assert.equal(result.body.code, 'catalog.package_too_large');
    assert.equal(result.body.data, undefined);
    assertNoSecret(JSON.stringify(result) + logs.join('\n'));
  });
});

test('an expired package download is 502 with the reason and without the bucket address', async () => {
  await withProject(SENTINEL, async (projectId) => {
    const { result, logs } = await capture(() => callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1',
    }, {
      projectId,
      caller: caller(),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName) => moduleName === 'billing',
    }, async (input, init) => {
      if (String(input).endsWith('/download')) {
        const refused = sitesRefuseCopyVersion(String(init?.body));
        if (refused) return refused;
        return new Response(JSON.stringify({
          url: BUCKET, version: 1, sha256: 'a'.repeat(64), sizeBytes: 1, firstCopyOfProject: false,
        }), { status: 200 });
      }
      return new Response(`The download link expired at ${BUCKET} ${SENTINEL}`, { status: 403 });
    }));
    assert.equal(result.statusCode, 502);
    assert.equal(result.body.code, 'catalog.package_unavailable');
    assert.match(String(result.body.msg), /expired/);
    assert.equal(result.body.data, undefined);
    assertNoSecret(JSON.stringify(result) + logs.join('\n'));
  });
});

test('catalogCopy refuses a package whose sha256 does not match', async () => {
  const bytes = Buffer.from('not-the-hash');
  await withProject(SENTINEL, async (projectId) => {
    const { result, logs } = await capture(() => callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1',
    }, {
      projectId,
      caller: caller(),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName) => moduleName === 'billing',
    }, async (input, init) => {
      if (String(input).endsWith('/download')) {
        const refused = sitesRefuseCopyVersion(String(init?.body));
        if (refused) return refused;
        return new Response(JSON.stringify({
          url: BUCKET, version: 1, sha256: 'ab'.repeat(32), sizeBytes: bytes.length, firstCopyOfProject: false,
        }), { status: 200 });
      }
      return new Response(bytes, { status: 200 });
    }));
    assert.equal(result.statusCode, 502);
    assert.equal(result.body.code, 'catalog.package_unavailable');
    assert.match(String(result.body.msg), /hash/);
    assert.equal(result.body.data, undefined);
    assertNoSecret(JSON.stringify(result) + logs.join('\n'));
  });
});

test('catalog copy version and comment length match the sites contract', async () => {
  const textVersion = planCatalogCall('catalogCopy', { module: 'fresh', itemId: 'item_1', version: '4' }, ctx());
  assert.equal(textVersion.ok, false);
  if (!textVersion.ok) {
    assert.equal(textVersion.statusCode, 400);
    assert.equal(textVersion.code, 'catalog.invalid_body');
    assert.equal(textVersion.msg, 'version must be a positive integer');
  }
  const omitted = planCatalogCall('catalogCopy', { module: 'fresh', itemId: 'item_1' }, ctx());
  assert.equal(omitted.ok && omitted.kind, 'copy');
  if (omitted.ok && omitted.kind === 'copy') assert.equal(omitted.copyPlan.version, undefined);

  const fits = planCatalogCall('catalogComment', { itemId: 'item_1', text: 'a'.repeat(2000) }, ctx());
  assert.equal(fits.ok && fits.kind, 'call');
  if (fits.ok && fits.kind === 'call') assert.equal((fits.call.body as { text: string }).text.length, 2000);
  const over = planCatalogCall('catalogComment', { itemId: 'item_1', text: 'a'.repeat(2001) }, ctx());
  assert.equal(over.ok, false);
  if (!over.ok) {
    assert.equal(over.statusCode, 400);
    assert.equal(over.code, 'catalog.invalid_body');
  }

  await withProject(SENTINEL, async (projectId) => {
    let fetches = 0;
    const refused = await callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1', version: '4',
    }, {
      projectId,
      caller: caller(),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName) => moduleName === 'billing',
    }, async () => {
      fetches += 1;
      return new Response('{}', { status: 200 });
    });
    assert.equal(fetches, 0);
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.body.code, 'catalog.invalid_body');
    assert.equal(refused.body.msg, 'version must be a positive integer');

    const bytes = Buffer.from('pkg');
    const hash = sha256(bytes);
    const options = {
      projectId,
      caller: caller({ name: 'Ana Lucia' }),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName: string) => moduleName === 'billing',
    };
    const copied = await callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1',
    }, options, async (input, init) => {
      if (String(input).endsWith('/download')) {
        const rejected = sitesRefuseCopyVersion(String(init?.body));
        if (rejected) return rejected;
        assert.deepEqual(JSON.parse(String(init?.body)), { userEmail: EMAIL, userName: 'Ana Lucia' });
        return new Response(JSON.stringify({
          url: BUCKET, version: 2, sha256: hash, sizeBytes: bytes.length, firstCopyOfProject: false,
        }), { status: 200 });
      }
      return new Response(bytes, { status: 200 });
    });
    assert.equal(copied.statusCode, 200);
    assert.equal(copied.body.version, 2);
    assert.equal(typeof copied.body.version, 'number');

    const { result: textFromSites, logs } = await capture(() => callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1', version: 2,
    }, options, async (input, init) => {
      const rejected = sitesRefuseCopyVersion(String(init?.body));
      if (rejected) return rejected;
      if (String(input).endsWith('/download')) {
        return new Response(JSON.stringify({
          url: BUCKET, version: '2', sha256: hash, sizeBytes: bytes.length, firstCopyOfProject: false,
        }), { status: 200 });
      }
      return new Response(bytes, { status: 200 });
    }));
    assert.equal(textFromSites.statusCode, 502);
    assert.equal(textFromSites.body.code, 'catalog.package_unavailable');
    assert.equal(textFromSites.body.msg, 'The catalog download is incomplete');
    assert.equal(textFromSites.body.data, undefined);
    assertNoSecret(logs.join('\n'));
  });
});

test('catalogCopy takes a new module name and refuses one that already exists', async () => {
  const fresh = planCatalogCall('catalogCopy', { module: 'fresh', itemId: 'item_1' }, ctx());
  assert.equal(fresh.ok && fresh.kind, 'copy');
  if (fresh.ok && fresh.kind === 'copy') assert.equal(fresh.copyPlan.moduleName, 'fresh');

  const exists = planCatalogCall('catalogCopy', { module: 'billing', itemId: 'item_1' }, ctx());
  assert.equal(exists.ok, false);
  if (!exists.ok) {
    assert.equal(exists.statusCode, 409);
    assert.equal(exists.code, 'catalog.module_exists');
    assert.equal(exists.msg, 'The module already exists in this project');
  }

  for (const module of ['../x', 'a/b', '', 9]) {
    const bad = planCatalogCall('catalogCopy', { module, itemId: 'item_1' }, ctx());
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.code, 'catalog.invalid_module');
    }
  }

  const missingExport = planCatalogCall('catalogExport', { module: 'fresh' }, ctx());
  assert.equal(missingExport.ok, false);
  if (!missingExport.ok) assert.equal(missingExport.code, 'catalog.invalid_module');
  const missingExported = planCatalogCall('catalogExported', { module: 'fresh' }, ctx());
  assert.equal(missingExported.ok, false);
  if (!missingExported.ok) assert.equal(missingExported.code, 'catalog.invalid_module');
  const okExported = planCatalogCall('catalogExported', { module: 'billing' }, ctx());
  assert.equal(okExported.ok, true);

  await withProject(SENTINEL, async (projectId) => {
    let fetches = 0;
    const options = {
      projectId,
      caller: caller({ name: 'Ana Lucia' }),
      env: { CATALOG_URL: 'http://127.0.0.1:9' },
      moduleExists: (moduleName: string) => moduleName === 'billing',
    };
    const refused = await callCatalog('catalogCopy', {
      module: 'billing', itemId: 'item_1',
    }, options, async () => {
      fetches += 1;
      return new Response('{}', { status: 200 });
    });
    assert.equal(fetches, 0);
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.body.code, 'catalog.module_exists');
    assert.equal(refused.body.msg, 'The module already exists in this project');

    const bytes = Buffer.from('pkg');
    const hash = sha256(bytes);
    const copied = await callCatalog('catalogCopy', {
      module: 'fresh', itemId: 'item_1',
    }, options, async (input, init) => {
      fetches += 1;
      if (String(input).endsWith('/download')) {
        const rejected = sitesRefuseCopyVersion(String(init?.body));
        if (rejected) return rejected;
        return new Response(JSON.stringify({
          url: BUCKET, version: 1, sha256: hash, sizeBytes: bytes.length, firstCopyOfProject: true,
        }), { status: 200 });
      }
      return new Response(bytes, { status: 200 });
    });
    assert.equal(copied.statusCode, 200);
    assert.equal(copied.body.encoding, 'base64');
    assert.equal(copied.body.sha256, hash);
    assert.equal(copied.body.version, 1);
  });
});
