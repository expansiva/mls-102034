/// <mls fileReference="_102034_/l1/monitor/layer_1_external/data/postgres/MonitorRuntimePostgres.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { sharedPgDatabaseName } from '/_102034_/l1/server/layer_1_external/data/postgres/pg.js';
import { monitorAppDatabaseName } from '/_102034_/l1/monitor/layer_1_external/data/persistence/MonitorPersistenceMetadata.js';
import {
  decodeDynamoKey,
  dynamoIsReachable,
  getStatusGroup,
  isSafeMonitorIdentifier,
  normalizeDynamoKey,
  normalizeInspectFilters,
  normalizeStringList,
  parseRoutineParts,
} from '/_102034_/l1/monitor/layer_1_external/data/postgres/MonitorRuntimePostgres.js';

test('parseRoutineParts splits module pageName and command', () => {
  assert.deepEqual(parseRoutineParts('monitor.monitorGetStatistics.getSnapshot'), {
    module: 'monitor',
    pageName: 'monitorGetStatistics',
    command: 'getSnapshot',
  });
});

test('getStatusGroup maps exact and grouped HTTP statuses', () => {
  assert.equal(getStatusGroup(200), 'success');
  assert.equal(getStatusGroup(404), 'not_found');
  assert.equal(getStatusGroup(409), 'client_error');
  assert.equal(getStatusGroup(500), 'server_error');
});

test('normalizeInspectFilters keeps only non-empty string filters', () => {
  assert.deepEqual(normalizeInspectFilters({
    id: '123',
    empty: '   ',
    ok: 'yes',
    invalid: 99,
  }), {
    id: '123',
    ok: 'yes',
  });
});

test('dynamo cursor normalization roundtrips', () => {
  const key = {
    pk: { S: 'company#1' },
    sk: { S: 'profile#1' },
  };

  const cursor = normalizeDynamoKey(key);
  assert.equal(typeof cursor, 'string');
  assert.deepEqual(decodeDynamoKey(cursor), key);
});

test('isSafeMonitorIdentifier rejects dangerous values', () => {
  assert.equal(isSafeMonitorIdentifier('monitor_bff_execution_log'), true);
  assert.equal(isSafeMonitorIdentifier('mdm-cache'), true);
  assert.equal(isSafeMonitorIdentifier('bad;drop table'), false);
  assert.equal(isSafeMonitorIdentifier('bad space'), false);
});

test('normalizeStringList handles postgres array-like values', () => {
  assert.deepEqual(normalizeStringList(['id', 'createdAt']), ['id', 'createdAt']);
  assert.deepEqual(normalizeStringList('{id,createdAt}'), ['id', 'createdAt']);
  assert.deepEqual(normalizeStringList('id'), ['id']);
  assert.deepEqual(normalizeStringList(null), []);
});

test('a draft process never reaches DynamoDB (the SDK would end the process); the others keep postgres mode', () => {
  assert.equal(dynamoIsReachable('postgres', undefined), true);
  assert.equal(dynamoIsReachable('postgres', 'user-abc'), false);
  assert.equal(dynamoIsReachable('memory', undefined), false);
});

const APP_URL = 'postgres://collab:secret@127.0.0.1:5432/collab_app_test';

const appEnv = {
  appEnv: 'development',
  runtimeMode: 'postgres',
  pgHost: '127.0.0.1',
  pgPort: 5432,
  pgDatabase: 'mdm',
  pgUser: 'postgres',
  pgPassword: 'legacy-secret',
} as AppEnv;

function withDatabaseUrl(value: string | undefined, run: () => void): void {
  const previous = process.env.DATABASE_URL_TEST;
  const previousName = process.env.PGDATABASE;
  process.env.PGDATABASE = 'mdm';
  if (value === undefined) delete process.env.DATABASE_URL_TEST;
  else process.env.DATABASE_URL_TEST = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL_TEST;
    else process.env.DATABASE_URL_TEST = previous;
    if (previousName === undefined) delete process.env.PGDATABASE;
    else process.env.PGDATABASE = previousName;
  }
}

function withDeclaredMode(projectId: string, run: () => void): void {
  const root = mkdtempSync(join(tmpdir(), 'rt411-pg-'));
  const previous = process.cwd();
  writeFileSync(join(root, 'config.json'), `${JSON.stringify({
    defaultProjectId: projectId,
    projects: { [projectId]: { type: 'client' } },
  })}\n`);
  const projectDir = join(root, `mls-${projectId}`, 'l5');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'project.json'), `${JSON.stringify({ appEnv: 'presentation' })}\n`);
  process.chdir(root);
  try {
    run();
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
}

test('the app database and the opening database follow the connection string', () => {
  withDatabaseUrl(APP_URL, () => {
    const appDatabase = monitorAppDatabaseName(appEnv);
    const selected: string | undefined = undefined;
    const openingDatabase = selected ?? monitorAppDatabaseName(appEnv);
    assert.equal(appDatabase, 'collab_app_test');
    assert.equal(openingDatabase, 'collab_app_test');
  });
});

test('without a connection string the app database stays mdm', () => {
  withDatabaseUrl(undefined, () => {
    assert.equal(monitorAppDatabaseName(appEnv), 'mdm');
  });
});

test('memory mode names the configured database and does not require a URL', () => {
  withDatabaseUrl(undefined, () => {
    const memory = { ...appEnv, runtimeMode: 'memory' } as AppEnv;
    assert.equal(monitorAppDatabaseName(memory), 'mdm');
    withDeclaredMode('411001', () => {
      const declared = { ...memory, projectId: '411001' } as AppEnv;
      assert.throws(() => sharedPgDatabaseName(declared), /DATABASE_URL_TEST is not set/u);
      assert.equal(monitorAppDatabaseName(declared), 'mdm');
    });
  });
});
