/// <mls fileReference="_102034_/l1/server/layer_1_external/data/moduleDataRuntime.ts" enhancement="_blank" />
import type { Pool, PoolClient } from 'pg';
import { registerPlatformTransactionAccess } from '/_102034_/l1/server/layer_1_external/data/postgres/txClient.js';
import type { AppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { readProjectMode } from '/_102034_/l1/server/layer_1_external/config/projectMode.js';
import { getSharedPgPool, queryRows, withPgTransaction } from '/_102034_/l1/server/layer_1_external/data/postgres/pg.js';
import { createRuntimeUuid } from '/_102029_/l2/webCrypto.js';
import type { ResolvedTableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import {
  requiresWriteBehind,
  usesPostgres,
} from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import {
  findResolvedTableDefinition,
  loadResolvedTableDefinitions,
} from '/_102034_/l1/server/layer_1_external/persistence/registry.js';
import { selectEligibleSeedRows } from '/_102034_/l1/server/layer_1_external/persistence/seedPolicy.js';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { assertWhereValues } from '/_102034_/l1/server/layer_1_external/data/whereGuard.js';

type PgExecutor = Pool | PoolClient;

export interface IFindManyInput<TWhere> {
  where?: Partial<TWhere>;
  /** Case-insensitive substring per column (`ILIKE` in Postgres). Empty/absent values are ignored. */
  ilike?: Partial<TWhere>;
  orderBy?: {
    field: keyof TWhere;
    direction: 'asc' | 'desc';
  };
  limit?: number;
  /** Rows to skip after filtering/ordering. Absent = 0. `findMany` without limit/offset is unchanged. */
  offset?: number;
}

/** Default page size when a list asks to paginate without saying how many. */
export const DEFAULT_PAGE_SIZE = 20;
/** Hard cap: a requested pageSize above this is cut, and the envelope declares the effective size. */
export const MAX_PAGE_SIZE = 200;

export interface ResolvedListPage {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
}

/**
 * Convert optional page/pageSize into LIMIT/OFFSET. Default 20, cap 200 — the cut is declared
 * (returned pageSize is the effective one), never silent and never a rejection.
 */
export function resolveListPage(input?: { page?: number; pageSize?: number }): ResolvedListPage {
  const page = normalizePage(input?.page);
  const pageSize = normalizePageSize(input?.pageSize);
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

function normalizePage(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return 1;
  return Math.floor(value);
}

function normalizePageSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.floor(value));
}

function sqlNonNegInt(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.floor(value));
}

export function applyFindManyWindow<TRecord>(rows: TRecord[], input?: Pick<IFindManyInput<TRecord>, 'limit' | 'offset'>): TRecord[] {
  const start = sqlNonNegInt(input?.offset) ?? 0;
  const limit = sqlNonNegInt(input?.limit);
  if (limit) return rows.slice(start, start + limit);
  return start ? rows.slice(start) : rows;
}

export interface ITableRepository<TRecord> {
  findOne(input: { where: Partial<TRecord> }): Promise<TRecord | null>;
  findMany(input?: IFindManyInput<TRecord>): Promise<TRecord[]>;
  /** Rows matching the filter, ignoring limit/offset. Same WHERE as findMany. */
  count(input?: IFindManyInput<TRecord>): Promise<number>;
  findManyByValues<TKey extends keyof TRecord>(input: {
    field: TKey;
    values: Array<NonNullable<TRecord[TKey]>>;
    limit?: number;
  }): Promise<TRecord[]>;
  insert(input: { record: TRecord }): Promise<void>;
  upsert(input: { record: TRecord }): Promise<void>;
  update(input: { where: Partial<TRecord>; patch: Partial<TRecord> }): Promise<void>;
  delete(input: { where: Partial<TRecord> }): Promise<void>;
}

export interface IDocumentRepository<TDocument> {
  get(input: { key: Record<string, unknown> }): Promise<TDocument | null>;
  put(input: { document: TDocument }): Promise<void>;
  delete(input: { key: Record<string, unknown> }): Promise<void>;
  scanAll(): Promise<TDocument[]>;
}

export interface IModuleDataRuntime {
  getTable<TRecord extends object>(repositoryNameOrTableName: string): Promise<ITableRepository<TRecord>>;
  listTables(): Promise<ResolvedTableDefinition[]>;
  runInTransaction<TValue>(callback: (runtime: IModuleDataRuntime) => Promise<TValue>): Promise<TValue>;
}

type RegistryWriteBehindPayload = {
  tableName: string;
  repositoryName: string;
  operation: 'upsert' | 'delete';
  key: Record<string, unknown>;
  item?: Record<string, unknown>;
};

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function buildWhereClause<TRecord>(where?: Partial<TRecord>, startIndex = 1) {
  const entries = Object.entries(where ?? {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return {
      sql: '',
      params: [] as unknown[],
    };
  }

  const params: unknown[] = [];
  return {
    sql: `WHERE ${entries
      .map(([key, value]) => {
        if (value === null) {
          return `${quoteIdentifier(key)} IS NULL`;
        }

        params.push(value);
        return `${quoteIdentifier(key)} = $${startIndex + params.length - 1}`;
      })
      .join(' AND ')}`,
    params,
  };
}

function matchesWhere<TRecord>(record: TRecord, where?: Partial<TRecord>): boolean {
  if (!where) {
    return true;
  }

  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) {
      return true;
    }
    return (record as Record<string, unknown>)[key] === value;
  });
}

function definitionHasVersionColumn(definition: ResolvedTableDefinition): boolean {
  return definition.columns.some((column) => column.name === 'version');
}

function omitVersionField<TRecord>(value: Partial<TRecord> | undefined): Partial<TRecord> {
  const copy = { ...(value ?? {}) } as Partial<TRecord> & { version?: unknown };
  delete copy.version;
  return copy;
}

function ilikeEntries<TRecord>(ilike?: Partial<TRecord>): Array<[string, string]> {
  return Object.entries(ilike ?? {})
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([key, value]) => [key, String(value).trim()]);
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function matchesIlike<TRecord>(record: TRecord, ilike?: Partial<TRecord>): boolean {
  return ilikeEntries(ilike).every(([key, needle]) =>
    String((record as Record<string, unknown>)[key] ?? '').toLowerCase().includes(needle.toLowerCase()),
  );
}

function buildFilterClause<TRecord>(where?: Partial<TRecord>, ilike?: Partial<TRecord>) {
  const equality = buildWhereClause(where);
  const like = ilikeEntries(ilike);
  if (like.length === 0) return equality;
  const params = [...equality.params];
  const likeSql = like.map(([key, value]) => {
    params.push(`%${escapeIlikePattern(value)}%`);
    return `${quoteIdentifier(key)} ILIKE $${params.length} ESCAPE '\\'`;
  });
  const equalitySql = equality.sql.replace(/^WHERE\s+/u, '');
  const parts = [equalitySql, ...likeSql].filter(Boolean);
  return { sql: `WHERE ${parts.join(' AND ')}`, params };
}

export function buildFindManySql<TRecord>(tableName: string, input?: IFindManyInput<TRecord>): { sql: string; params: unknown[] } {
  const where = buildFilterClause(input?.where, input?.ilike);
  const orderSql = input?.orderBy
    ? `ORDER BY ${quoteIdentifier(String(input.orderBy.field))} ${input.orderBy.direction.toUpperCase()}`
    : '';
  const limit = sqlNonNegInt(input?.limit);
  const offset = sqlNonNegInt(input?.offset);
  const limitSql = limit ? `LIMIT ${limit}` : '';
  const offsetSql = offset ? `OFFSET ${offset}` : '';
  return {
    sql: `SELECT * FROM ${quoteIdentifier(tableName)} ${where.sql} ${orderSql} ${limitSql} ${offsetSql}`.trim(),
    params: where.params,
  };
}

export function buildCountSql<TRecord>(tableName: string, input?: IFindManyInput<TRecord>): { sql: string; params: unknown[] } {
  const where = buildFilterClause(input?.where, input?.ilike);
  return {
    sql: `SELECT COUNT(*)::int AS count FROM ${quoteIdentifier(tableName)} ${where.sql}`.trim(),
    params: where.params,
  };
}

function compareValues(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  return String(left ?? '').localeCompare(String(right ?? ''));
}

/** Postgres SQLSTATE of a unique-key violation. The memory runtime raises the same code. */
export const UNIQUE_VIOLATION = '23505';

function getPrimaryKey(definition: ResolvedTableDefinition, record: Record<string, unknown>) {
  return Object.fromEntries(definition.primaryKey.map((key) => [key, record[key]]));
}

function serializeAggregateId(key: Record<string, unknown>): string {
  return Object.entries(key)
    .map(([field, value]) => `${field}=${String(value ?? '')}`)
    .join('|');
}

async function insertRegistryOutboxRecord(
  executor: PgExecutor,
  env: AppEnv,
  definition: ResolvedTableDefinition,
  payload: RegistryWriteBehindPayload,
) {
  const outboxDefinition = await findResolvedTableDefinition('mdmOutbox', env);
  const nowIso = new Date().toISOString();
  await executor.query(
    `INSERT INTO ${quoteIdentifier(outboxDefinition.tableName)}
     ("id", "aggregateType", "aggregateId", "eventType", "payload", "attemptCount", "processedAt", "lastError", "createdAt", "updatedAt", "topic")
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11)`,
    [
      createRuntimeUuid(),
      'RegistryTable',
      `${definition.tableName}:${serializeAggregateId(payload.key)}`,
      payload.operation === 'delete' ? 'DeleteRegistryTableRecord' : 'UpsertRegistryTableRecord',
      JSON.stringify(payload),
      0,
      null,
      null,
      nowIso,
      nowIso,
      `registry.${definition.repositoryName}.write-behind`,
    ],
  );
}

class MemoryTableRepository<TRecord extends object> implements ITableRepository<TRecord> {
  public constructor(
    private readonly definition: ResolvedTableDefinition,
    private readonly records: TRecord[],
  ) {}

  public async findOne(input: { where: Partial<TRecord> }): Promise<TRecord | null> {
    assertWhereValues(this.definition.tableName, 'findOne', input.where);
    const record = this.records.find((entry) => matchesWhere(entry, input.where));
    return record ? { ...record } : null;
  }

  public async findMany(input?: IFindManyInput<TRecord>): Promise<TRecord[]> {
    const rows = this.records.filter((entry) => matchesWhere(entry, input?.where) && matchesIlike(entry, input?.ilike));
    if (input?.orderBy) {
      const { field, direction } = input.orderBy;
      rows.sort((left, right) => {
        const result = compareValues(
          (left as Record<string, unknown>)[String(field)],
          (right as Record<string, unknown>)[String(field)],
        );
        return direction === 'asc' ? result : -result;
      });
    }

    return applyFindManyWindow(rows, input).map((entry) => ({ ...entry }));
  }

  public async count(input?: IFindManyInput<TRecord>): Promise<number> {
    assertWhereValues(this.definition.tableName, 'count', input?.where);
    return this.records.filter((entry) => matchesWhere(entry, input?.where) && matchesIlike(entry, input?.ilike)).length;
  }

  public async findManyByValues<TKey extends keyof TRecord>(input: {
    field: TKey;
    values: Array<NonNullable<TRecord[TKey]>>;
    limit?: number;
  }): Promise<TRecord[]> {
    const values = new Set(input.values);
    const rows = this.records.filter((entry) =>
      values.has((entry as Record<string, unknown>)[String(input.field)] as NonNullable<TRecord[TKey]>),
    );
    const limited = input.limit ? rows.slice(0, input.limit) : rows;
    return limited.map((entry) => ({ ...entry }));
  }

  public async insert(input: { record: TRecord }): Promise<void> {
    // Like the database: a second row with the same primary key is refused (`23505`). Check and push run in one
    // step, so two concurrent inserts of one key cannot both win. Without this the memory runtime hid the defect.
    const key = getPrimaryKey(this.definition, input.record as Record<string, unknown>);
    if (this.definition.primaryKey.length > 0 && this.records.some((entry) => matchesWhere(entry, key as Partial<TRecord>))) {
      throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: UNIQUE_VIOLATION });
    }
    this.records.push({ ...input.record });
  }

  public async upsert(input: { record: TRecord }): Promise<void> {
    const key = getPrimaryKey(this.definition, input.record as Record<string, unknown>);
    const index = this.records.findIndex((entry) => matchesWhere(entry, key as Partial<TRecord>));
    if (index >= 0) {
      if (definitionHasVersionColumn(this.definition)) {
        const currentVersion = Number((this.records[index] as Record<string, unknown>).version);
        const incoming = omitVersionField(input.record);
        this.records[index] = { ...incoming, version: currentVersion + 1 } as TRecord;
        return;
      }
      this.records[index] = { ...input.record };
      return;
    }
    this.records.push({ ...input.record });
  }

  public async update(input: { where: Partial<TRecord>; patch: Partial<TRecord> }): Promise<void> {
    assertWhereValues(this.definition.tableName, 'update', input.where);
    const versioned = definitionHasVersionColumn(this.definition);
    const record = this.records.find((entry) => matchesWhere(entry, input.where));
    if (!record) {
      if (versioned) {
        const existing = this.records.find((entry) => matchesWhere(entry, omitVersionField(input.where)));
        if (existing) {
          throw new AppError('CONFLICT', 'Record version is stale', 409, {
            version: (existing as Record<string, unknown>).version,
          });
        }
      }
      throw new AppError('NOT_FOUND', 'Record not found', 404, input.where);
    }
    if (versioned) {
      Object.assign(record, omitVersionField(input.patch));
      const currentVersion = Number((record as Record<string, unknown>).version);
      (record as Record<string, unknown>).version = currentVersion + 1;
      return;
    }
    Object.assign(record, input.patch);
  }

  public async delete(input: { where: Partial<TRecord> }): Promise<void> {
    assertWhereValues(this.definition.tableName, 'delete', input.where);
    const next = this.records.filter((entry) => !matchesWhere(entry, input.where));
    this.records.length = 0;
    this.records.push(...next);
  }
}

class PostgresTableRepository<TRecord extends object> implements ITableRepository<TRecord> {
  public constructor(
    private readonly definition: ResolvedTableDefinition,
    private readonly env: AppEnv,
    private readonly executor: PgExecutor,
  ) {}

  public async findOne(input: { where: Partial<TRecord> }): Promise<TRecord | null> {
    assertWhereValues(this.definition.tableName, 'findOne', input.where);
    const where = buildWhereClause(input.where);
    const rows = await queryRows<TRecord>(
      this.executor,
      `SELECT * FROM ${quoteIdentifier(this.definition.tableName)} ${where.sql} LIMIT 1`,
      where.params,
    );
    return rows[0] ?? null;
  }

  public async findMany(input?: IFindManyInput<TRecord>): Promise<TRecord[]> {
    const query = buildFindManySql(this.definition.tableName, input);
    return queryRows<TRecord>(this.executor, query.sql, query.params);
  }

  public async count(input?: IFindManyInput<TRecord>): Promise<number> {
    assertWhereValues(this.definition.tableName, 'count', input?.where);
    const query = buildCountSql(this.definition.tableName, input);
    const rows = await queryRows<{ count: number }>(this.executor, query.sql, query.params);
    return Number(rows[0]?.count ?? 0);
  }

  public async findManyByValues<TKey extends keyof TRecord>(input: {
    field: TKey;
    values: Array<NonNullable<TRecord[TKey]>>;
    limit?: number;
  }): Promise<TRecord[]> {
    if (input.values.length === 0) {
      return [];
    }

    const limitSql = input.limit ? `LIMIT ${input.limit}` : '';
    return queryRows<TRecord>(
      this.executor,
      `SELECT * FROM ${quoteIdentifier(this.definition.tableName)}
       WHERE ${quoteIdentifier(String(input.field))} = ANY($1)
       ${limitSql}`.trim(),
      [input.values],
    );
  }

  public async insert(input: { record: TRecord }): Promise<void> {
    await this.executeMutation(input.record as Record<string, unknown>, async (executor) => {
      const entries = Object.entries(input.record);
      const columns = entries.map(([key]) => quoteIdentifier(key));
      const placeholders = entries.map((_, index) => `$${index + 1}`);
      await executor.query(
        `INSERT INTO ${quoteIdentifier(this.definition.tableName)} (${columns.join(', ')})
         VALUES (${placeholders.join(', ')})`,
        entries.map(([, value]) => value),
      );
    });
  }

  public async upsert(input: { record: TRecord }): Promise<void> {
    await this.executeMutation(input.record as Record<string, unknown>, async (executor) => {
      const versioned = definitionHasVersionColumn(this.definition);
      const entries = Object.entries(input.record);
      const columns = entries.map(([key]) => quoteIdentifier(key));
      const placeholders = entries.map((_, index) => `$${index + 1}`);
      const assignments = entries
        .filter(([key]) => !this.definition.primaryKey.includes(key) && !(versioned && key === 'version'))
        .map(([key]) => `${quoteIdentifier(key)} = EXCLUDED.${quoteIdentifier(key)}`);
      if (versioned) {
        const table = quoteIdentifier(this.definition.tableName);
        assignments.push(`${quoteIdentifier('version')} = ${table}.${quoteIdentifier('version')} + 1`);
      }
      await executor.query(
        `INSERT INTO ${quoteIdentifier(this.definition.tableName)} (${columns.join(', ')})
         VALUES (${placeholders.join(', ')})
         ON CONFLICT (${this.definition.primaryKey.map((key) => quoteIdentifier(key)).join(', ')})
         DO UPDATE SET ${assignments.join(', ')}`,
        entries.map(([, value]) => value),
      );
    });
  }

  public async update(input: { where: Partial<TRecord>; patch: Partial<TRecord> }): Promise<void> {
    assertWhereValues(this.definition.tableName, 'update', input.where);
    await this.executeMutation(undefined, async (executor) => {
      const versioned = definitionHasVersionColumn(this.definition);
      const patchEntries = Object.entries(versioned ? omitVersionField(input.patch) : input.patch)
        .filter(([, value]) => value !== undefined);
      if (patchEntries.length === 0 && !versioned) {
        return;
      }
      const where = buildWhereClause(input.where, patchEntries.length + 1);
      const setParts = patchEntries.map(([key], index) => `${quoteIdentifier(key)} = $${index + 1}`);
      if (versioned) {
        setParts.push(`${quoteIdentifier('version')} = ${quoteIdentifier('version')} + 1`);
      }
      const updated = await executor.query(
        `UPDATE ${quoteIdentifier(this.definition.tableName)} SET ${setParts.join(', ')} ${where.sql} RETURNING 1`.trim(),
        [...patchEntries.map(([, value]) => value), ...where.params],
      );
      if (versioned && updated.rows.length === 0) {
        const probe = buildWhereClause(omitVersionField(input.where));
        const rows = await queryRows<Record<string, unknown>>(
          executor,
          `SELECT ${quoteIdentifier('version')} AS version FROM ${quoteIdentifier(this.definition.tableName)} ${probe.sql} LIMIT 1`,
          probe.params,
        );
        const current = rows[0];
        if (current) {
          throw new AppError('CONFLICT', 'Record version is stale', 409, { version: current.version });
        }
        throw new AppError('NOT_FOUND', 'Record not found', 404, input.where);
      }

      if (requiresWriteBehind(this.definition)) {
        const follow = versioned ? buildWhereClause(omitVersionField(input.where)) : where;
        const rows = await queryRows<Record<string, unknown>>(
          executor,
          `SELECT * FROM ${quoteIdentifier(this.definition.tableName)} ${follow.sql} LIMIT 1`,
          follow.params,
        );
        const row = rows[0];
        if (row) {
          await insertRegistryOutboxRecord(executor, this.env, this.definition, {
            tableName: this.definition.tableName,
            repositoryName: this.definition.repositoryName,
            operation: 'upsert',
            key: getPrimaryKey(this.definition, row),
            item: row,
          });
        }
      }
    });
  }

  public async delete(input: { where: Partial<TRecord> }): Promise<void> {
    assertWhereValues(this.definition.tableName, 'delete', input.where);
    await this.executeMutation(undefined, async (executor) => {
      const where = buildWhereClause(input.where);
      const rowsToDelete = requiresWriteBehind(this.definition)
        ? await queryRows<Record<string, unknown>>(
            executor,
            `SELECT * FROM ${quoteIdentifier(this.definition.tableName)} ${where.sql}`,
            where.params,
          )
        : [];

      await executor.query(
        `DELETE FROM ${quoteIdentifier(this.definition.tableName)} ${where.sql}`.trim(),
        where.params,
      );

      for (const row of rowsToDelete) {
        await insertRegistryOutboxRecord(executor, this.env, this.definition, {
          tableName: this.definition.tableName,
          repositoryName: this.definition.repositoryName,
          operation: 'delete',
          key: getPrimaryKey(this.definition, row),
        });
      }
    });
  }

  private async executeMutation(
    record: Record<string, unknown> | undefined,
    operation: (executor: PgExecutor) => Promise<void>,
  ) {
    if (!requiresWriteBehind(this.definition)) {
      await operation(this.executor);
      return;
    }

    if ('release' in this.executor) {
      await operation(this.executor);
      if (record) {
        await insertRegistryOutboxRecord(this.executor, this.env, this.definition, {
          tableName: this.definition.tableName,
          repositoryName: this.definition.repositoryName,
          operation: 'upsert',
          key: getPrimaryKey(this.definition, record),
          item: record,
        });
      }
      return;
    }

    await withPgTransaction(this.executor, async (client) => {
      await operation(client);
      if (record) {
        await insertRegistryOutboxRecord(client, this.env, this.definition, {
          tableName: this.definition.tableName,
          repositoryName: this.definition.repositoryName,
          operation: 'upsert',
          key: getPrimaryKey(this.definition, record),
          item: record,
        });
      }
    });
  }
}

/** Same selection the migration uses: initial always, test only in the owning mode, initial wins a key clash. */
export function copyEligibleSeedRows(
  definition: ResolvedTableDefinition,
  env: Pick<AppEnv, 'projectId'>,
): Record<string, unknown>[] {
  return selectEligibleSeedRows(definition, {
    tableName: definition.tableName,
    logicalTableName: definition.logicalTableName,
    projectMode: readProjectMode(definition.projectId),
    serverMode: readProjectMode(env.projectId),
  }).map((row) => ({ ...row }));
}

/** A disposable sandbox run: initial and test rows in any mode (initial still wins a key clash). */
export function copySandboxSeedRows(definition: ResolvedTableDefinition): Record<string, unknown>[] {
  return selectEligibleSeedRows(definition, {
    tableName: definition.tableName,
    logicalTableName: definition.logicalTableName,
    projectMode: 'development',
    serverMode: 'development',
  }).map((row) => ({ ...row }));
}

class MemoryModuleDataRuntime implements IModuleDataRuntime {
  public constructor(
    private readonly env: AppEnv,
    private readonly store = new Map<string, object[]>(),
    private readonly inTx = false,
  ) {
    registerPlatformTransactionAccess(this, { inTransaction: inTx });
  }

  public async getTable<TRecord extends object>(repositoryNameOrTableName: string): Promise<ITableRepository<TRecord>> {
    const definition = await findResolvedTableDefinition(repositoryNameOrTableName, this.env);
    if (!usesPostgres(definition)) {
      throw new AppError(
        'PERSISTENCE_TABLE_UNAVAILABLE',
        'Dynamo-only tables are not available in memory runtime',
        400,
        { repositoryNameOrTableName },
      );
    }

    if (!this.store.has(definition.repositoryName)) {
      // First access only. Later edits stay in this store; a second getTable must not reseed.
      const seeded = copyEligibleSeedRows(definition, this.env) as object[];
      this.store.set(definition.repositoryName, seeded);
    }

    return new MemoryTableRepository<TRecord>(
      definition,
      this.store.get(definition.repositoryName)! as TRecord[],
    );
  }

  public async listTables(): Promise<ResolvedTableDefinition[]> {
    return loadResolvedTableDefinitions(this.env);
  }

  public async runInTransaction<TValue>(callback: (runtime: IModuleDataRuntime) => Promise<TValue>): Promise<TValue> {
    // Same store (the memory runtime has no rollback); only the flag differs, so `once` can tell it is inside one.
    return callback(this.inTx ? this : new MemoryModuleDataRuntime(this.env, this.store, true));
  }
}

class PostgresModuleDataRuntime implements IModuleDataRuntime {
  private readonly repositoryCache = new Map<string, ITableRepository<object>>();

  public constructor(
    private readonly env: AppEnv,
    private readonly executor: PgExecutor = getSharedPgPool(env),
  ) {
    const inTransaction = 'release' in executor;
    registerPlatformTransactionAccess(this, {
      inTransaction,
      ...(inTransaction
        ? { sql: { query: async (sql: string, params?: unknown[]) => ({ rows: (await executor.query(sql, params as unknown[])).rows as Array<Record<string, unknown>> }) } }
        : {}),
    });
  }

  public async getTable<TRecord extends object>(repositoryNameOrTableName: string): Promise<ITableRepository<TRecord>> {
    const definition = await findResolvedTableDefinition(repositoryNameOrTableName, this.env);
    if (!usesPostgres(definition)) {
      throw new AppError(
        'PERSISTENCE_TABLE_UNAVAILABLE',
        'Requested repository does not have a local PostgreSQL table',
        400,
        { repositoryNameOrTableName },
      );
    }

    const cacheKey = definition.repositoryName;
    const cached = this.repositoryCache.get(cacheKey);
    if (cached) {
      return cached as ITableRepository<TRecord>;
    }

    const repository = new PostgresTableRepository<TRecord>(definition, this.env, this.executor);
    this.repositoryCache.set(cacheKey, repository as ITableRepository<object>);
    return repository;
  }

  public async listTables(): Promise<ResolvedTableDefinition[]> {
    return loadResolvedTableDefinitions(this.env);
  }

  public async runInTransaction<TValue>(callback: (runtime: IModuleDataRuntime) => Promise<TValue>): Promise<TValue> {
    if ('release' in this.executor) {
      return callback(this);
    }

    return withPgTransaction(this.executor, async (client) =>
      callback(new PostgresModuleDataRuntime(this.env, client)),
    );
  }
}

export function createMemoryModuleDataRuntime(env: AppEnv): IModuleDataRuntime {
  return new MemoryModuleDataRuntime(env);
}

export function createPostgresModuleDataRuntime(
  env: AppEnv,
  executor: PgExecutor = getSharedPgPool(env),
): IModuleDataRuntime {
  return new PostgresModuleDataRuntime(env, executor);
}

const MEMORY_TABLE_STUB: ResolvedTableDefinition = {
  moduleId: 'test',
  tableName: 'test_rows',
  purpose: 'cadastro',
  description: 'in-memory table for tests',
  backupHot: false,
  storageProfile: 'postgres',
  writeMode: 'sync',
  columns: [{ name: 'id', postgresType: 'text' }],
  primaryKey: ['id'],
  version: 1,
  projectId: '0',
  repositoryName: 'test_rows',
  logicalTableName: 'test_rows',
  dynamoResolvedTableName: null,
};

/** In-memory ITableRepository without the persistence registry — fixture for tests, not a generated app. */
export function createMemoryTableRepository<TRecord extends object>(records: TRecord[]): ITableRepository<TRecord> {
  return new MemoryTableRepository(MEMORY_TABLE_STUB, records.map((row) => ({ ...row })));
}

/** Same repository the runtime uses, with a definition the caller supplies. */
export function createDefinedMemoryTableRepository<TRecord extends object>(
  definition: ResolvedTableDefinition,
  records: TRecord[],
): ITableRepository<TRecord> {
  return new MemoryTableRepository(definition, records.map((row) => ({ ...row })));
}

/** Postgres repository bound to an executor the caller already opened. */
export function createDefinedPostgresTableRepository<TRecord extends object>(
  definition: ResolvedTableDefinition,
  executor: PgExecutor,
): ITableRepository<TRecord> {
  return new PostgresTableRepository(definition, { projectId: definition.projectId } as AppEnv, executor);
}
