/// <mls fileReference="_102034_/l1/server/layer_1_external/data/whereGuard.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import {
  createDefinedMemoryTableRepository,
  createDefinedPostgresTableRepository,
  type ITableRepository,
} from '/_102034_/l1/server/layer_1_external/data/moduleDataRuntime.js';
import type { GuardedOperation } from '/_102034_/l1/server/layer_1_external/data/whereGuard.js';
import type { ResolvedTableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';

const TABLE = 'fixture_rows';

interface GuardRow {
  id: string | null;
  label: string;
  version: number;
}

const mesa: GuardRow = { id: 'mesa-1', label: 'open', version: 1 };
const emptyId: GuardRow = { id: null, label: 'empty', version: 1 };

function tableDefinition(): ResolvedTableDefinition {
  return {
    moduleId: 'fixture',
    tableName: TABLE,
    purpose: 'cadastro',
    description: 'rows for the missing-filter guard',
    backupHot: false,
    storageProfile: 'postgres',
    writeMode: 'sync',
    columns: [
      { name: 'id', postgresType: 'text' },
      { name: 'label', postgresType: 'text' },
      { name: 'version', postgresType: 'integer' },
    ],
    primaryKey: ['id'],
    version: 1,
    projectId: '0',
    repositoryName: TABLE,
    logicalTableName: TABLE,
    dynamoResolvedTableName: null,
  };
}

interface Capture {
  clear(): void;
  sql(): string[];
  unchanged(): Promise<void>;
  memory: boolean;
}

async function expectMissing(
  capture: Capture,
  operation: GuardedOperation,
  fields: string[],
  run: () => Promise<unknown>,
): Promise<void> {
  capture.clear();
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'WHERE_VALUE_MISSING');
    assert.equal(error.statusCode, 400);
    assert.deepEqual(error.details, { table: TABLE, operation, fields });
    assert.equal(error.message.includes('mesa-1'), false);
    assert.equal(error.message.includes(TABLE), true);
    assert.equal(error.message.includes(operation), true);
    for (const field of fields) {
      assert.equal(error.message.includes(field), true);
    }
    return true;
  });
  await capture.unchanged();
}

async function runWhereGuardScript(repo: ITableRepository<GuardRow>, capture: Capture): Promise<void> {
  await expectMissing(capture, 'findOne', ['id'], () => repo.findOne({ where: { id: undefined } }));
  await expectMissing(capture, 'update', ['id'], () => repo.update({
    where: { id: undefined },
    patch: { label: 'changed' },
  }));
  await expectMissing(capture, 'delete', ['id'], () => repo.delete({ where: { id: undefined } }));
  await expectMissing(capture, 'count', ['id'], () => repo.count({ where: { id: undefined } }));

  await expectMissing(capture, 'update', ['version'], () => repo.update({
    where: { id: 'mesa-1', version: undefined },
    patch: { label: 'changed' },
  }));
  await expectMissing(capture, 'update', ['version'], () => repo.update({
    where: { id: 'mesa-1', version: undefined },
    patch: {},
  }));

  capture.clear();
  const byNull = await repo.findOne({ where: { id: null } });
  if (capture.memory) {
    assert.deepEqual(byNull, emptyId);
  } else {
    assert.equal(capture.sql().some((statement) => statement.includes('"id" IS NULL')), true);
  }

  capture.clear();
  const byEmpty = await repo.findOne({ where: {} });
  if (capture.memory) {
    assert.deepEqual(byEmpty, mesa);
  } else {
    assert.equal(capture.sql().some((statement) => /\bWHERE\b/.test(statement)), false);
  }

  capture.clear();
  const widened = await repo.findMany({ where: { id: undefined } });
  if (capture.memory) {
    assert.deepEqual(widened, [mesa, emptyId]);
  } else {
    assert.equal(capture.sql().some((statement) => statement.includes('"id"')), false);
  }

  capture.clear();
  const total = await repo.count();
  if (capture.memory) {
    assert.equal(total, 2);
  } else {
    assert.equal(capture.sql().some((statement) => /\bWHERE\b/.test(statement)), false);
  }

  capture.clear();
  const liked = await repo.findMany({ ilike: { label: 'emp' } });
  if (capture.memory) {
    assert.deepEqual(liked, [emptyId]);
  } else {
    assert.equal(capture.sql().some((statement) => statement.includes('ILIKE')), true);
  }

  const byValue = await repo.findManyByValues({ field: 'id', values: ['mesa-1'] });
  if (capture.memory) {
    assert.deepEqual(byValue, [mesa]);
  }

  await repo.update({ where: { id: 'mesa-1', version: 1 }, patch: { label: undefined } });
  if (capture.memory) {
    const patched = await repo.findOne({ where: { id: 'mesa-1' } });
    assert.equal(patched?.label, undefined);
    assert.equal(patched?.version, 2);
  }
}

function memoryCapture(repo: ITableRepository<GuardRow>): Capture {
  return {
    memory: true,
    clear() {},
    sql: () => [],
    async unchanged() {
      const row = await repo.findOne({ where: { id: 'mesa-1', version: 1 } });
      assert.deepEqual(row, mesa);
      const stillThere = await repo.count();
      assert.equal(stillThere, 2);
    },
  };
}

function postgresCapture(sql: string[]): Capture {
  return {
    memory: false,
    clear() {
      sql.length = 0;
    },
    sql: () => sql,
    async unchanged() {
      assert.deepEqual(sql, []);
    },
  };
}

test('a missing filter value is refused in memory and leaves every row in place', async () => {
  const repo = createDefinedMemoryTableRepository<GuardRow>(tableDefinition(), [mesa, emptyId]);
  await runWhereGuardScript(repo, memoryCapture(repo));
});

test('a missing filter value is refused before any SQL on a fake postgres executor', async () => {
  const sql: string[] = [];
  const executor = {
    query: async (text: string) => {
      sql.push(String(text));
      const statement = String(text).trimStart();
      if (statement.startsWith('UPDATE') || statement.startsWith('DELETE') || statement.startsWith('INSERT')) {
        return { rows: [{}] };
      }
      return { rows: [] as Array<Record<string, unknown>> };
    },
  };
  const repo = createDefinedPostgresTableRepository<GuardRow>(
    tableDefinition(),
    executor as unknown as Pool,
  );
  await runWhereGuardScript(repo, postgresCapture(sql));
});
