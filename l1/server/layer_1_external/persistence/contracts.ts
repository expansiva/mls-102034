/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/contracts.ts" enhancement="_blank" />
import type { AppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';

export type TablePurpose =
  | 'mdm'
  | 'cadastro'
  | 'transacao'
  | 'controle'
  | 'fila'
  | 'cache';

export type StorageProfile =
  | 'postgres'
  | 'postgresHotBackup'
  | 'dynamoOnly'
  | 'dynamoWithPostgresIndex';

export type TableWriteMode = 'sync' | 'writeBehind';

export interface TableColumnDefinition {
  name: string;
  postgresType: string;
  nullable?: boolean;
  defaultSql?: string;
  description?: string;
}

export type TableIndexColumnDefinition =
  | string
  | {
      name: string;
      direction?: 'asc' | 'desc';
    };

export interface TableIndexDefinition {
  name: string;
  columns: TableIndexColumnDefinition[];
  unique?: boolean;
  /** Partial-index predicate, e.g. `"namespace" = 'login'`. */
  where?: string;
}

export interface DynamoTableConfig {
  tableName?: string;
  tableNameByEnv?: Partial<Record<AppEnv['appEnv'], string>>;
  partitionKey: string;
  sortKey?: string;
  ttlField?: string;
}

export interface TableTimescaleConfig {
  hypertable: {
    timeColumn: string;
    chunkTimeInterval?: string;
  };
}

export interface ViewDefinition {
  moduleId: string;
  viewName: string;
  /** SQL statements executed in order after all tables and hypertables are created. */
  statements: string[];
}

export interface TableDefinition {
  moduleId: string;
  repositoryName?: string;
  tableName: string;
  tableNameByEnv?: Partial<Record<AppEnv['appEnv'], string>>;
  purpose: TablePurpose;
  description: string;
  backupHot: boolean;
  storageProfile: StorageProfile;
  writeMode: TableWriteMode;
  columns: TableColumnDefinition[];
  primaryKey: string[];
  indexes?: TableIndexDefinition[];
  postgres?: {
    unlogged?: boolean;
  };
  timescale?: TableTimescaleConfig;
  dynamo?: DynamoTableConfig;
  retentionDays?: number;
  version: number;
  // Legacy mock rows. Always test-purpose: applied only in test modes, never promoted to initial.
  // Keyed by column name; JSONB columns take plain objects.
  seedRows?: Array<Record<string, unknown>>;
}

export type SeedPurpose = 'initial' | 'test';

/** Seed rows shipped in a separate file inside the module's tableDefsDir (so generated
 *  table definitions stay untouched). Discovered by shape, like TableDefinition.
 *  `purpose` omitted means test, so existing exports stay valid. */
export interface TableSeedRows {
  seedFor: string; // repositoryName or tableName of the target TableDefinition
  purpose?: SeedPurpose;
  rows: Array<Record<string, unknown>>;
}

/** Provenance of one seed export after it is attached to a resolved table. */
export interface SeedExportOrigin {
  purpose: SeedPurpose;
  source: string;
  projectId: string;
  moduleId: string;
  seedFor: string;
}

/** Test rows a platform table received from one declaring project and module. */
export interface TestSeedGroup {
  projectId: string;
  moduleId: string;
  rows: Array<Record<string, unknown>>;
}

export interface ResolvedTableDefinition extends TableDefinition {
  projectId: string;
  repositoryName: string;
  // Physical table name (`tableName`) namespaced per client project (and, since 31/08/2026, per
  // module). `logicalTableName` is the unprefixed entity name, kept as a lookup key so
  // `getTable('order')` / a `seedFor: 'order'` still resolve after the physical name becomes
  // `mls<projectId>_<module>_order`.
  logicalTableName: string;
  dynamoResolvedTableName: string | null;
  /** Initial-purpose rows only. Absent on tables that received none. Not part of the schema snapshot. */
  initialSeedRows?: Array<Record<string, unknown>>;
  /** Export groups attached to this table, initial and test, with the module that exported each one. */
  seedOrigins?: SeedExportOrigin[];
  /** Platform test seeds, grouped by the project and module that declared them. */
  testSeedGroups?: TestSeedGroup[];
}

/** Column fields the Postgres rebuild materializes. Seed rows are not part of the snapshot. */
export interface SchemaSnapshotColumn {
  name: string;
  postgresType: string;
  nullable: boolean;
  defaultSql: string | null;
}

export interface SchemaSnapshotIndex {
  name: string;
  columns: Array<{ name: string; direction: 'asc' | 'desc' }>;
  unique: boolean;
  where: string | null;
}

export interface SchemaSnapshot {
  id: string;
  hash: string;
  appliedAt: string;
  tables: Array<{
    projectId: string;
    moduleId: string;
    repositoryName: string;
    tableName: string;
    storageProfile: StorageProfile;
    backupHot: boolean;
    dynamoTableName: string | null;
    version: number;
    columns: SchemaSnapshotColumn[];
    /** rt348: the primary key and the indexes are part of the hash, so a change of only those reaches the in-place migration. */
    primaryKey: string[];
    indexes: SchemaSnapshotIndex[];
    /** Only when set: a table that is not UNLOGGED / not a hypertable hashes as before this field. */
    unlogged?: true;
    timescale?: { timeColumn: string; chunkTimeInterval: string | null };
  }>;
}

export function resolveRepositoryName(definition: TableDefinition): string {
  return definition.repositoryName ?? definition.tableName;
}

export function resolveDynamoTableName(
  definition: TableDefinition,
  env: Pick<AppEnv, 'appEnv'>,
): string | null {
  if (!definition.dynamo) {
    return null;
  }

  return (
    definition.dynamo.tableNameByEnv?.[env.appEnv] ??
    definition.dynamo.tableName ??
    null
  );
}

export function resolvePostgresTableName(
  definition: TableDefinition,
  env: Pick<AppEnv, 'appEnv'>,
): string {
  return definition.tableNameByEnv?.[env.appEnv] ?? definition.tableName;
}

/** A project is namespaced when it owns application (client) tables. Platform tables live in
 *  master-backend / lib projects and stay on their canonical, shared names. */
export function isClientProjectType(projectType: string | undefined): boolean {
  return projectType === 'client';
}

/** Physical-name prefix for a client project. `mls` keeps the identifier unquoted-safe in Postgres
 *  (a bare `102051_order` would require quoting everywhere), and readable. */
export function projectTableNamespacePrefix(projectId: string): string {
  return `mls${projectId}_`;
}

/** Lowercased module token used as the physical-name prefix. `listaAssinatura3` → `listaassinatura3_`.
 *  Keep in sync with `moduleTableNamespacePrefix` in mls-102021 (l2 cannot import this file). */
export function moduleTableNamespacePrefix(moduleId: string): string {
  const token = moduleId.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  return token ? `${token}_` : '';
}

/** Strip the module prefix CB now emits on `tableName`, so lookup stays `petition_signature`.
 *  Idempotent on older tables that were generated without the prefix. */
export function logicalTableNameFromEmitted(emittedName: string, moduleId: string): string {
  const prefix = moduleTableNamespacePrefix(moduleId);
  const name = emittedName.toLowerCase();
  return prefix && name.startsWith(prefix) ? name.slice(prefix.length) : emittedName;
}

/** Lookup keys: repositoryName, unprefixed logical name, physical name, and the CB-emitted
 *  (module-prefixed, pre-project) name adapters copy from TableDefinition.tableName. */
export function matchesTableLookup(
  definition: Pick<ResolvedTableDefinition, 'repositoryName' | 'logicalTableName' | 'tableName' | 'projectId'>,
  key: string,
): boolean {
  if (definition.repositoryName === key || definition.logicalTableName === key || definition.tableName === key) {
    return true;
  }
  const prefix = projectTableNamespacePrefix(definition.projectId);
  return prefix.length > 0 && definition.tableName.startsWith(prefix) && definition.tableName.slice(prefix.length) === key;
}

/**
 * Namespaces a physical storage name (Postgres table or DynamoDB table) with the owning project when
 * that project owns application tables, so several client projects can share one database/schema on a
 * VM without colliding on generic names (`order`, `daily_shift`, ...). Platform tables (mdm_*, monitor,
 * _schema_migrations) belong to master/lib projects and are left on their canonical names. Idempotent:
 * a name already carrying the prefix is returned unchanged.
 */
export function applyProjectTableNamespace(
  physicalName: string,
  projectId: string,
  projectType: string | undefined,
): string {
  if (!isClientProjectType(projectType)) {
    return physicalName;
  }
  const prefix = projectTableNamespacePrefix(projectId);
  return physicalName.startsWith(prefix) ? physicalName : `${prefix}${physicalName}`;
}

export function usesPostgres(definition: TableDefinition): boolean {
  return definition.storageProfile !== 'dynamoOnly';
}

export function usesDynamo(definition: TableDefinition): boolean {
  return (
    definition.storageProfile === 'dynamoOnly' ||
    definition.storageProfile === 'postgresHotBackup' ||
    definition.storageProfile === 'dynamoWithPostgresIndex'
  );
}

export function requiresWriteBehind(definition: TableDefinition): boolean {
  return definition.writeMode === 'writeBehind' && definition.storageProfile === 'postgresHotBackup';
}
