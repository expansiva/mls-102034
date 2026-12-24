/// <mls fileReference="_102034_/l1/server/layer_1_external/transport/http/localTestSessionHttp.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import Fastify from 'fastify';
import { getLocalTestConfig, resetLocalTestConfigCache } from '/_102034_/l1/server/layer_1_external/config/localTestConfig.js';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { readLocalTestCookie } from '/_102034_/l1/server/layer_1_external/auth/localTestSession.js';
import { registerLocalTestSessionRoutes } from '/_102034_/l1/server/layer_1_external/transport/http/localTestSessionHttp.js';

const PROJECT = '109985';
const PORT = 9985;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const KEY = '0123456789abcdef0123456789abcdef';

const ENV_KEYS = ['LOCAL_TEST_SESSION_ENABLED', 'LOCAL_TEST_SESSIONS_FILE'] as const;

function persona(alias: 'responsavel' | 'membro'): {
  email: string;
  name: string;
  sub: string;
  personMdmId: string;
  cmUserId: string;
} {
  return {
    email: `${alias}.${PROJECT}@runtime.test`,
    name: alias,
    sub: `local-test:${PROJECT}:${alias}`,
    personMdmId: `mdm-${alias}`,
    cmUserId: `cm-${alias}`,
  };
}

function manifest(options?: { roleNames?: unknown; names?: { responsavel?: string; membro?: string }; semPapel?: boolean }) {
  const responsavel = persona('responsavel');
  const membro = persona('membro');
  if (options?.names?.responsavel) responsavel.name = options.names.responsavel;
  if (options?.names?.membro) membro.name = options.names.membro;
  return {
    schema: 1,
    scope: 'lima',
    projectId: PROJECT,
    organizationKey: 'org-bench',
    companyMdmId: 'company-bench',
    cmTarget: 'http://127.0.0.1:8180',
    cmOrgId: `runtime-test:${PROJECT}`,
    storagePrefix: 'desenv_',
    allowedOrigins: [ORIGIN, `http://localhost:${PORT}`],
    cookieKey: KEY,
    personas: { responsavel, membro, ...(options?.semPapel ? { semPapel: { ...persona('membro'), name: 'semPapel', personMdmId: 'mdm-semPapel', cmUserId: 'cm-semPapel', sub: `local-test:${PROJECT}:semPapel`, email: `semPapel.${PROJECT}@runtime.test` } } : {}) },
    ...(options?.roleNames ? { roleNames: options.roleNames } : {}),
  };
}

function installBench(root: string, mode: 'development' | 'production', options?: {
  modules?: unknown[];
  roleNames?: unknown;
  names?: { responsavel?: string; membro?: string };
  semPapel?: boolean;
}): string {
  mkdirSync(join(root, `mls-${PROJECT}`, 'l5'), { recursive: true });
  writeFileSync(join(root, `mls-${PROJECT}`, 'l5', 'project.json'), JSON.stringify({ appEnv: mode }));
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    defaultProjectId: PROJECT,
    projects: {
      [PROJECT]: { root: './client', type: 'client', modules: options?.modules ?? [] },
      '102029': { root: './fe', type: 'master frontend' },
      '102034': { root: './be', type: 'master backend' },
    },
  }));
  const file = join(root, 'bench.json');
  writeFileSync(file, JSON.stringify(manifest(options)));
  chmodSync(file, 0o600);
  return file;
}

async function app() {
  const server = Fastify({ logger: false });
  registerLocalTestSessionRoutes(server);
  return server;
}

test('selector routes hide themselves and refuse a mutation that is not same-origin', async () => {
  const savedCwd = process.cwd();
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  const root = mkdtempSync(join(tmpdir(), 'rt86-http-'));
  const server = await app();
  try {
    process.chdir(root);
    resetProjectsConfigCache();
    const file = installBench(root, 'development');
    delete process.env.LOCAL_TEST_SESSION_ENABLED;
    process.env.LOCAL_TEST_SESSIONS_FILE = file;
    resetLocalTestConfigCache();

    const hidden = await server.inject({ method: 'GET', url: '/__test/session', headers: { host: HOST } });
    assert.equal(hidden.statusCode, 404);

    process.env.LOCAL_TEST_SESSION_ENABLED = 'true';
    resetLocalTestConfigCache();
    const page = await server.inject({ method: 'GET', url: '/__test/session', headers: { host: HOST } });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Local test session/);
    assert.match(page.body, /Close other tabs of this origin before switching/);

    const remote = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: 'app.example:443' },
    });
    assert.equal(remote.statusCode, 404);

    const noOrigin = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, 'content-type': 'application/json' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(noOrigin.statusCode, 403);

    const otherOrigin = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, origin: 'http://127.0.0.1:1', 'content-type': 'application/json' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(otherOrigin.statusCode, 403);

    const forged = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json', email: 'other@runtime.test' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(forged.statusCode, 400);

    const query = await server.inject({
      method: 'POST',
      url: '/__test/session?persona=membro',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(query.statusCode, 400);

    const selected = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(selected.statusCode, 204);
    const setCookie = String(selected.headers['set-cookie']);
    assert.match(setCookie, new RegExp(`^collab_local_test_${PROJECT}=`));
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /Max-Age=28800/);
    assert.doesNotMatch(setCookie, /Domain=/);
    assert.doesNotMatch(setCookie, /Secure/);
    assert.doesNotMatch(setCookie, new RegExp(KEY));

    const cleared = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      payload: { persona: null },
    });
    assert.match(String(cleared.headers['set-cookie']), /Max-Age=0/);

    const productionProject = '109984';
    const productionPort = 9984;
    const productionHost = `127.0.0.1:${productionPort}`;
    mkdirSync(join(root, `mls-${productionProject}`, 'l5'), { recursive: true });
    writeFileSync(join(root, `mls-${productionProject}`, 'l5', 'project.json'), JSON.stringify({ appEnv: 'production' }));
    writeFileSync(join(root, 'config.json'), JSON.stringify({
      defaultProjectId: productionProject,
      projects: {
        [productionProject]: { root: './client', type: 'client', modules: [] },
        '102029': { root: './fe', type: 'master frontend' },
        '102034': { root: './be', type: 'master backend' },
      },
    }));
    const productionManifest = manifest();
    productionManifest.projectId = productionProject;
    productionManifest.cmOrgId = `runtime-test:${productionProject}`;
    productionManifest.allowedOrigins = [`http://${productionHost}`, `http://localhost:${productionPort}`];
    productionManifest.personas = {
      responsavel: { ...persona('responsavel'), email: `responsavel.${productionProject}@runtime.test`, sub: `local-test:${productionProject}:responsavel` },
      membro: { ...persona('membro'), email: `membro.${productionProject}@runtime.test`, sub: `local-test:${productionProject}:membro` },
    };
    writeFileSync(file, JSON.stringify(productionManifest));
    chmodSync(file, 0o600);
    resetProjectsConfigCache();
    resetLocalTestConfigCache();
    const production = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: productionHost },
    });
    assert.equal(production.statusCode, 404);
  } finally {
    await server.close();
    process.chdir(savedCwd);
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetProjectsConfigCache();
    resetLocalTestConfigCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the selector clears only the cm cache and does not post when that clear fails', async () => {
  const savedCwd = process.cwd();
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  const root = mkdtempSync(join(tmpdir(), 'rt86-selector-'));
  const server = await app();
  try {
    process.chdir(root);
    resetProjectsConfigCache();
    process.env.LOCAL_TEST_SESSION_ENABLED = 'true';
    process.env.LOCAL_TEST_SESSIONS_FILE = installBench(root, 'development');
    resetLocalTestConfigCache();
    const page = await server.inject({ method: 'GET', url: '/__test/session', headers: { host: HOST } });
    const source = page.body.match(/<script>([\s\S]*)<\/script>/u)?.[1];
    assert.ok(source);

    async function run(kind: 'ok' | 'blocked' | 'error') {
      const posts: string[] = [];
      const removed: string[] = [];
      const storage = new Map<string, string>([
        ['serviceCollabMessages', 'stale'],
        ['collabMessages_userId', 'stale'],
        ['unrelated', 'keep'],
      ]);
      const assigned: string[] = [];
      const elements = new Map<string, { textContent: string; click?: () => Promise<void> }>();
      const document = {
        getElementById(id: string) {
          let element = elements.get(id);
          if (!element) {
            element = { textContent: '' };
            elements.set(id, element);
          }
          return {
            set textContent(value: string) { element!.textContent = value; },
            get textContent() { return element!.textContent; },
            addEventListener(_type: string, fn: () => Promise<void>) { element!.click = fn; },
          };
        },
      };
      const indexedDB = {
        deleteDatabase(name: string) {
          assert.equal(name, 'msgDB');
          const request: { onblocked?: () => void; onerror?: () => void; onsuccess?: () => void } = {};
          queueMicrotask(() => {
            if (kind === 'blocked') request.onblocked?.();
            else if (kind === 'error') request.onerror?.();
            else request.onsuccess?.();
          });
          return request;
        },
      };
      const localStorage = {
        removeItem(name: string) {
          removed.push(name);
          storage.delete(name);
        },
      };
      const context = vm.createContext({
        document,
        indexedDB,
        localStorage,
        fetch: async (_url: string, init: { body: string }) => {
          posts.push(init.body);
          return { ok: true };
        },
        location: { assign(url: string) { assigned.push(url); } },
        JSON,
        Promise,
        setTimeout,
        clearTimeout,
        Error,
      });
      vm.runInContext(source!, context);
      await elements.get(kind === 'ok' ? 'pick-membro' : 'pick-responsavel')?.click?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { posts, removed, storage, assigned, error: elements.get('error')?.textContent ?? '' };
    }

    const blocked = await run('blocked');
    assert.deepEqual(blocked.posts, []);
    assert.deepEqual(blocked.removed, []);
    assert.equal(blocked.assigned.length, 0);
    assert.match(blocked.error, /Close the other tabs/);

    const failed = await run('error');
    assert.deepEqual(failed.posts, []);
    assert.match(failed.error, /session was not changed/);

    const ok = await run('ok');
    assert.deepEqual(ok.removed, ['serviceCollabMessages', 'collabMessages_userId']);
    assert.equal(ok.storage.get('unrelated'), 'keep');
    assert.deepEqual(ok.posts, [JSON.stringify({ persona: 'membro' })]);
    assert.deepEqual(ok.assigned, ['/']);
  } finally {
    await server.close();
    process.chdir(savedCwd);
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetProjectsConfigCache();
    resetLocalTestConfigCache();
    rmSync(root, { recursive: true, force: true });
  }
});

const MODULES = [
  {
    moduleId: 'modA',
    basePath: '/modA',
    shellMode: 'spa',
    landings: [
      { actorId: 'actorA', route: '/modA/a' },
      { actorId: 'actorB', route: '/modA/b' },
    ],
  },
  {
    moduleId: 'modB',
    basePath: '/modB',
    shellMode: 'spa',
    navigation: [{ id: 'n', label: 'N', href: '/modB/n', actors: ['actorC'] }],
  },
];

const ROLE_NAMES = {
  modA: { title: 'Module A', actors: { actorA: 'Actor A', actorB: 'Actor B' } },
  modB: { title: 'Module B', actors: { actorC: 'Actor C' } },
};

const POST_HEADERS = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' };

interface PageNode {
  text: string;
  disabled: boolean;
  checked: boolean;
  value: string;
  selected: boolean;
  children: PageNode[];
  textContent: string;
  click?: () => Promise<void> | void;
  onchange?: () => void;
  appendChild: (child: PageNode) => void;
  addEventListener: (type: string, fn: () => void) => void;
}

function pageNode(): PageNode {
  const node = {
    text: '',
    disabled: false,
    checked: false,
    value: '',
    selected: false,
    children: [] as PageNode[],
    click: undefined as PageNode['click'],
    onchange: undefined as PageNode['onchange'],
  };
  return {
    get text() { return node.text; },
    set text(value: string) { node.text = value; },
    get disabled() { return node.disabled; },
    set disabled(value: boolean) { node.disabled = value; },
    get checked() { return node.checked; },
    set checked(value: boolean) { node.checked = value; },
    get value() { return node.value; },
    set value(value: string) { node.value = value; },
    get selected() { return node.selected; },
    set selected(value: boolean) { node.selected = value; },
    get children() { return node.children; },
    get textContent() { return node.text; },
    set textContent(value: string) {
      node.text = value;
      node.children = [];
    },
    appendChild(child: PageNode) { node.children.push(child); },
    addEventListener(type: string, fn: () => void) {
      if (type === 'click') node.click = fn;
      if (type === 'change') node.onchange = fn;
    },
    get click() { return node.click; },
    get onchange() { return node.onchange; },
  };
}

function pageDom() {
  const elements = new Map<string, PageNode>();
  function take(id: string): PageNode {
    let found = elements.get(id);
    if (!found) {
      found = pageNode();
      elements.set(id, found);
    }
    return found;
  }
  return {
    elements,
    document: { getElementById: take, createElement: () => pageNode() },
  };
}

function pageScript(body: string): string {
  const source = body.match(/<script>([\s\S]*)<\/script>/u)?.[1];
  assert.ok(source);
  return source;
}

async function boot(source: string, document: { getElementById: (id: string) => PageNode; createElement: () => PageNode }) {
  const posts: string[] = [];
  const assigned: string[] = [];
  vm.runInContext(source, vm.createContext({
    document,
    indexedDB: {
      deleteDatabase(name: string) {
        assert.equal(name, 'msgDB');
        const request: { onsuccess?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
    localStorage: { removeItem(_name: string) {} },
    fetch: async (_url: string, init: { body: string }) => {
      posts.push(init.body);
      return { ok: true };
    },
    location: { assign(url: string) { assigned.push(url); } },
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
    Error,
  }));
  return { posts, assigned };
}

async function click(node: PageNode | undefined) {
  await node?.click?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function cookiePair(setCookie: string): string {
  return String(setCookie).split(';')[0];
}

function opened(setCookie: string) {
  const pair = cookiePair(setCookie);
  const token = decodeURIComponent(pair.slice(pair.indexOf('=') + 1));
  const state = getLocalTestConfig();
  assert.equal(state.enabled, true);
  if (!state.enabled) return null;
  return readLocalTestCookie(token, state, HOST, '');
}

async function withBench(
  options: { modules?: unknown[]; roleNames?: unknown; names?: { responsavel?: string; membro?: string }; semPapel?: boolean },
  run: (server: Awaited<ReturnType<typeof app>>) => Promise<void>,
) {
  const savedCwd = process.cwd();
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  const root = mkdtempSync(join(tmpdir(), 'rt402-http-'));
  const server = await app();
  try {
    process.chdir(root);
    process.env.LOCAL_TEST_SESSION_ENABLED = 'true';
    process.env.LOCAL_TEST_SESSIONS_FILE = installBench(root, 'development', options);
    resetProjectsConfigCache();
    resetLocalTestConfigCache();
    await run(server);
  } finally {
    await server.close();
    process.chdir(savedCwd);
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetProjectsConfigCache();
    resetLocalTestConfigCache();
    rmSync(root, { recursive: true, force: true });
  }
}

test('a role post returns 204 and a cookie that opens only that role', async () => {
  await withBench({ modules: MODULES, roleNames: ROLE_NAMES, names: { responsavel: 'Ana', membro: 'Bruno' } }, async (server) => {
    const selected = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' },
    });
    assert.equal(selected.statusCode, 204);
    const persona = opened(String(selected.headers['set-cookie']));
    assert.equal(persona?.alias, 'responsavel');
    assert.equal(persona?.name, 'Ana');
    assert.deepEqual(persona?.role, { moduleId: 'modA', actorId: 'actorA' });
    assert.deepEqual(persona?.authorities, ['modA:actorA']);

    const alias = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'membro' },
    });
    assert.equal(alias.statusCode, 204);
    const byAlias = opened(String(alias.headers['set-cookie']));
    assert.equal(byAlias?.alias, 'membro');
    assert.equal(byAlias?.role, undefined);
    assert.deepEqual(byAlias?.authorities, []);
    const aliasPage = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, cookie: cookiePair(String(alias.headers['set-cookie'])) },
    });
    const aliasDom = pageDom();
    await boot(pageScript(aliasPage.body), aliasDom.document);
    assert.equal(aliasDom.elements.get('current')?.textContent, "Current session: all of this person's roles · Person 2 Bruno");

    const page = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, cookie: cookiePair(String(selected.headers['set-cookie'])) },
    });
    const dom = pageDom();
    const run = await boot(pageScript(page.body), dom.document);
    assert.equal(dom.elements.get('current')?.textContent, 'Current session: Module A · Actor A · Person 1 Ana');
    await click(dom.elements.get('pick-enter'));
    assert.deepEqual(run.posts, [JSON.stringify({ persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' })]);
    assert.deepEqual(run.assigned, ['/modA/a']);
  });
});

test('a role outside the release, the wrong module, semPapel and an extra key are rejected', async () => {
  await withBench({ modules: MODULES }, async (server) => {
    const cases = [
      { persona: 'responsavel', moduleId: 'modZ', actorId: 'actorZ' },
      { persona: 'responsavel', moduleId: 'modA', actorId: 'actorC' },
      { persona: 'semPapel', moduleId: 'modA', actorId: 'actorA' },
      { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA', extra: true },
    ];
    for (const payload of cases) {
      const response = await server.inject({
        method: 'POST',
        url: '/__test/session',
        headers: POST_HEADERS,
        payload,
      });
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }
  });
});

test('a disabled bench or a foreign host hides the page and the role post', async () => {
  await withBench({ modules: MODULES }, async (server) => {
    const role = { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' };
    const remoteGet = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: 'app.example:443' },
    });
    const remotePost = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: 'app.example:443', origin: 'http://app.example:443', 'content-type': 'application/json' },
      payload: role,
    });
    assert.equal(remoteGet.statusCode, 404);
    assert.equal(remotePost.statusCode, 404);

    delete process.env.LOCAL_TEST_SESSION_ENABLED;
    resetLocalTestConfigCache();
    const hiddenGet = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, 'accept-language': 'pt' },
    });
    const hiddenPost = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { ...POST_HEADERS, 'accept-language': 'es' },
      payload: role,
    });
    assert.equal(hiddenGet.statusCode, 404);
    assert.equal(hiddenGet.json().msg, 'Não encontrado');
    assert.equal(hiddenPost.statusCode, 404);
    assert.equal(hiddenPost.json().msg, 'No encontrado');
  });
});

test('switching the role on the same profile replaces the cookie', async () => {
  await withBench({ modules: MODULES, roleNames: ROLE_NAMES, names: { responsavel: 'Ana', membro: 'Bruno' } }, async (server) => {
    const first = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' },
    });
    const second = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'responsavel', moduleId: 'modA', actorId: 'actorB' },
    });
    assert.equal(second.statusCode, 204);
    assert.equal(cookiePair(String(first.headers['set-cookie'])).split('=')[0], cookiePair(String(second.headers['set-cookie'])).split('=')[0]);
    const persona = opened(String(second.headers['set-cookie']));
    assert.deepEqual(persona?.role, { moduleId: 'modA', actorId: 'actorB' });
    assert.deepEqual(persona?.authorities, ['modA:actorB']);
    const page = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, cookie: cookiePair(String(second.headers['set-cookie'])) },
    });
    const dom = pageDom();
    await boot(pageScript(page.body), dom.document);
    assert.equal(dom.elements.get('current')?.textContent, 'Current session: Module A · Actor B · Person 1 Ana');
  });
});

test('two cookies with the same role and different people both stay valid', async () => {
  await withBench({ modules: MODULES, roleNames: ROLE_NAMES, names: { responsavel: 'Ana', membro: 'Bruno' } }, async (server) => {
    const first = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' },
    });
    const second = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'membro', moduleId: 'modA', actorId: 'actorA' },
    });
    const responsavel = opened(String(first.headers['set-cookie']));
    const membro = opened(String(second.headers['set-cookie']));
    assert.equal(responsavel?.alias, 'responsavel');
    assert.equal(responsavel?.name, 'Ana');
    assert.deepEqual(responsavel?.authorities, ['modA:actorA']);
    assert.equal(membro?.alias, 'membro');
    assert.equal(membro?.name, 'Bruno');
    assert.deepEqual(membro?.authorities, ['modA:actorA']);

    for (const [cookie, sentence] of [
      [first, 'Current session: Module A · Actor A · Person 1 Ana'],
      [second, 'Current session: Module A · Actor A · Person 2 Bruno'],
    ] as const) {
      const page = await server.inject({
        method: 'GET',
        url: '/__test/session',
        headers: { host: HOST, cookie: cookiePair(String(cookie.headers['set-cookie'])) },
      });
      const dom = pageDom();
      await boot(pageScript(page.body), dom.document);
      assert.equal(dom.elements.get('current')?.textContent, sentence);
    }
  });
});

test('a name that closes a script tag stays in the json and is shown as text', async () => {
  const broken = '</script>';
  await withBench({
    modules: MODULES,
    roleNames: { modA: { title: `Mod${broken}A`, actors: { actorA: `Act${broken}A`, actorB: 'Actor B' } } },
    names: { responsavel: `N${broken}ame`, membro: 'Bruno' },
  }, async (server) => {
    const selected = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'responsavel', moduleId: 'modA', actorId: 'actorA' },
    });
    const page = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, cookie: cookiePair(String(selected.headers['set-cookie'])) },
    });
    assert.equal(page.body.match(/<\/script>/gu)?.length, 1);
    assert.equal(page.body.slice(0, page.body.lastIndexOf('</script>')).includes('</script>'), false);
    assert.match(page.body, /\\u003c\/script>/);
    const dom = pageDom();
    await boot(pageScript(page.body), dom.document);
    assert.equal(dom.elements.get('current')?.textContent, `Current session: Mod${broken}A · Act${broken}A · Person 1 N${broken}ame`);
    assert.equal(dom.elements.get('person-responsavel-name')?.textContent, `N${broken}ame`);
    assert.equal(dom.elements.get('pick-module')?.children[0]?.textContent, `Mod${broken}A`);
    assert.equal(dom.elements.get('pick-roles')?.children[0]?.children[1]?.textContent, `Act${broken}A`);
  });
});

test('a session that is not the member marks person 1, the one Enter uses', async () => {
  await withBench({ modules: MODULES, semPapel: true }, async (server) => {
    const selected = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'semPapel' },
    });
    assert.equal(selected.statusCode, 204);
    const page = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, cookie: cookiePair(String(selected.headers['set-cookie'])) },
    });
    const dom = pageDom();
    await boot(pageScript(page.body), dom.document);
    assert.match(String(dom.elements.get('current')?.textContent), /^Current session: all of this person's roles/);
    assert.equal(dom.elements.get('person-responsavel')?.checked, true);
    assert.equal(dom.elements.get('person-membro')?.checked, false);
    assert.match(page.body, /label \{ display: block \}/);
  });
});

test('the page and its errors follow en, pt and es', async () => {
  await withBench({ modules: MODULES }, async (server) => {
    const en = await server.inject({ method: 'GET', url: '/__test/session', headers: { host: HOST } });
    assert.match(en.body, /<html lang="en">/);
    assert.match(en.body, /Local test session/);
    assert.match(en.body, /Leave session/);
    assert.match(en.body, /Close other tabs of this origin before switching/);
    const enDom = pageDom();
    await boot(pageScript(en.body), enDom.document);
    assert.equal(enDom.elements.get('current')?.textContent, 'Current session: none');
    assert.equal(enDom.elements.get('pick-enter')?.disabled, true);
    assert.equal(enDom.elements.get('person-responsavel')?.checked, true);

    const pt = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, 'accept-language': 'pt-BR,en;q=0.8' },
    });
    assert.match(pt.body, /<html lang="pt">/);
    assert.match(pt.body, /Sair da sessão/);
    assert.match(pt.body, /testes automáticos/);
    assert.match(pt.body, /todos os papéis da pessoa/);
    assert.doesNotMatch(pt.body, /Leave session/);
    const ptDom = pageDom();
    await boot(pageScript(pt.body), ptDom.document);
    assert.equal(ptDom.elements.get('current')?.textContent, 'Sessão atual: nenhuma');
    assert.equal(ptDom.elements.get('banner')?.textContent, 'Sessão de teste local');

    const es = await server.inject({
      method: 'GET',
      url: '/__test/session',
      headers: { host: HOST, 'accept-language': 'es' },
    });
    assert.match(es.body, /<html lang="es">/);
    assert.match(es.body, /Salir de la sesión/);
    assert.match(es.body, /pruebas automáticas/);
    const esDom = pageDom();
    await boot(pageScript(es.body), esDom.document);
    assert.equal(esDom.elements.get('current')?.textContent, 'Sesión actual: ninguna');

    const rejected = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { ...POST_HEADERS, 'accept-language': 'pt' },
      payload: { persona: 'nope' },
    });
    assert.equal(rejected.statusCode, 400);
    assert.equal(rejected.json().msg, 'Rejeitado');
    const refused = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: { host: HOST, 'content-type': 'application/json', 'accept-language': 'es' },
      payload: { persona: 'responsavel' },
    });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().msg, 'Denegado');
    const english = await server.inject({
      method: 'POST',
      url: '/__test/session',
      headers: POST_HEADERS,
      payload: { persona: 'nope' },
    });
    assert.equal(english.statusCode, 400);
    assert.equal(english.json().msg, 'Rejected');
  });
});

test('the role list follows the chosen module and enter stays off until a role is chosen', async () => {
  await withBench({ modules: MODULES, roleNames: ROLE_NAMES }, async (server) => {
    const page = await server.inject({ method: 'GET', url: '/__test/session', headers: { host: HOST } });
    const dom = pageDom();
    const run = await boot(pageScript(page.body), dom.document);
    const roles = () => (dom.elements.get('pick-roles')?.children ?? []).map((label) => label.children[1]?.textContent);
    assert.deepEqual(roles(), ['Actor A', 'Actor B']);
    assert.equal(dom.elements.get('pick-enter')?.disabled, true);
    assert.equal(dom.elements.get('auto-hint')?.textContent, 'This person enters with all of their roles.');
    assert.equal(dom.elements.get('pick-responsavel')?.textContent, 'responsavel');
    assert.equal(dom.elements.get('pick-membro')?.textContent, 'membro');
    assert.equal(dom.elements.get('pick-semPapel')?.textContent, 'semPapel');
    assert.equal(dom.elements.get('pick-none')?.textContent, 'Leave session');

    const select = dom.elements.get('pick-module');
    assert.ok(select);
    select.value = 'modB';
    select.onchange?.();
    assert.deepEqual(roles(), ['Actor C']);
    assert.equal(dom.elements.get('pick-enter')?.disabled, true);

    select.value = 'modA';
    select.onchange?.();
    dom.elements.get('pick-roles')?.children[1]?.children[0]?.onchange?.();
    assert.equal(dom.elements.get('pick-enter')?.disabled, false);
    dom.elements.get('person-membro')?.onchange?.();
    await click(dom.elements.get('pick-enter'));
    assert.deepEqual(run.posts, [JSON.stringify({ persona: 'membro', moduleId: 'modA', actorId: 'actorB' })]);
    assert.deepEqual(run.assigned, ['/modA/b']);
  });
});
