/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/schemaMigrateInPlace.pg.test.ts" enhancement="_blank" />
/**
 * rt348 — publishing a module whose schema changed migrates its tables in place, in a REAL Postgres. Off by default.
 *
 *   RUN_INTEGRATION_TESTS=true RT348_PG_ADMIN=<local url of a role with CREATEDB> TSX_TSCONFIG_PATH=test/tsconfig.runtime.json \
 *     tsx --import ./test/register-hooks.mjs --import ./test/setup-l1.ts --test <this file>
 *
 * Each scenario makes its own disposable database, runs the real `bootstrapSchema` in a child process (as seedLifecycle does)
 * with the module as version 1, puts rows in with plain SQL, then runs it again with the module as version 2.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const optedIn = process.env.RUN_INTEGRATION_TESTS === 'true';
const projectId = '918348';
const TABLE = `mls${projectId}_alpha_item`;
const repoRoot = fileURLToPath(new URL('../../../../..', import.meta.url));

interface Fixture {
  columns: string;
  primaryKey?: string;
  indexes?: string;
  /** Optional: since rt348 s3 the hash covers the primary key and the indexes too, so a change of those alone is a change of the module. */
  version?: number;
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

function withDatabase(adminUrl: string, database: string): string {
  const parsed = new URL(adminUrl);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function writeWorkspace(root: string, fixture: Fixture): void {
  mkdirSync(join(root, 'l5'), { recursive: true });
  mkdirSync(join(root, 'mls-918348', 'l5'), { recursive: true });
  mkdirSync(join(root, 'mls-918348', 'l1', 'alpha'), { recursive: true });
  mkdirSync(join(root, 'fe'), { recursive: true });
  const platformLink = join(root, 'mls-102034');
  if (!existsSync(platformLink)) symlinkSync(join(repoRoot, 'mls-102034'), platformLink);
  const projectJson = JSON.stringify({ appEnv: 'development' });
  writeFileSync(join(root, 'l5', 'project.json'), projectJson);
  writeFileSync(join(root, 'mls-918348', 'l5', 'project.json'), projectJson);
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    defaultProjectId: projectId,
    projects: {
      [projectId]: {
        root: './mls-918348',
        type: 'client',
        persistenceModules: [{ moduleId: 'alpha', persistenceEntrypoint: '/_918348_/l1/alpha/persistence.js' }],
      },
      '102029': { root: './fe', type: 'master frontend' },
      '102034': {
        root: './mls-102034',
        type: 'master backend',
        persistenceModules: [{ moduleId: 'platform', persistenceEntrypoint: '/_102034_/l1/server/persistence.js' }],
      },
    },
  }));
  writeFileSync(join(root, 'mls-918348', 'l1', 'alpha', 'persistence.ts'), `
export const alphaItem = {
  moduleId: 'alpha',
  repositoryName: 'alphaItem',
  tableName: 'alpha_item',
  purpose: 'cadastro',
  description: 'rt348 fixture',
  backupHot: false,
  storageProfile: 'postgres',
  writeMode: 'sync',
  columns: [${fixture.columns}],
  primaryKey: ${fixture.primaryKey ?? "['id']"},
  ${fixture.indexes ? `indexes: [${fixture.indexes}],` : ''}
  version: ${fixture.version ?? 1},
};
export const tableDefinitions = [alphaItem];
`);
}

interface ChildResult { code: number; stdout: string; stderr: string; payload: { mode: string; rebuilt: unknown[]; migrated?: Array<{ moduleId: string; steps: string[]; orphanColumns: string[] }> } | null }

async function runChild(workspace: string, databaseUrl: string, forceModule?: string, oldHash = false): Promise<ChildResult> {
  const tsx = join(repoRoot, 'node_modules', '.bin', 'tsx');
  const hooks = join(repoRoot, 'test', 'register-hooks.mjs');
  const child = spawn(tsx, ['--import', hooks, fileURLToPath(import.meta.url)], {
    cwd: workspace,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? tmpdir(),
      RT348_CHILD: '1',
      ...(forceModule ? { RT348_FORCE: forceModule } : {}),
      ...(oldHash ? { RT348_OLD_HASH: '1' } : {}),
      APP_ENV: 'development',
      RUNTIME_MODE: 'postgres',
      PROJECT_ID: projectId,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_TEST: databaseUrl,
      TSX_TSCONFIG_PATH: join(repoRoot, 'test', 'tsconfig.runtime.json'),
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status) => resolve(status ?? 1));
  });
  const line = stdout.split('\n').find((item) => item.startsWith('RT348_JSON '));
  return { code, stdout, stderr, payload: line ? JSON.parse(line.slice('RT348_JSON '.length)) : null };
}

async function childMain(): Promise<void> {
  const { readAppEnv } = await import('/_102034_/l1/server/layer_1_external/config/env.js');
  const { getSharedPgPool } = await import('/_102034_/l1/server/layer_1_external/data/postgres/pg.js');
  const { bootstrapSchema } = await import('/_102034_/l1/server/layer_1_external/persistence/schemaBootstrap.js');
  const env = readAppEnv();
  try {
    if (process.env.RT348_OLD_HASH === '1') {
      // What a database published BEFORE rt348 s3 has in `_schema_module_state`: the hash without primaryKey, indexes, unlogged, timescale.
      const { buildSchemaSnapshot } = await import('/_102034_/l1/server/layer_1_external/persistence/registry.js');
      const { moduleHashes } = await import('/_102034_/l1/server/layer_1_external/persistence/schemaModulePlan.js');
      const snapshot = await buildSchemaSnapshot(env);
      const old = await moduleHashes(snapshot.tables.map(({ primaryKey: _pk, indexes: _ix, unlogged: _un, timescale: _ts, ...legacy }) => legacy as never));
      const pool = getSharedPgPool(env);
      for (const [key, hash] of old) {
        const [project, module] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        await pool.query('UPDATE "_schema_module_state" SET hash = $3 WHERE project_id = $1 AND module_id = $2', [project, module, hash]);
      }
      console.log(`RT348_JSON ${JSON.stringify({ mode: 'oldHashWritten', rebuilt: [] })}`);
      return;
    }
    const force = process.env.RT348_FORCE;
    const result = await bootstrapSchema(env, { ensureDynamo: false, recordSnapshotLog: false, ...(force ? { forceModules: [force] } : {}) });
    console.log(`RT348_JSON ${JSON.stringify({ mode: result.report.mode, rebuilt: result.report.rebuilt, migrated: result.report.migrated })}`);
  } finally {
    await getSharedPgPool(env).end();
  }
}

const TEXT_ID = "{ name: 'id', postgresType: 'TEXT' }";
const col = (name: string, type: string, extra = ''): string => `{ name: '${name}', postgresType: '${type}'${extra} }`;

async function scenario(
  name: string,
  v1: Fixture,
  seed: (db: Client) => Promise<void>,
  v2: Fixture,
  check: (input: { db: Client; second: ChildResult; hashBefore: string; workspace: string; databaseUrl: string; oidBefore: string }) => Promise<void>,
): Promise<void> {
  const adminUrl = process.env.RT348_PG_ADMIN;
  if (!adminUrl) throw new Error('RT348_PG_ADMIN is required (local url of a role with CREATEDB)');
  if (!isLocalHost(new URL(adminUrl).hostname)) throw new Error('admin host is not local; no fallback');
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  const database = `rt348_${name}_${process.pid}_${Math.random().toString(16).slice(2, 8)}`;
  const databaseUrl = withDatabase(adminUrl, database);
  const workspace = mkdtempSync(join(tmpdir(), 'rt348-'));
  let db: Client | null = null;
  try {
    await admin.query(`CREATE DATABASE ${quote(database)}`);
    db = new Client({ connectionString: databaseUrl });
    await db.connect();
    writeWorkspace(workspace, v1);
    const first = await runChild(workspace, databaseUrl);
    assert.equal(first.code, 0, first.stderr || first.stdout);
    const hashBefore = (await db.query<{ hash: string }>("SELECT hash FROM _schema_module_state WHERE module_id = 'alpha'")).rows[0]?.hash ?? '';
    const oidBefore = (await db.query<{ oid: string }>('SELECT c.oid::text AS oid FROM pg_class c WHERE c.relname = $1', [TABLE])).rows[0]?.oid ?? '';
    assert.notEqual(hashBefore, '');
    await seed(db);
    writeWorkspace(workspace, v2);
    const second = await runChild(workspace, databaseUrl);
    await check({ db, second, hashBefore, workspace, databaseUrl, oidBefore });
  } finally {
    await db?.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${quote(database)} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
    rmSync(workspace, { recursive: true, force: true });
    console.log(`RT348 scenario ${name}: database dropped`);
  }
}

const hashOf = async (db: Client): Promise<string> => (await db.query<{ hash: string }>("SELECT hash FROM _schema_module_state WHERE module_id = 'alpha'")).rows[0]?.hash ?? '';
const typeOf = async (db: Client, column: string): Promise<string> =>
  (await db.query<{ t: string }>("SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relname = $1 AND a.attname = $2 AND NOT a.attisdropped", [TABLE, column])).rows[0]?.t ?? '';
const oidOf = async (db: Client): Promise<string> => (await db.query<{ oid: string }>('SELECT c.oid::text AS oid FROM pg_class c WHERE c.relname = $1', [TABLE])).rows[0]?.oid ?? '';

if (process.env.RT348_CHILD === '1') {
  childMain().then(() => process.exit(0)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
} else {
  const opts = { skip: !optedIn, timeout: 240000 };

  test('rt348 proof 1: TEXT -> NUMERIC with rows keeps the rows and reads "12.30" and "0.01"', opts, async () => {
    await scenario('money',
      { columns: `${TEXT_ID}, ${col('price', 'TEXT')}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', '12.30'), ('b', '0.01')`); },
      { columns: `${TEXT_ID}, ${col('price', 'NUMERIC')}` },
      async ({ db, second, hashBefore, oidBefore }) => {
        assert.equal(second.code, 0, second.stderr || second.stdout);
        assert.equal(second.payload?.mode, 'modules');
        assert.deepEqual(second.payload?.rebuilt, [], 'nothing was recreated');
        assert.ok(second.payload?.migrated?.[0]?.steps.some((step) => step.includes('alter column price type text -> NUMERIC')));
        assert.match(second.stdout + second.stderr, /\[schema\] migrate mls918348_alpha_item: alter column price type/u);
        const rows = await db.query<{ id: string; price: unknown }>(`SELECT id, price FROM ${quote(TABLE)} ORDER BY id`);
        assert.deepEqual(rows.rows, [{ id: 'a', price: '12.30' }, { id: 'b', price: '0.01' }]);
        assert.equal(await typeOf(db, 'price'), 'numeric');
        assert.equal(await oidOf(db), oidBefore, 'the table was altered, not recreated');
        assert.notEqual(await hashOf(db), hashBefore, 'the new hash is written after the commit');
      });
  });

  test('rt348 proof 2: an invalid value stops the publish with a clear error, the module stays intact with the old hash', opts, async () => {
    await scenario('abc',
      { columns: `${TEXT_ID}, ${col('price', 'TEXT')}, ${col('note', 'TEXT', ', nullable: true')}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} (id, price) VALUES ('a', '12.30'), ('x', 'abc-secret-value')`); },
      // the new column comes BEFORE the failing cast in the plan: it must be rolled back too
      { columns: `${TEXT_ID}, ${col('extra', 'TEXT', ', nullable: true')}, ${col('price', 'NUMERIC')}, ${col('note', 'TEXT', ', nullable: true')}` },
      async ({ db, second, hashBefore }) => {
        assert.notEqual(second.code, 0);
        const text = second.stderr + second.stdout;
        assert.match(text, /module 'alpha' not migrated, left intact: mls918348_alpha_item\.price: .*type text -> NUMERIC failed: a value cannot be cast to the new type \(22P02\)/u);
        assert.equal(text.includes('abc-secret-value'), false, 'no row value in the error');
        assert.equal(await typeOf(db, 'price'), 'text');
        assert.equal(await typeOf(db, 'extra'), '', 'the added column was rolled back with the module');
        assert.equal((await db.query(`SELECT 1 FROM ${quote(TABLE)}`)).rowCount, 2);
        assert.equal(await hashOf(db), hashBefore, 'the old hash stays');
      });
  });

  test('rt348 proof 3: a new nullable column on a table with rows keeps the rows', opts, async () => {
    await scenario('addcol',
      { columns: `${TEXT_ID}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a'), ('b')`); },
      { columns: `${TEXT_ID}, ${col('note', 'TEXT', ', nullable: true')}, ${col('qty', 'INTEGER', ", defaultSql: '1'")}` },
      async ({ db, second, oidBefore }) => {
        assert.equal(second.code, 0, second.stderr || second.stdout);
        const rows = await db.query<{ id: string; note: string | null; qty: number }>(`SELECT id, note, qty FROM ${quote(TABLE)} ORDER BY id`);
        assert.deepEqual(rows.rows, [{ id: 'a', note: null, qty: 1 }, { id: 'b', note: null, qty: 1 }]);
        assert.equal(await oidOf(db), oidBefore);
      });
  });

  test('rt348 proof 4: a column that left the definition stays with its data and the log says orphan', opts, async () => {
    await scenario('orphan',
      { columns: `${TEXT_ID}, ${col('legacy', 'TEXT', ', nullable: true')}, ${col('keep', 'TEXT', ', nullable: true')}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', 'old-data', 'k')`); },
      { columns: `${TEXT_ID}, ${col('keep', 'TEXT', ', nullable: true')}, ${col('added', 'TEXT', ', nullable: true')}` },
      async ({ db, second }) => {
        assert.equal(second.code, 0, second.stderr || second.stdout);
        assert.match(second.stdout + second.stderr, /\[schema\] migrate mls918348_alpha_item: orphan column legacy \(kept, with its data\)/u);
        assert.deepEqual(second.payload?.migrated?.[0]?.orphanColumns, ['mls918348_alpha_item.legacy']);
        const row = await db.query<{ legacy: string }>(`SELECT legacy FROM ${quote(TABLE)}`);
        assert.equal(row.rows[0]?.legacy, 'old-data');
      });
  });

  test('rt348 proof 5: a unique index over duplicate data stops and the module stays intact', opts, async () => {
    await scenario('dupidx',
      { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', 'S1'), ('b', 'S1')`); },
      { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}`, indexes: "{ name: 'alpha_item_sku', columns: ['sku'], unique: true }" },
      async ({ db, second, hashBefore }) => {
        assert.notEqual(second.code, 0);
        assert.match(second.stderr + second.stdout, /module 'alpha' not migrated, left intact: mls918348_alpha_item: create unique index mls918348_alpha_item_sku failed: duplicate values exist \(23505\)/u);
        assert.equal((await db.query("SELECT 1 FROM pg_indexes WHERE indexname = 'alpha_item_sku'")).rowCount, 0);
        assert.equal((await db.query(`SELECT 1 FROM ${quote(TABLE)}`)).rowCount, 2);
        assert.equal(await hashOf(db), hashBefore);
      });
  });

  test('rt348 proof 6: a changed primary key stops with "reset required", and forceModules still does the reset of today', opts, async () => {
    await scenario('pk',
      { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}` },
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', 'S1')`); },
      { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}`, primaryKey: "['id', 'sku']" },
      async ({ db, second, hashBefore, workspace, databaseUrl, oidBefore }) => {
        assert.notEqual(second.code, 0);
        assert.match(second.stderr + second.stdout, /module 'alpha' not migrated, left intact: mls918348_alpha_item: reset required: the primary key changed \(id -> id, sku\)/u);
        assert.equal((await db.query(`SELECT 1 FROM ${quote(TABLE)}`)).rowCount, 1);
        assert.equal(await hashOf(db), hashBefore);
        const reset = await runChild(workspace, databaseUrl, 'alpha');
        assert.equal(reset.code, 0, reset.stderr || reset.stdout);
        assert.equal(reset.payload?.mode, 'modules');
        assert.equal(reset.payload?.migrated, undefined, 'the explicit reset is not a migration');
        assert.equal((await db.query(`SELECT 1 FROM ${quote(TABLE)}`)).rowCount, 0, 'forceModules drops and recreates, as today');
        assert.notEqual(await oidOf(db), oidBefore, 'the table is a new one');
        assert.notEqual(await hashOf(db), hashBefore);
      });
  });

  test('rt348 s3 proof: a module published with the OLD hash is republished with the new one, with no index or PK step and the rows kept', opts, async () => {
    const fixture: Fixture = {
      columns: `${TEXT_ID}, ${col('sku', 'TEXT')}, ${col('qty', 'INTEGER', ", defaultSql: '1'")}`,
      primaryKey: "['id', 'sku']",
      indexes: "{ name: 'alpha_item_sku', columns: ['sku'], unique: true }, { name: 'alpha_item_qty', columns: [{ name: 'qty', direction: 'desc' }, 'id'] }",
    };
    await scenario('oldhash',
      fixture,
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', 'S1', 5), ('b', 'S2', 6)`); },
      fixture, // the module did not change: only the hash formula did
      async ({ db, second, hashBefore, workspace, databaseUrl, oidBefore }) => {
        // `second` ran with the new formula against the hash the first run wrote with the same (new) formula: nothing to do.
        assert.equal(second.payload?.mode, 'none');
        const written = await runChild(workspace, databaseUrl, undefined, true);
        assert.equal(written.code, 0, written.stderr || written.stdout);
        assert.notEqual(await hashOf(db), hashBefore, 'the database now holds the hash of the old formula');
        const third = await runChild(workspace, databaseUrl);
        assert.equal(third.code, 0, third.stderr || third.stdout);
        assert.equal(third.payload?.mode, 'modules');
        assert.deepEqual(third.payload?.rebuilt, []);
        assert.deepEqual(third.payload?.migrated?.[0]?.steps, [], 'no step at all: no index, no primary key');
        assert.equal(/\[schema\] migrate .*(index|primary)/u.test(third.stdout + third.stderr), false);
        assert.equal(await hashOf(db), hashBefore, 'the new hash is back');
        assert.equal(await oidOf(db), oidBefore);
        assert.deepEqual((await db.query(`SELECT id, sku, qty FROM ${quote(TABLE)} ORDER BY id`)).rows, [{ id: 'a', sku: 'S1', qty: 5 }, { id: 'b', sku: 'S2', qty: 6 }]);
        const indexes = await db.query<{ indexname: string }>('SELECT indexname FROM pg_indexes WHERE tablename = $1 ORDER BY indexname', [TABLE]);
        assert.deepEqual(indexes.rows.map((row) => row.indexname), [`${TABLE}_pkey`, 'mls918348_alpha_item_qty', 'mls918348_alpha_item_sku']);
      });
  });

  test('rt348 s4 proof: the automatic full rebuild refuses over data, and runs over an empty database', opts, async () => {
    const v1: Fixture = { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}` };
    // the same module with one more column: another snapshot
    const v2: Fixture = { columns: `${TEXT_ID}, ${col('sku', 'TEXT')}, ${col('note', 'TEXT', ', nullable: true')}` };
    const forget = async (db: Client): Promise<void> => {
      // the state of the client project is lost: what makes the plan `full`
      await db.query(`DELETE FROM _schema_module_state WHERE project_id = '${projectId}'`);
    };
    await scenario('fullblock', v1,
      async (db) => { await db.query(`INSERT INTO ${quote(TABLE)} VALUES ('a', 'S1-secret'), ('b', 'S2')`); await forget(db); },
      v2,
      async ({ db, second, oidBefore }) => {
        assert.notEqual(second.code, 0);
        const text = second.stderr + second.stdout;
        assert.match(text, /automatic full rebuild refused before schema write: .*mls918348_alpha_item=2/u);
        assert.equal(text.includes('S1-secret'), false, 'no value in the error');
        assert.equal((await db.query(`SELECT 1 FROM ${quote(TABLE)}`)).rowCount, 2, 'nothing was dropped');
        assert.equal(await oidOf(db), oidBefore);
        assert.equal(await typeOf(db, 'note'), '', 'nothing was created');
      });
    await scenario('fullempty', v1,
      async (db) => { await forget(db); },
      v2,
      async ({ db, second, oidBefore }) => {
        assert.equal(second.code, 0, second.stderr || second.stdout);
        assert.equal(second.payload?.mode, 'full');
        assert.equal(await typeOf(db, 'note'), 'text', 'the table was recreated with the new column');
        assert.notEqual(await oidOf(db), oidBefore, 'dropped and created: the explicit empty-database full still works');
      });
  });
}
