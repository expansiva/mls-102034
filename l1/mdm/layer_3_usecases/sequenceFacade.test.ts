/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/sequenceFacade.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { startDisposableCluster } from '/_102034_/l1/scripts/realDbProof.js';
import { createMemoryDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/memory/MdmDataRuntimeMemory.js';
import { createMdmFacade } from '/_102034_/l1/mdm/layer_3_usecases/mdmFacade.js';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import { AppError, type RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

const DEFAULT_PG_BIN = '/opt/homebrew/opt/postgresql@17/bin';
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

function facadeOf(runtime: ReturnType<typeof createMemoryDataRuntime>, moduleId?: string) {
  const ctx: RequestContext = createRequestContext(runtime);
  if (moduleId) ctx.moduleId = moduleId;
  return createMdmFacade(ctx).sequence;
}

test('the facade issues the next number of a counter, per module and per entity type', async () => {
  const runtime = createMemoryDataRuntime();
  const alpha = facadeOf(runtime, 'alpha');
  assert.equal(await alpha.next({ entityType: 'Order' }), '1');
  assert.equal(await alpha.next({ entityType: 'Order' }), '2');
  assert.equal(await alpha.next({ entityType: 'Receipt' }), '1');
  assert.equal(await alpha.next({ entityType: 'Order', scope: 'north' }), '1');
  assert.equal(await facadeOf(runtime, 'beta').next({ entityType: 'Order' }), '1');
  assert.equal(await alpha.next({ entityType: 'Order' }), '3');
});

test('a request without a module, or without an entity type, is refused with the cause', async () => {
  const runtime = createMemoryDataRuntime();
  await assert.rejects(
    facadeOf(runtime).next({ entityType: 'Order' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 400 && /moduleId/.test(error.message),
  );
  await assert.rejects(
    facadeOf(runtime, 'alpha').next({ entityType: '' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 400 && /entityType/.test(error.message),
  );
});

/** Child process: the MDM pool is a process singleton, so the real-Postgres case runs where it can end with the process. */
async function childMain(): Promise<void> {
  const pool = new Pool({ connectionString: process.env.MDM_DATABASE_URL });
  const ddl = readFileSync(join(repoRoot, 'mls-102034/l1/sql/006_mdm_comment_attachment_sequence.sql'), 'utf8');
  const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS mdm_number_sequence');
  await pool.query(ddl.slice(start, ddl.indexOf('CREATE INDEX IF NOT EXISTS idx_mdm_number_sequence_scope')));
  await pool.end();
  const runtime = { ...createMemoryDataRuntime(), mode: 'postgres' } as unknown as ReturnType<typeof createMemoryDataRuntime>;
  const burst = async (entityType: string) => {
    const sequence = facadeOf(runtime, 'alpha');
    const settled = await Promise.allSettled(Array.from({ length: 10 }, () => sequence.next({ entityType })));
    return settled.map(item => (item.status === 'fulfilled' ? item.value : `ERR:${String((item.reason as Error).message)}`));
  };
  const fresh = await burst('Fresh');
  await facadeOf(runtime, 'alpha').next({ entityType: 'Existing' });
  const existing = await burst('Existing');
  process.stdout.write(`RT387_RESULT ${JSON.stringify({ fresh, existing })}\n`);
  process.exit(0);
}

if (process.env.RT387_CHILD === '1') {
  childMain().catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  });
} else {
  test('ten simultaneous numbers on a real postgres are all distinct, on a new key and on an existing one', async (t) => {
    const bin = process.env.PG_BIN ?? DEFAULT_PG_BIN;
    if (!existsSync(join(bin, 'initdb'))) {
      console.warn('PostgreSQL binaries were not found; skipping the disposable-cluster case.');
      t.skip('postgres binaries not found');
      return;
    }
    const cluster = await startDisposableCluster(bin);
    try {
      const tsx = join(repoRoot, 'node_modules', '.bin', 'tsx');
      // Inside `node --test` the child would join the parent's test run instead of running this file.
      const { NODE_TEST_CONTEXT: _inherited, ...parentEnv } = process.env;
      const output = await new Promise<string>((resolve, reject) => {
        const child = spawn(tsx, [
          '--import', join(repoRoot, 'test/register-hooks.mjs'),
          '--import', join(repoRoot, 'test/setup-l1.ts'),
          fileURLToPath(import.meta.url),
        ], {
          cwd: join(repoRoot, 'mls-102034/l1'),
          env: {
            ...parentEnv,
            RT387_CHILD: '1',
            MDM_DATABASE_URL: cluster.url,
            TSX_TSCONFIG_PATH: join(repoRoot, 'test/tsconfig.runtime.json'),
          },
        });
        let out = '';
        let err = '';
        child.stdout.on('data', chunk => { out += String(chunk); });
        child.stderr.on('data', chunk => { err += String(chunk); });
        child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`child exit ${String(code)}: ${err}`))));
      });
      const line = output.split('\n').find(item => item.startsWith('RT387_RESULT '));
      assert.ok(line, `no result from the child: ${output}`);
      const { fresh, existing } = JSON.parse(line.slice('RT387_RESULT '.length)) as { fresh: string[]; existing: string[] };
      assert.deepEqual([...fresh].sort((a, b) => Number(a) - Number(b)), Array.from({ length: 10 }, (_, i) => String(i + 1)));
      assert.deepEqual([...existing].sort((a, b) => Number(a) - Number(b)), Array.from({ length: 10 }, (_, i) => String(i + 2)));
    } finally {
      await cluster.stop();
    }
  });
}
