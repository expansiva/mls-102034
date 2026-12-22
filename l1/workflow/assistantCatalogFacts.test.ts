/// <mls fileReference="_102034_/l1/workflow/assistantCatalogFacts.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { resetRunningReleaseCache } from '/_102034_/l1/server/layer_1_external/cbe/cbeRelease.js';
import type { RouteDescription, RouteFacts, RouteInput } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import {
  createAssistantCatalogSource,
  parseAssistantCatalog,
  type AssistantCatalog,
  type AssistantCatalogItem,
  type AssistantCatalogSource,
} from '/_102034_/l1/workflow/assistantCatalog.js';
import { factsCatalogImporter } from '/_102034_/l1/workflow/assistantCatalogFacts.js';
import { projectCatalog } from '/_102034_/l1/workflow/releaseCatalogDelivery.js';

const APP = '990637';

interface Module {
  title?: string;
  routes: Record<string, RouteFacts>;
}

const qry = (title: string, more: Partial<RouteDescription> = {}): RouteFacts => ({ describe: { kind: 'qry', title, actors: ['ops'], inputs: [], ...more } });
const cmd = (title: string, more: Partial<RouteDescription> = {}): RouteFacts => ({ describe: { kind: 'cmd', title, actors: ['ops'], inputs: [], ...more } });

/** A release folder with only compiled code and `l5/config.json`: there is no def anywhere. */
async function inRelease(modules: Record<string, Module>, pages: Record<string, unknown>, run: (catalogs: AssistantCatalogSource) => Promise<void>): Promise<void> {
  const previous = process.cwd();
  const workspace = mkdtempSync(join(tmpdir(), 'rt399-s4-'));
  const write = (path: string, body: string): void => {
    const file = join(workspace, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  const moduleIds = Object.keys(modules);
  write('package.json', '{"type":"module"}');
  write('config.json', JSON.stringify({
    defaultProjectId: APP,
    projects: {
      [APP]: { type: 'client', modules: moduleIds.map((moduleId) => ({ moduleId, backendControllers: `_${APP}_/l1/${moduleId}/layer_2_application/endpoints` })) },
      '102029': { type: 'master frontend', modules: [] },
      '102034': { type: 'master backend', modules: [] },
    },
  }));
  write(`dist/local/_${APP}_/l5/config.json`, JSON.stringify({ projects: { [APP]: { modules: Object.entries(pages).map(([moduleId, node]) => ({ moduleId, ...(node as object) })) } } }));
  for (const [moduleId, module] of Object.entries(modules)) {
    const l1 = `dist/local/_${APP}_/l1/${moduleId}`;
    const routes = Object.entries(module.routes).map(([key, facts]) => ({ key, ...facts }));
    write(`${l1}/layer_2_application/endpoints/routes.js`, `export const routes = ${JSON.stringify(routes)}.map((route) => ({ ...route, handler() { return undefined; } }));\n`);
    if (module.title !== undefined) write(`${l1}/layer_1_external/assembly.js`, `export const moduleDescription = ${JSON.stringify({ title: module.title })};\n`);
  }
  const warn = console.warn;
  console.warn = () => {};
  process.chdir(workspace);
  resetProjectsConfigCache();
  resetRunningReleaseCache();
  try {
    await run(createAssistantCatalogSource({ projectId: APP, releaseId: () => null, importCatalog: factsCatalogImporter(APP) }));
  } finally {
    console.warn = warn;
    process.chdir(previous);
    resetProjectsConfigCache();
    resetRunningReleaseCache();
    rmSync(workspace, { recursive: true, force: true });
  }
}

async function catalogOf(catalogs: AssistantCatalogSource, moduleId: string): Promise<AssistantCatalog> {
  const loaded = await catalogs.get(moduleId);
  assert.ok(loaded.ok, JSON.stringify(loaded));
  return loaded.catalog;
}

const itemsOf = (catalog: AssistantCatalog): AssistantCatalogItem[] => [...catalog.commands, ...catalog.queries];

function itemById(catalog: AssistantCatalog, actionId: string): AssistantCatalogItem {
  const found = itemsOf(catalog).find((item) => item.actionId === actionId);
  assert.ok(found, `no item ${actionId} in ${itemsOf(catalog).map((item) => item.actionId).join(', ')}`);
  return found;
}

const INPUTS: RouteInput[] = [
  { path: 'id', type: 'record', required: true, role: 'ref' },
  { path: 'version', type: 'integer', required: true, role: 'version' },
  { path: 'details.amount', type: 'number' },
  { path: 'details.price', type: 'money' },
  { path: 'details.done', type: 'boolean' },
  { path: 'details.kind', type: 'enum', label: 'Kind', values: [{ value: 'a', label: 'First' }] },
];

test('a described route gives the whole item of assistant-catalog-v1; the server fills what the route does not say', async () => {
  await inRelease(
    { modA: { title: 'Module A', routes: {
      'modA.board.accept': cmd('Accept', { inputs: INPUTS, purpose: 'Accepts one.', subject: 'Request' }),
      'modA.other.list': qry('List', { paged: true }),
    } } },
    { modA: { frontend: { pages: [{ pageId: 'board', route: '/a/board' }] }, navigation: [{ id: 'other', href: '/a/other' }] } },
    async (catalogs) => {
      const catalog = await catalogOf(catalogs, 'modA');
      assert.equal(catalog.schemaVersion, 'assistant-catalog-v1');
      assert.equal(catalog.title, 'Module A');
      assert.deepEqual([catalog.lookups, catalog.entities, catalog.issues], [[], [], []]);
      const input = (path: string, type: string, wireType: string, more: Record<string, unknown> = {}) => ({ path, label: path, description: '', wireType, valueType: type, enumValues: [], required: false, role: 'value', ref: '', ...more });
      assert.deepEqual(catalog.commands, [{
        route: 'modA.board.accept', routes: ['modA.board.accept'], module: 'modA', kind: 'cmd', actionId: 'modA.board.accept', title: 'Accept', purpose: 'Accepts one.', subject: 'Request',
        actors: ['ops'], assistant: 'included', risk: 'write',
        inputs: [
          input('id', 'record', 'string', { required: true, role: 'ref' }),
          input('version', 'integer', 'number', { required: true, role: 'version' }),
          input('details.amount', 'number', 'number'),
          input('details.price', 'money', 'string'),
          input('details.done', 'boolean', 'boolean'),
          input('details.kind', 'enum', 'string', { label: 'Kind', enumValues: [{ value: 'a', label: 'First' }] }),
        ],
        page: { address: '/a/board' }, moduleTitle: 'Module A', subjectTitle: 'Request',
      }]);
      assert.deepEqual(catalog.queries, [{
        route: 'modA.other.list', routes: ['modA.other.list'], module: 'modA', kind: 'qry', actionId: 'modA.other.list', title: 'List', subject: 'general',
        actors: ['ops'], assistant: 'included', risk: 'read', inputs: [], pageParam: 'page', pageSizeParam: 'pageSize', page: { address: '/a/other' }, moduleTitle: 'Module A',
      }]);
      const projected = projectCatalog(catalog);
      assert.equal(projected.commands.length + projected.queries.length, 2, 'every item fits the published contract');
    },
  );
});

test('routes with the same action and the same inputs are one action; alone, or with other inputs, a route keeps its own key', async () => {
  const id: RouteInput[] = [{ path: 'id', type: 'record', required: true, role: 'ref' }];
  await inRelease(
    { modA: { title: 'Module A', routes: {
      'modA.one.save': cmd('Save here', { action: 'save', inputs: id, actors: ['boss'], purpose: 'Saves.' }),
      'modA.two.save': cmd('Save there', { action: 'save', inputs: id, actors: ['boss', 'worker'], purpose: 'Saves again.' }),
      'modA.three.save': cmd('Save with a name', { action: 'save', inputs: [...id, { path: 'name', type: 'string' }] }),
      'modA.one.close': cmd('Close', { action: 'close', inputs: id }),
      'modA.one.read': qry('Read here', { action: 'read' }),
      'modA.two.read': qry('Read there', { action: 'read' }),
    } } },
    {},
    async (catalogs) => {
      const catalog = await catalogOf(catalogs, 'modA');
      assert.deepEqual(itemsOf(catalog).map((item) => item.actionId), ['modA.save', 'modA.three.save', 'modA.one.close', 'modA.one.read', 'modA.two.read']);
      const save = itemById(catalog, 'modA.save');
      assert.deepEqual([save.route, save.routes, save.title, save.actors, save.purpose], ['modA.one.save', ['modA.one.save', 'modA.two.save'], 'Save here', ['boss', 'worker'], 'Saves. Saves again.']);
      const issues = catalog.issues as string[];
      assert.ok(issues.some((issue) => issue.startsWith('ACTION_NOT_MERGED: modA.three.save share the action save')), issues.join('; '));
      assert.equal(issues.some((issue) => issue.startsWith('ACTION_NOT_MERGED') && issue.includes('close')), false, 'a route that has no partner is not a warning');
      assert.ok(issues.includes('PAGE_UNRESOLVED: modA.one.close'));
    },
  );
});

test('a module with no described route has no catalog, and does not take the others down; serves alone is not an action', async () => {
  await inRelease(
    {
      silent: { title: 'Silent', routes: { 'silent.cm.receive': { serves: 'cm.receive' }, 'silent.page.plain': {} } },
      modA: { title: 'Module A', routes: { 'modA.page.list': qry('List'), 'modA.cm.receive': { serves: 'cm.receive' } } },
      untitled: { routes: { 'untitled.page.list': qry('List', { actors: [] }) } },
    },
    {},
    async (catalogs) => {
      assert.deepEqual(await catalogs.get('silent'), { ok: false, code: 'ASSISTANT_CATALOG_MISSING' });
      assert.deepEqual(await catalogs.get('nobody'), { ok: false, code: 'ASSISTANT_CATALOG_MISSING' });
      assert.deepEqual(itemsOf(await catalogOf(catalogs, 'modA')).map((item) => item.actionId), ['modA.page.list']);
      const untitled = await catalogOf(catalogs, 'untitled');
      assert.equal('title' in untitled, false);
      assert.equal('moduleTitle' in untitled.queries[0], false);
      assert.deepEqual(untitled.issues, ['MODULE_TITLE_MISSING', 'PAGE_UNRESOLVED: untitled.page.list', 'ACTORS_UNRESOLVED: untitled.page.list']);
      assert.equal(parseAssistantCatalog(untitled, 'untitled').ok, true);
    },
  );
});
