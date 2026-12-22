/// <mls fileReference="_102034_/l1/server/layer_2_controllers/moduleFacts.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { resetRunningReleaseCache } from '/_102034_/l1/server/layer_1_external/cbe/cbeRelease.js';
import type { RouteDescription } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { moduleFacts, type ModuleFacts, type ModuleFactsEntry } from '/_102034_/l1/server/layer_2_controllers/moduleFacts.js';

const projectId = '990636';
const endpoints = 'layer_2_application/endpoints';

interface Bench {
  moduleIds: string[];
  /** Path under `l1/` to the body of the file. */
  files: Record<string, string>;
  controllers?: Record<string, string>;
  releaseId?: string;
}

const describe = (title: string): RouteDescription => ({ kind: 'qry', title, actors: ['ops'], inputs: [] });

const controller = (...routes: Array<Record<string, unknown>>): string =>
  `export const routes = ${JSON.stringify(routes)}.map((route) => ({ ...route, handler() { return undefined; } }));\n`;

const description = (value: Record<string, unknown>): string =>
  `export const moduleDescription = ${JSON.stringify(value)};\n`;

async function inWorkspace(bench: Bench, run: (warns: string[]) => Promise<void>): Promise<void> {
  const previous = process.cwd();
  const workspace = mkdtempSync(join(tmpdir(), 'rt399-s1-'));
  const controllersOf = (moduleId: string) => `_${projectId}_/l1/${moduleId}/${bench.controllers?.[moduleId] ?? endpoints}`;
  writeFileSync(join(workspace, 'package.json'), '{"type":"module"}');
  writeFileSync(join(workspace, 'config.json'), JSON.stringify({
    defaultProjectId: projectId,
    projects: {
      [projectId]: {
        type: 'client',
        modules: [
          ...bench.moduleIds.map((moduleId) => ({ moduleId, backendControllers: controllersOf(moduleId) })),
          { moduleId: 'legacy', backendRouter: `_${projectId}_/l1/legacy/router.js` },
        ],
        persistenceModules: bench.moduleIds.map((moduleId) => ({ moduleId, tableDefsDir: `_${projectId}_/l1/${moduleId}/tables` })),
      },
      '102029': { type: 'master frontend', modules: [] },
      '102034': { type: 'master backend', modules: [{ moduleId: 'other', backendControllers: '_102034_/l1/other' }] },
    },
  }));
  if (bench.releaseId) writeFileSync(join(workspace, 'release.json'), JSON.stringify({ id: bench.releaseId }));
  for (const [path, body] of Object.entries(bench.files)) {
    const file = join(workspace, 'dist', 'local', `_${projectId}_`, 'l1', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  const warns: string[] = [];
  const warn = console.warn;
  console.warn = (message?: unknown) => { warns.push(String(message)); };
  process.chdir(workspace);
  resetProjectsConfigCache();
  resetRunningReleaseCache();
  try {
    await run(warns);
  } finally {
    console.warn = warn;
    process.chdir(previous);
    resetProjectsConfigCache();
    resetRunningReleaseCache();
    rmSync(workspace, { recursive: true, force: true });
  }
}

function entry(facts: ModuleFacts, moduleId: string): ModuleFactsEntry {
  const found = facts.modules.find((module) => module.moduleId === moduleId);
  if (!found) throw new Error(`missing module ${moduleId}`);
  return found;
}

test('moduleDescription: o assembly vale, o moduleDescription cobre a falta, e sem nenhum não há aviso', async () => {
  await inWorkspace({
    moduleIds: ['both', 'file', 'deep', 'none'],
    controllers: { deep: 'layer_1_external/adapters/http/controllers' },
    files: {
      [`both/${endpoints}/a.js`]: controller({ key: 'both.a' }),
      'both/layer_1_external/assembly.js': description({ title: 'From assembly' }),
      'both/layer_1_external/moduleDescription.js': description({ title: 'From file' }),
      [`file/${endpoints}/a.js`]: controller({ key: 'file.a' }),
      'file/layer_1_external/assembly.js': 'export const entries = [];\n',
      'file/layer_1_external/moduleDescription.js': description({ title: 'From file', systems: ['crm'] }),
      'deep/layer_1_external/adapters/http/controllers/a.js': controller({ key: 'deep.a' }),
      'deep/layer_1_external/moduleDescription.js': description({ title: 'Deep' }),
      [`none/${endpoints}/a.js`]: controller({ key: 'none.a' }),
      'none/tables/registerRepositories.js': 'throw new Error("composition root loaded");\n',
    },
  }, async (warns) => {
    const facts = await moduleFacts(projectId);
    assert.deepEqual(facts.modules.map((module) => module.moduleId), ['both', 'file', 'deep', 'none']);
    assert.deepEqual(entry(facts, 'both').moduleDescription, { title: 'From assembly' });
    assert.deepEqual(entry(facts, 'file').moduleDescription, { title: 'From file', systems: ['crm'] });
    assert.deepEqual(entry(facts, 'deep').moduleDescription, { title: 'Deep' });
    assert.deepEqual(entry(facts, 'none'), { moduleId: 'none', routes: [{ key: 'none.a' }] });
    assert.deepEqual(facts.issues, []);
    assert.deepEqual(warns, []);
  });
});

test('fatos da rota: os da própria rota, senão os de moduleDescription.routes; chave sem rota vira issue', async () => {
  await inWorkspace({
    moduleIds: ['facts'],
    files: {
      [`facts/${endpoints}/a.js`]: controller(
        { key: 'facts.own', describe: describe('Own'), serves: 'crm.own' },
        { key: 'facts.listed' },
        { key: 'facts.bare' },
      ),
      'facts/layer_1_external/assembly.js': description({
        title: 'Facts',
        routes: {
          'facts.own': { consumes: 'sales.closed' },
          'facts.listed': { describe: describe('Listed'), consumes: 'sales.opened' },
          'facts.gone': { serves: 'crm.gone' },
        },
      }),
    },
  }, async (warns) => {
    const facts = await moduleFacts(projectId);
    assert.deepEqual(entry(facts, 'facts').routes, [
      { key: 'facts.own', describe: describe('Own'), serves: 'crm.own' },
      { key: 'facts.listed', describe: describe('Listed'), consumes: 'sales.opened' },
      { key: 'facts.bare' },
    ]);
    const cause = 'moduleDescription.routes names "facts.gone", which is not a route of the module';
    assert.deepEqual(facts.issues, [{ moduleId: 'facts', cause }]);
    assert.deepEqual(warns, [`[moduleFacts] module "facts": ${cause}`]);
  });
});

test('o que falha vira issue e o resto continua valendo', async () => {
  await inWorkspace({
    moduleIds: ['half', 'nodir', 'good'],
    files: {
      [`half/${endpoints}/bad.js`]: 'throw new Error("boom controller");\n',
      [`half/${endpoints}/ok.js`]: controller({ key: 'half.ok' }),
      'half/layer_1_external/assembly.js': 'throw new Error("boom assembly");\n',
      'half/layer_1_external/moduleDescription.js': description({ title: 'Half' }),
      'nodir/layer_1_external/moduleDescription.js': description({ title: 'No dir' }),
      [`good/${endpoints}/a.js`]: controller({ key: 'good.a', serves: 'crm.a' }),
    },
  }, async (warns) => {
    const facts = await moduleFacts(projectId);
    assert.deepEqual(entry(facts, 'half'), { moduleId: 'half', moduleDescription: { title: 'Half' }, routes: [{ key: 'half.ok' }] });
    assert.deepEqual(entry(facts, 'nodir'), { moduleId: 'nodir', moduleDescription: { title: 'No dir' }, routes: [] });
    assert.deepEqual(entry(facts, 'good').routes, [{ key: 'good.a', serves: 'crm.a' }]);
    assert.deepEqual(facts.issues.map((issue) => issue.moduleId), ['half', 'half', 'nodir']);
    assert.match(facts.issues[0].cause, /assembly\.js could not be loaded: boom assembly/u);
    assert.match(facts.issues[1].cause, /controller bad\.js could not be loaded: boom controller/u);
    assert.match(facts.issues[2].cause, /could not be read: ENOENT/u);
    assert.equal(warns.length, 3);
  });
});

test('numa release, duas chamadas juntas leem uma vez; fora dela, cada chamada lê', async () => {
  const files = { [`one/${endpoints}/bad.js`]: 'throw new Error("boom");\n' };
  await inWorkspace({ moduleIds: ['one'], files, releaseId: 'rt399-r1' }, async (warns) => {
    const first = moduleFacts(projectId);
    const second = moduleFacts(projectId);
    assert.equal(first, second);
    await first;
    assert.equal(moduleFacts(projectId), first);
    assert.equal(warns.length, 1);
  });
  await inWorkspace({ moduleIds: ['one'], files }, async (warns) => {
    const [first, second] = await Promise.all([moduleFacts(projectId), moduleFacts(projectId)]);
    assert.notEqual(first, second);
    assert.equal(warns.length, 2);
  });
});
