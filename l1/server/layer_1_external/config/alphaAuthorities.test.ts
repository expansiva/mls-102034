/// <mls fileReference="_102034_/l1/server/layer_1_external/config/alphaAuthorities.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveProjectDistPath } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { isAlphaAllAuthorities, moduleActorRefs, resetAlphaAuthoritiesCache } from '/_102034_/l1/server/layer_1_external/config/alphaAuthorities.js';
import { withAlphaAuthorities } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import type { BffRequest } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

function writeMap(controllersDir: string, source: string): void {
  const path = resolveProjectDistPath(`${controllersDir.replace(/\/$/u, '')}/../../auth/authorityMap.js`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

function writeRelative(relativePath: string, source: string): void {
  const path = resolveProjectDistPath(relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

const assemblyEntries = 'export const entries = [{ grantId: "a", actorRef: "caixa", scope: "module" }, { grantId: "b", actorRef: "garcom", scope: "module" }, { grantId: "c", actorRef: "caixa", scope: "module" }];\n';

function captureWarns(): { warns: string[]; restore: () => void } {
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (message?: unknown) => {
    warns.push(String(message));
  };
  return { warns, restore: () => { console.warn = orig; } };
}

test('alphaAllAuthorities: só `true` no config.json liga; false, string ou ausente não ligam', () => {
  const cases: Array<{ body: { alphaAllAuthorities?: unknown }; on: boolean }> = [
    { body: { alphaAllAuthorities: true }, on: true },
    { body: { alphaAllAuthorities: false }, on: false },
    { body: { alphaAllAuthorities: 'true' }, on: false },
    { body: {}, on: false },
  ];
  for (const item of cases) {
    resetAlphaAuthoritiesCache();
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (message?: unknown) => {
      warns.push(String(message));
    };
    try {
      assert.equal(isAlphaAllAuthorities(undefined, () => item.body), item.on);
      assert.equal(isAlphaAllAuthorities('102056', () => ({ alphaAllAuthorities: !item.on })), item.on);
    } finally {
      console.warn = orig;
    }
    if (item.on) {
      assert.equal(warns.length, 1);
      assert.match(warns[0], /^\[alpha\] alphaAllAuthorities ON \(config\.json\) — /);
    } else {
      assert.deepEqual(warns, []);
    }
  }
});

test('moduleActorRefs: mapa com caixa/garcom devolve os dois; sem mapa, []', async () => {
  resetAlphaAuthoritiesCache();
  const withMap = '_990011_/l1/modA/layer_2_controllers';
  const withoutMap = '_990012_/l1/modB/layer_2_controllers';
  writeMap(withMap, 'export const entries = [{ grantId: "a", actorRef: "caixa" }, { grantId: "b", actorRef: "garcom" }, { grantId: "c", actorRef: "caixa" }];\n');
  assert.deepEqual(await moduleActorRefs(withMap), ['caixa', 'garcom']);
  assert.deepEqual(await moduleActorRefs(withoutMap), []);
  rmSync(resolveProjectDistPath('_990011_'), { recursive: true, force: true });
  rmSync(resolveProjectDistPath('_990012_'), { recursive: true, force: true });
});

// 13/10/2026: the generated L1 keeps its controllers one level deeper (layer_1_external/adapters/http/controllers)
// and the map in layer_1_external/auth/. Only `../../auth/` was tried, so every current module got [] and the
// alpha super user added no actor (reembolsoDespesas answered FORBIDDEN_ACTOR).
test('moduleActorRefs: the current L1 layout (adapters/http/controllers → layer_1_external/auth) is found too', async () => {
  resetAlphaAuthoritiesCache();
  const controllers = '_990013_/l1/modC/layer_1_external/adapters/http/controllers';
  const mapPath = resolveProjectDistPath('_990013_/l1/modC/layer_1_external/auth/authorityMap.js');
  mkdirSync(dirname(mapPath), { recursive: true });
  writeFileSync(mapPath, 'export const entries = [{ grantId: "a", actorRef: "colaborador" }, { grantId: "b", actorRef: "gestorEquipe" }, { grantId: "c", actorRef: "financeiro" }];\n');
  try {
    assert.deepEqual(await moduleActorRefs(controllers), ['colaborador', 'gestorEquipe', 'financeiro']);
    assert.deepEqual(await moduleActorRefs(`${controllers}/`), ['colaborador', 'gestorEquipe', 'financeiro'], 'a trailing slash changes nothing');
  } finally {
    rmSync(resolveProjectDistPath('_990013_'), { recursive: true, force: true });
  }
});

test('moduleActorRefs: the new L1 assembly returns each actor once, with or without a trailing slash', async () => {
  resetAlphaAuthoritiesCache();
  const controllers = '_990014_/l1/modNew/layer_2_application/endpoints';
  writeRelative(`${controllers}/../../layer_1_external/assembly.js`, assemblyEntries);
  try {
    assert.deepEqual(await moduleActorRefs(controllers), ['caixa', 'garcom']);
    assert.deepEqual(await moduleActorRefs(`${controllers}/`), ['caixa', 'garcom']);
  } finally {
    rmSync(resolveProjectDistPath('_990014_'), { recursive: true, force: true });
  }
});

test('moduleActorRefs: an older authority map wins when the assembly is also present', async () => {
  resetAlphaAuthoritiesCache();
  const controllers = '_990015_/l1/modBoth/layer_2_application/endpoints';
  writeRelative(
    `${controllers}/../../../auth/authorityMap.js`,
    'export const entries = [{ grantId: "a", actorRef: "legado" }];\n',
  );
  writeRelative(
    `${controllers}/../../layer_1_external/assembly.js`,
    'export const entries = [{ grantId: "b", actorRef: "novo" }];\n',
  );
  try {
    assert.deepEqual(await moduleActorRefs(controllers), ['legado']);
  } finally {
    rmSync(resolveProjectDistPath('_990015_'), { recursive: true, force: true });
  }
});

test('moduleActorRefs: an assembly file without an entries list returns [] and warns with the path', async () => {
  resetAlphaAuthoritiesCache();
  const controllers = '_990016_/l1/modEmpty/layer_2_application/endpoints';
  const assembly = `${controllers}/../../layer_1_external/assembly.js`;
  writeRelative(assembly, 'export const ready = true;\n');
  const captured = captureWarns();
  try {
    assert.deepEqual(await moduleActorRefs(controllers), []);
    assert.equal(captured.warns.length, 1);
    assert.match(captured.warns[0], /no entries list/);
    assert.ok(captured.warns[0].includes(assembly));
  } finally {
    captured.restore();
    rmSync(resolveProjectDistPath('_990016_'), { recursive: true, force: true });
  }
});

test('moduleActorRefs: no authority file returns [] and does not warn', async () => {
  resetAlphaAuthoritiesCache();
  const captured = captureWarns();
  try {
    assert.deepEqual(await moduleActorRefs('_990017_/l1/modGone/layer_2_application/endpoints'), []);
    assert.deepEqual(captured.warns, []);
  } finally {
    captured.restore();
  }
});

test('withAlphaAuthorities on the new L1 assembly adds module:actor only when alpha is on and the user is verified', async () => {
  resetAlphaAuthoritiesCache();
  const moduleId = 'modNew';
  const controllers = '_990018_/l1/modNew/layer_2_application/endpoints';
  writeRelative(`${controllers}/../../layer_1_external/assembly.js`, assemblyEntries);
  const signedIn: BffRequest['meta'] = {
    source: 'http',
    verifiedUserId: 'user-1',
    verifiedAuthorities: [`${moduleId}:caixa`],
  };
  try {
    const merged = await withAlphaAuthorities(signedIn, moduleId, '990018', controllers, { isAlphaAllAuthorities: () => true });
    assert.deepEqual(merged?.verifiedAuthorities, [`${moduleId}:caixa`, `${moduleId}:garcom`]);

    const off = await withAlphaAuthorities(
      { source: 'http', verifiedUserId: 'user-1', verifiedAuthorities: [`${moduleId}:own`] },
      moduleId,
      '990018',
      controllers,
      { isAlphaAllAuthorities: () => false },
    );
    assert.deepEqual(off?.verifiedAuthorities, [`${moduleId}:own`]);

    const anonymous = await withAlphaAuthorities(
      { source: 'http', verifiedAuthorities: [`${moduleId}:own`] },
      moduleId,
      '990018',
      controllers,
      { isAlphaAllAuthorities: () => true },
    );
    assert.deepEqual(anonymous?.verifiedAuthorities, [`${moduleId}:own`]);
  } finally {
    rmSync(resolveProjectDistPath('_990018_'), { recursive: true, force: true });
  }
});
