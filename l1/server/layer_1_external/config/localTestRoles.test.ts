/// <mls fileReference="_102034_/l1/server/layer_1_external/config/localTestRoles.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectModuleConfig, ProjectsConfig } from '/_102029_/l2/runtimeConfigTypes.js';
import {
  isLocalTestRole,
  localTestRoleModules,
  type LocalTestRoleNames,
} from '/_102034_/l1/server/layer_1_external/config/localTestRoles.js';

function mod(input: {
  moduleId: string;
  basePath: string;
  landings?: ReadonlyArray<{ actorId: string; route?: string }>;
  navigation?: ReadonlyArray<{ id: string; label: string; href: string; actors?: readonly string[] }>;
}): ProjectModuleConfig {
  return {
    moduleId: input.moduleId,
    basePath: input.basePath,
    shellMode: 'spa',
    landings: input.landings,
    navigation: input.navigation,
  } as ProjectModuleConfig;
}

function projects(modules: ProjectModuleConfig[]): ProjectsConfig {
  return {
    defaultProjectId: 'projA',
    shellTemplates: { spa: 'spa', pwa: 'pwa' },
    projects: {
      projA: { root: 'client', modules },
      projB: {
        root: 'other',
        modules: [mod({
          moduleId: 'modZ',
          basePath: '/modZ',
          landings: [{ actorId: 'actorZ', route: '/modZ/home' }],
        })],
      },
    },
  };
}

test('a landing route wins, a navigation-only role uses its href, and a role with no screen uses basePath', () => {
  const modules = localTestRoleModules(projects([
    mod({
      moduleId: 'modA',
      basePath: '/modA',
      landings: [{ actorId: 'actorA', route: '/modA/home' }],
      navigation: [{ id: 'other', label: 'Other', href: '/modA/other', actors: ['actorA'] }],
    }),
    mod({
      moduleId: 'modB',
      basePath: '/modB',
      navigation: [{ id: 'only', label: 'Only', href: '/modB/only', actors: ['actorB'] }],
    }),
    mod({
      moduleId: 'modC',
      basePath: '/modC',
      landings: [{ actorId: 'actorC' }],
    }),
    mod({
      moduleId: 'modEmpty',
      basePath: '/empty',
      navigation: [{ id: 'bare', label: 'Bare', href: '/empty/bare' }],
    }),
  ]));
  assert.deepEqual(modules.map((module) => module.moduleId), ['modA', 'modB', 'modC']);
  assert.deepEqual(modules[0].roles, [{ actorId: 'actorA', title: 'actorA', entry: '/modA/home' }]);
  assert.deepEqual(modules[1].roles, [{ actorId: 'actorB', title: 'actorB', entry: '/modB/only' }]);
  assert.deepEqual(modules[2].roles, [{ actorId: 'actorC', title: 'actorC', entry: '/modC' }]);
});

test('order keeps the first actor, a repeat is dropped, and an id outside the pattern is skipped', () => {
  const modules = localTestRoleModules(projects([
    mod({
      moduleId: 'modA',
      basePath: '/modA',
      landings: [
        { actorId: 'actorB', route: '/modA/b' },
        { actorId: 'actorA', route: '/modA/a' },
        { actorId: 'actorA', route: '/modA/later' },
        { actorId: 'bad-id', route: '/modA/bad' },
      ],
      navigation: [
        { id: 'c', label: 'C', href: '/modA/c', actors: ['actorC', 'actorA'] },
        { id: 'd', label: 'D', href: '/modA/d', actors: ['actorD'] },
      ],
    }),
    mod({
      moduleId: 'mod_bad',
      basePath: '/skipped',
      landings: [{ actorId: 'actorA', route: '/skipped' }],
    }),
  ]));
  assert.deepEqual(modules, [{
    moduleId: 'modA',
    title: 'modA',
    roles: [
      { actorId: 'actorB', title: 'actorB', entry: '/modA/b' },
      { actorId: 'actorA', title: 'actorA', entry: '/modA/a' },
      { actorId: 'actorC', title: 'actorC', entry: '/modA/c' },
      { actorId: 'actorD', title: 'actorD', entry: '/modA/d' },
    ],
  }]);
});

test('an external path becomes / and a landing that is not a list is ignored', () => {
  const config = projects([
    mod({
      moduleId: 'modA',
      basePath: '/modA',
      landings: [{ actorId: 'actorA', route: 'https://example.test/a' }],
      navigation: [{ id: 'files', label: 'Files', href: '//files/a', actors: ['actorB'] }],
    }),
  ]);
  const broken = config.projects.projA.modules?.[0] as ProjectModuleConfig & { landings: unknown };
  broken.landings = 'not-a-list';
  const modules = localTestRoleModules(config);
  assert.deepEqual(modules[0].roles, [
    { actorId: 'actorB', title: 'actorB', entry: '/' },
  ]);

  broken.landings = [{ actorId: 'actorA', route: 'https://example.test/a' }, 'nope', null];
  const withLanding = localTestRoleModules(config);
  assert.deepEqual(withLanding[0].roles.map((role) => role.entry), ['/', '/']);
});

test('a present name is shown and a missing name shows the code', () => {
  const names: LocalTestRoleNames = {
    modA: { title: 'Title A', actors: { actorA: 'Name A' } },
  };
  const modules = localTestRoleModules(projects([
    mod({
      moduleId: 'modA',
      basePath: '/modA',
      landings: [{ actorId: 'actorA', route: '/modA/a' }, { actorId: 'actorB', route: '/modA/b' }],
    }),
    mod({
      moduleId: 'modB',
      basePath: '/modB',
      navigation: [{ id: 'n', label: 'N', href: '/modB/n', actors: ['actorC'] }],
    }),
  ]), names);
  assert.equal(modules[0].title, 'Title A');
  assert.equal(modules[0].roles[0].title, 'Name A');
  assert.equal(modules[0].roles[1].title, 'actorB');
  assert.equal(modules[1].title, 'modB');
  assert.equal(modules[1].roles[0].title, 'actorC');
});

test('isLocalTestRole is false for the same actor on another module', () => {
  const config = projects([
    mod({
      moduleId: 'modA',
      basePath: '/modA',
      landings: [{ actorId: 'actorA', route: '/modA/a' }],
    }),
    mod({
      moduleId: 'modB',
      basePath: '/modB',
      navigation: [{ id: 'n', label: 'N', href: '/modB/n', actors: ['actorB'] }],
    }),
  ]);
  assert.equal(isLocalTestRole(config, { moduleId: 'modA', actorId: 'actorA' }), true);
  assert.equal(isLocalTestRole(config, { moduleId: 'modB', actorId: 'actorA' }), false);
  assert.equal(isLocalTestRole(config, { moduleId: 'modZ', actorId: 'actorZ' }), false);
});
