/// <mls fileReference="_102034_/l1/monitor/layer_2_controllers/configHandlers.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleHttpRequest } from '/_102034_/l1/server/layer_1_external/transport/http/startServer.js';
import {
  PERSON_MENU_ROUTINE,
  isActorEnforcementOn,
  routineAuthorities,
  type CollabAuthClaims,
} from '/_102034_/l1/server/layer_1_external/auth/bffAuth.js';
import {
  mintLocalTestCookie,
  setLocalTestConfigLoaderForTests,
  setLocalTestProjectsConfigLoaderForTests,
} from '/_102034_/l1/server/layer_1_external/auth/localTestSession.js';
import type { LocalTestConfig } from '/_102034_/l1/server/layer_1_external/config/localTestConfig.js';
import type { ProjectModuleConfig, ProjectNavigationEntry, ProjectsConfig } from '/_102029_/l2/runtimeConfigTypes.js';
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { getFrontendAppRegistrations } from '/_102034_/l1/server/layer_1_external/frontend/appRegistry.js';
import { appsMenuForPerson, monitorAppsMenuHandler, type AppsMenuEntry } from '/_102034_/l1/monitor/layer_2_controllers/configHandlers.js';

interface MenuItem {
  id: string;
  label: string;
  href: string;
  icon?: string;
  actors?: readonly string[];
}

interface MenuApp {
  moduleId: string;
  navigation: MenuItem[];
}

interface BffBody {
  ok?: boolean;
  data?: { apps?: MenuApp[] } | null;
  error?: { code?: string } | null;
}

const PROJECT_ID = '100403';
const HOST = 'localhost:10403';

function item(id: string, actors?: readonly string[], icon?: string): MenuItem {
  const row: MenuItem = { id, label: `Label of ${id} stays whole`, href: `/${id}`, ...(icon ? { icon } : {}) };
  if (actors) row.actors = actors;
  return row;
}

function app(moduleId: string, navigation: readonly MenuItem[]): AppsMenuEntry<MenuItem> {
  return { projectId: 'client', moduleId, basePath: `/${moduleId}`, navigation };
}

function moduleIds(apps: readonly { moduleId: string }[]): string[] {
  return apps.map(entry => entry.moduleId);
}

test('one role keeps that module, its items and the items with no actors', () => {
  const about = item('about', undefined, 'info');
  const own = item('tables', ['actorA'], 'grid');
  const other = item('checkout', ['actorB']);
  const menu = appsMenuForPerson([
    app('modA', [about, own, other]),
    app('modB', [item('foreign', ['actorB'])]),
  ], ['modA:actorA']);
  assert.deepEqual(moduleIds(menu), ['modA']);
  assert.deepEqual(menu[0].navigation.map(entry => entry.id), ['about', 'tables']);
  assert.equal(menu[0].navigation[0].icon, 'info');
  assert.equal(menu[0].navigation[0].label, 'Label of about stays whole');
});

test('roles in two modules keep both, each with its own items', () => {
  const menu = appsMenuForPerson([
    app('modA', [item('about'), item('tables', ['actorA']), item('checkout', ['actorB'])]),
    app('modB', [item('about'), item('close', ['actorB']), item('tables', ['actorA'])]),
  ], ['modA:actorA', 'modB:actorB']);
  assert.deepEqual(moduleIds(menu), ['modA', 'modB']);
  assert.deepEqual(menu[0].navigation.map(entry => entry.id), ['about', 'tables']);
  assert.deepEqual(menu[1].navigation.map(entry => entry.id), ['about', 'close']);
});

test('platform modules stay out without a role there and come back with one', () => {
  const apps = [
    app('monitor', [item('overview'), item('releases', ['admin'])]),
    app('audit', [item('log')]),
    app('modA', [item('tables', ['actorA'])]),
  ];
  assert.deepEqual(moduleIds(appsMenuForPerson(apps, ['modA:actorA'])), ['modA']);
  const withPlatform = appsMenuForPerson(apps, ['monitor:admin', 'audit:reader']);
  assert.deepEqual(moduleIds(withPlatform), ['monitor', 'audit']);
  assert.deepEqual(withPlatform[0].navigation.map(entry => entry.id), ['overview', 'releases']);
  assert.deepEqual(withPlatform[1].navigation.map(entry => entry.id), ['log']);
});

test('a module whose items the role cannot open drops out', () => {
  const menu = appsMenuForPerson([app('modA', [item('secret', ['actorB'])])], ['modA:actorA']);
  assert.deepEqual(menu, []);
});

test('the apps menu routine receives every role; other monitor routines stay on monitor only', () => {
  const claims = { sub: 'u1', email: 'u1@example.com', authorities: ['modA:actorA', 'modB:actorB'] } as CollabAuthClaims;
  assert.equal(PERSON_MENU_ROUTINE, 'monitor.appsMenu.load');
  assert.deepEqual(routineAuthorities(claims, 'monitor', PERSON_MENU_ROUTINE, ['modA', 'modB']).sort(), ['modA:actorA', 'modB:actorB']);
  assert.deepEqual(routineAuthorities(claims, 'monitor', 'monitor.config.load', ['modA']), []);
  assert.deepEqual(routineAuthorities(claims, 'monitor', 'monitor.home.load', ['modA']), []);
  const empty = { sub: 'u0', email: 'u0@example.com', authorities: [] } as CollabAuthClaims;
  assert.deepEqual(routineAuthorities(empty, 'monitor', PERSON_MENU_ROUTINE, ['modA']), []);
});

test('without the refusal the handler returns the whole menu, icons and labels included', async () => {
  const savedActors = process.env.BFF_ACTORS_ENFORCED;
  const savedBench = process.env.LOCAL_TEST_SESSION_ENABLED;
  delete process.env.BFF_ACTORS_ENFORCED;
  delete process.env.LOCAL_TEST_SESSION_ENABLED;
  try {
    assert.equal(isActorEnforcementOn(), false);
    const response = await monitorAppsMenuHandler({
      request: {
        routine: PERSON_MENU_ROUTINE,
        params: {},
        meta: { source: 'test', verifiedAuthoritiesOnly: false, verifiedAuthorities: ['modA:actorA'] },
      },
      ctx: {} as RequestContext,
    });
    const registered = await getFrontendAppRegistrations();
    const expected = registered.map(entry => ({
      projectId: entry.projectId,
      moduleId: entry.appId,
      basePath: entry.basePath,
      navigation: entry.navigation ?? [],
    }));
    assert.equal(response.ok, true);
    assert.deepEqual(response.data?.apps, expected);
    const apps = response.data?.apps ?? [];
    assert.ok(apps.length > 0);
    for (const menuApp of apps) {
      for (const entry of menuApp.navigation) {
        assert.equal(typeof entry.label, 'string');
        if (entry.icon !== undefined) assert.equal(typeof entry.icon, 'string');
      }
    }
  } finally {
    if (savedActors === undefined) delete process.env.BFF_ACTORS_ENFORCED;
    else process.env.BFF_ACTORS_ENFORCED = savedActors;
    if (savedBench === undefined) delete process.env.LOCAL_TEST_SESSION_ENABLED;
    else process.env.LOCAL_TEST_SESSION_ENABLED = savedBench;
  }
});

function benchState(authorities: readonly string[]): LocalTestConfig {
  const persona = (alias: 'responsavel' | 'membro', roles: readonly string[]) => ({
    alias,
    email: `${alias}.${PROJECT_ID}@runtime.test`,
    name: alias,
    sub: `local-test:${PROJECT_ID}:${alias}`,
    personMdmId: `person-${alias}`,
    cmUserId: `cm-${alias}`,
    authorities: roles,
  });
  return {
    enabled: true,
    projectId: PROJECT_ID,
    organizationKey: 'org-bench',
    companyMdmId: 'company-1',
    cmOrgId: `runtime-test:${PROJECT_ID}`,
    cmTarget: 'http://127.0.0.1:8180',
    storagePrefix: 'desenv_',
    allowedOrigins: [`http://${HOST}`],
    cookieKey: 'k'.repeat(32),
    noAlpha: false,
    roleNames: {},
    personas: {
      responsavel: persona('responsavel', authorities),
      membro: persona('membro', []),
    },
  };
}

function projectsWithRoles(): ProjectsConfig {
  const moduleConfig = (moduleId: string, actorId: string): ProjectModuleConfig => {
    const home: ProjectNavigationEntry & { actors: string[] } = {
      id: 'home',
      label: 'Home',
      href: `/${moduleId}/home`,
      actors: [actorId],
    };
    return { moduleId, basePath: `/${moduleId}`, shellMode: 'spa', navigation: [home] };
  };
  return {
    defaultProjectId: 'client',
    shellTemplates: { spa: './spa.html', pwa: './pwa.html' },
    projects: { client: { root: './client', modules: [moduleConfig('modA', 'actorA'), moduleConfig('modB', 'actorB')] } },
  };
}

async function callMenu(cookie: string, routine: string): Promise<{ statusCode: number; body: BffBody }> {
  const answer = await handleHttpRequest(
    'POST',
    '/execBff',
    { routine, params: {}, meta: {} },
    undefined,
    cookie ? { cookie, host: HOST } : { host: HOST },
  );
  return { statusCode: answer.statusCode, body: answer.body as BffBody };
}

test('the gate admits the apps menu for a role and still refuses the other monitor routes and a session with none', async () => {
  const state = benchState(['modA:actorA', 'modB:actorB']);
  setLocalTestConfigLoaderForTests(() => state);
  setLocalTestProjectsConfigLoaderForTests(projectsWithRoles);
  const savedActors = process.env.BFF_ACTORS_ENFORCED;
  delete process.env.BFF_ACTORS_ENFORCED;
  try {
    const role = mintLocalTestCookie('responsavel', state, Date.now(), { moduleId: 'modA', actorId: 'actorA' });
    const cookie = `collab_local_test_${PROJECT_ID}=${role}`;
    const menu = await callMenu(cookie, 'monitor.appsMenu.load');
    assert.equal(menu.statusCode, 200, JSON.stringify(menu.body));
    assert.equal(menu.body.ok, true);
    assert.deepEqual((menu.body.data?.apps ?? []).map(entry => entry.moduleId), []);
    const config = await callMenu(cookie, 'monitor.config.load');
    assert.equal(config.statusCode, 403);
    assert.equal(config.body.error?.code, 'FORBIDDEN_ACTOR');
    const home = await callMenu(cookie, 'monitor.home.load');
    assert.equal(home.statusCode, 403);
    assert.equal(home.body.error?.code, 'FORBIDDEN_ACTOR');

    process.env.BFF_ACTORS_ENFORCED = 'true';
    const alias = mintLocalTestCookie('responsavel', state, Date.now());
    const opened = await callMenu(`collab_local_test_${PROJECT_ID}=${alias}`, 'monitor.appsMenu.load');
    assert.equal(opened.statusCode, 200, JSON.stringify(opened.body));
    assert.deepEqual((opened.body.data?.apps ?? []).map(entry => entry.moduleId), []);
    const none = mintLocalTestCookie('membro', state, Date.now());
    const refused = await callMenu(`collab_local_test_${PROJECT_ID}=${none}`, 'monitor.appsMenu.load');
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.error?.code, 'FORBIDDEN_ACTOR');
  } finally {
    if (savedActors === undefined) delete process.env.BFF_ACTORS_ENFORCED;
    else process.env.BFF_ACTORS_ENFORCED = savedActors;
    setLocalTestConfigLoaderForTests();
    setLocalTestProjectsConfigLoaderForTests();
  }
});
