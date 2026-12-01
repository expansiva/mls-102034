/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeCatalogConfig.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCatalogConfig } from '/_102034_/l1/server/layer_1_external/cbe/cbeCatalogConfig.js';
import { readProjectFile } from '/_102034_/l1/server/layer_1_external/cbe/cbeLogin.js';

const SENTINEL = 'cct_SENTINELA';
const ENV_SENTINEL = 'cct_SENTINELA_ENV';
const DEFAULT_URL = 'https://sites.collab.codes';

let nextProjectId = 198001;

function withDirAndLogs<T>(fn: (root: string, logs: string[]) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'cbe-catalog-'));
  const prev = process.env.CBE_PROJECT_FILES_DIR;
  process.env.CBE_PROJECT_FILES_DIR = root;
  const logs: string[] = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const capture = ((...args: unknown[]) => { logs.push(args.map(String).join(' ')); }) as typeof console.log;
  console.log = console.info = console.warn = console.error = console.debug = capture;
  try {
    return fn(root, logs);
  } finally {
    Object.assign(console, orig);
    if (prev === undefined) delete process.env.CBE_PROJECT_FILES_DIR;
    else process.env.CBE_PROJECT_FILES_DIR = prev;
    rmSync(root, { recursive: true, force: true });
  }
}

function projectFile(projectId: number, extra: object = {}): object {
  return {
    schema: 1,
    generatedAt: '2026-12-01T00:00:00.000Z',
    org: { orgId: 'org_1', slug: 'acme', name: 'Acme', createdAt: '2026-01-01T00:00:00.000Z' },
    project: { projectId: String(projectId), domain: null, appEnv: null, language: null, type: 'client', createdAt: '2026-02-01T00:00:00.000Z' },
    ...extra,
  };
}

function writeFile(root: string, projectId: number, body: object, mtimeSec?: number): void {
  const path = join(root, `${projectId}.json`);
  writeFileSync(path, JSON.stringify(body));
  if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec);
}

// Runs first: the "not configured" notice is once per process.
test('no file and no env: token null, not_configured, one notice in two calls, without the value', () => {
  withDirAndLogs((_root, logs) => {
    const id = nextProjectId++;
    const first = readCatalogConfig(id, {});
    const second = readCatalogConfig(id, {});
    assert.deepEqual(first, { url: DEFAULT_URL, token: null, reason: 'not_configured' });
    assert.deepEqual(second, first);
    assert.equal(logs.length, 1);
    assert.equal(logs[0], `[cbe] project ${id}: catalog not configured (no catalog.token in the project file, no CATALOG_TOKEN)`);
  });
});

test('file with catalog.token gives the token and ok, and the token is never logged', () => {
  withDirAndLogs((root, logs) => {
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id, { catalog: { token: SENTINEL } }));
    assert.deepEqual(readCatalogConfig(id, {}), { url: DEFAULT_URL, token: SENTINEL, reason: 'ok' });
    assert.equal(logs.filter((line) => line.includes('SENTINELA')).length, 0);
  });
});

test('file without catalog and with CATALOG_TOKEN gives the env token', () => {
  withDirAndLogs((root, logs) => {
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id));
    assert.deepEqual(readCatalogConfig(id, { CATALOG_TOKEN: ENV_SENTINEL }), { url: DEFAULT_URL, token: ENV_SENTINEL, reason: 'ok' });
    assert.equal(logs.filter((line) => line.includes('SENTINELA')).length, 0);
  });
});

test('file token wins over CATALOG_TOKEN', () => {
  withDirAndLogs((root, logs) => {
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id, { catalog: { token: SENTINEL } }));
    assert.equal(readCatalogConfig(id, { CATALOG_TOKEN: ENV_SENTINEL }).token, SENTINEL);
    assert.equal(logs.filter((line) => line.includes('SENTINELA')).length, 0);
  });
});

test('empty or non-string catalog.token counts as absent', () => {
  withDirAndLogs((root) => {
    for (const bad of ['', 42, null, { x: 1 }, true]) {
      const id = nextProjectId++;
      writeFile(root, id, projectFile(id, { catalog: { token: bad } }));
      assert.equal(readCatalogConfig(id, { CATALOG_TOKEN: ENV_SENTINEL }).token, ENV_SENTINEL, `token=${JSON.stringify(bad)}`);
      assert.equal(readCatalogConfig(id, {}).token, null, `token=${JSON.stringify(bad)} without env`);
    }
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id, { catalog: 'not-an-object' }));
    assert.equal(readCatalogConfig(id, {}).token, null);
    assert.equal(readCatalogConfig(id, { CATALOG_TOKEN: '' }).token, null);
  });
});

test('CATALOG_URL loses the trailing slash; missing or empty gives the default', () => {
  withDirAndLogs(() => {
    const id = nextProjectId++;
    assert.equal(readCatalogConfig(id, { CATALOG_URL: 'http://localhost:3010/' }).url, 'http://localhost:3010');
    assert.equal(readCatalogConfig(id, { CATALOG_URL: 'http://localhost:3010' }).url, 'http://localhost:3010');
    assert.equal(readCatalogConfig(id, { CATALOG_URL: '' }).url, DEFAULT_URL);
    assert.equal(readCatalogConfig(id, {}).url, DEFAULT_URL);
  });
});

test('file rewritten with a new mtime returns the new token', () => {
  withDirAndLogs((root) => {
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id, { catalog: { token: 'cct_old' } }), 1_700_000_000);
    assert.equal(readCatalogConfig(id, {}).token, 'cct_old');
    writeFile(root, id, projectFile(id, { catalog: { token: 'cct_new' } }), 1_700_000_100);
    assert.equal(readCatalogConfig(id, {}).token, 'cct_new');
  });
});

test('readProjectFile of a file with catalog stays valid (login does not regress)', () => {
  withDirAndLogs((root) => {
    const id = nextProjectId++;
    writeFile(root, id, projectFile(id, { catalog: { token: SENTINEL } }));
    const file = readProjectFile(id);
    assert.ok(file);
    assert.equal(file.org.slug, 'acme');
  });
});
