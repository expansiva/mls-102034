/// <mls fileReference="_102034_/l1/server/layer_1_external/events/moduleEventsIndex.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { moduleEventsIndex } from '/_102034_/l1/server/layer_1_external/events/moduleEventsIndex.js';
import { moduleEventRefText } from '/_102034_/l1/server/layer_1_external/events/types.js';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';

const root = mkdtempSync(path.join(tmpdir(), 'module-events-'));
const platform = {
  '102033': { root: '.', type: 'master frontend' },
  '102034': { root: '.', type: 'master backend' },
};
let previousCwd = '';

interface FakeModule {
  publishes?: ReadonlyArray<{ eventId: string; to?: string }>;
  /** Route key to the `consumes` mark it carries. */
  consumes?: Record<string, string>;
}

function write(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** Registers a project. `withoutCode` are modules of the release that have no backend. */
function setup(projectId: string, modules: Record<string, FakeModule>, withoutCode: readonly string[] = []): void {
  // A workspace has exactly one client.
  const client = {
    root: '.',
    type: 'client',
    modules: [
      ...Object.keys(modules).map((moduleId) => ({ moduleId, backendControllers: `_${projectId}_/l1/${moduleId}/layer_2_application/endpoints` })),
      ...withoutCode.map((moduleId) => ({ moduleId })),
    ],
  };
  writeFileSync(path.join(root, 'config.json'), JSON.stringify({ defaultProjectId: projectId, projects: { ...platform, [projectId]: client } }));
  resetProjectsConfigCache();
  for (const [moduleId, { publishes, consumes }] of Object.entries(modules)) {
    const folder = path.join(root, 'dist', 'local', `_${projectId}_`, 'l1', moduleId);
    const routes = Object.entries(consumes ?? {}).map(([key, mark]) => ({ key: `${moduleId}.${key}`, consumes: mark }));
    write(path.join(folder, 'layer_2_application', 'endpoints', 'routes.js'),
      `export const routes = ${JSON.stringify(routes)}.map((route) => ({ ...route, handler() { return undefined; } }));\n`);
    write(path.join(folder, 'layer_1_external', 'moduleDescription.js'),
      `export const moduleDescription = ${JSON.stringify({ title: moduleId, ...(publishes ? { publishes } : {}) })};\n`);
  }
}

async function captureWarn(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    await run();
  } finally {
    console.warn = warn;
  }
  return lines;
}

before(() => {
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  previousCwd = process.cwd();
  process.chdir(root);
});

after(() => {
  process.chdir(previousCwd);
  resetProjectsConfigCache();
  rmSync(root, { recursive: true, force: true });
});

const closed = moduleEventRefText({ module: 'publisherModule', eventId: 'closed' });

describe('moduleEventsIndex', () => {
  it('maps one publisher and two subscribers, each queued once', async () => {
    setup('900271', {
      publisherModule: { publishes: [{ eventId: 'closed' }] },
      secondSubscriber: { consumes: { 'inbox.take': closed } },
      firstSubscriber: { consumes: { 'inbox.take': closed, 'inbox.again': closed } },
    });
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900271');
      assert.deepEqual(index.publishes.get(closed), { to: 'any' });
      assert.deepEqual(index.consumers.get(closed), ['firstSubscriber', 'secondSubscriber']);
    });
    assert.deepEqual(lines, []);
  });

  it('logs a subscriber of an event nobody publishes, and says nothing of the events of the organization', async () => {
    setup('900272', { lonelyModule: { consumes: { 'inbox.take': 'missingModule.closed', 'inbox.org': 'organization.closed' } } });
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900272');
      assert.equal(index.publishes.size, 0);
      assert.equal(index.consumers.size, 0);
    });
    assert.deepEqual(lines, ['[events] event subscriber refused: nobody publishes (missingModule.closed)']);
  });

  it('to a sibling keeps only that subscriber; to a module without a backend it is published and nobody is queued', async () => {
    setup('900273', {
      publisherModule: { publishes: [{ eventId: 'closed', to: 'chosenModule' }, { eventId: 'seen', to: 'screenOnly' }] },
      chosenModule: { consumes: { 'inbox.take': closed } },
      otherModule: { consumes: { 'inbox.take': closed } },
    }, ['screenOnly']);
    const seen = moduleEventRefText({ module: 'publisherModule', eventId: 'seen' });
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900273');
      assert.deepEqual(index.publishes.get(closed), { to: 'chosenModule' });
      assert.deepEqual(index.consumers.get(closed), ['chosenModule']);
      assert.deepEqual(index.publishes.get(seen), { to: 'screenOnly' });
      assert.deepEqual(index.consumers.get(seen), []);
    });
    assert.deepEqual(lines, []);
  });

  it('two modules with the same event id stay distinct by identity', async () => {
    setup('900275', { firstModule: { publishes: [{ eventId: 'closed' }] }, secondModule: { publishes: [{ eventId: 'closed' }] } });
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900275');
      assert.equal(index.publishes.has('firstModule.closed'), true);
      assert.equal(index.publishes.has('secondModule.closed'), true);
      assert.equal(index.publishes.size, 2);
    });
    assert.deepEqual(lines, []);
  });

  it('refuses a destination that is not a sibling, an id that is not plain and an id published twice', async () => {
    setup('900276', {
      publisherModule: {
        publishes: [{ eventId: 'lost', to: 'nowhere' }, { eventId: 'self', to: 'publisherModule' }, { eventId: 'not.plain' }, { eventId: 'twice' }, { eventId: 'twice' }],
      },
    });
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900276');
      assert.equal(index.publishes.size, 0);
    });
    assert.deepEqual(lines, [
      '[events] event destination refused: not a sibling (publisherModule.lost)',
      '[events] event destination refused: not a sibling (publisherModule.self)',
      '[events] event id refused: not a plain id',
      '[events] event id refused: published twice (publisherModule.twice)',
    ]);
  });

  it('warns a project with no module', async () => {
    setup('900277', {});
    const lines = await captureWarn(async () => {
      const index = await moduleEventsIndex('900277');
      assert.equal(index.publishes.size, 0);
    });
    assert.deepEqual(lines, ['[events] no modules for project 900277']);
  });
});
