/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/seedApplier.ts" enhancement="_blank" />
import type { ProjectMode } from '/_102034_/l1/server/layer_1_external/config/projectMode.js';
import type { ResolvedTableDefinition, TestSeedGroup } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import { usesPostgres } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import {
  isPlatformSeedTable,
  isTestSeedEligible,
  seedDecisionFor,
  selectEligibleSeedRows,
  type SeedModeInput,
} from '/_102034_/l1/server/layer_1_external/persistence/seedPolicy.js';

export interface SeedApplyCounts {
  initialInserted: number;
  initialConflicts: number;
  testInserted: number;
}

export interface SeedApplyInput {
  projectMode: (projectId: string) => ProjectMode;
  /** Physical names created by this rebuild. A new table keeps the insert without ON CONFLICT. */
  rebuiltTableNames: ReadonlySet<string>;
  /**
   * `plan.rebuild` lists moduleId only (`moduleIdsOf` drops the project).
   * A platform group matches that moduleId.
   */
  rebuildModuleIds: ReadonlySet<string>;
}

interface Queryable {
  query(sql: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

/** JSONB is sent as text. Array columns keep the JS array so node-pg binds the array type. */
export function serializeSeedValue(postgresType: string, value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return postgresType.endsWith('[]') ? value : JSON.stringify(value);
}

export function buildSeedInsertSql(
  tableName: string,
  columnNames: string[],
  purpose: 'initial' | 'test',
  onConflict?: boolean,
): string {
  const columns = columnNames.map((name) => quoteIdentifier(name)).join(', ');
  const placeholders = columnNames.map((_, index) => `$${index + 1}`).join(', ');
  const conflict = (onConflict ?? purpose === 'initial') ? ' ON CONFLICT DO NOTHING' : '';
  return `INSERT INTO ${quoteIdentifier(tableName)} (${columns}) VALUES (${placeholders})${conflict}`;
}

function modeInput(definition: ResolvedTableDefinition, input: SeedApplyInput): SeedModeInput {
  return {
    tableName: definition.tableName,
    logicalTableName: definition.logicalTableName,
    projectMode: input.projectMode(definition.projectId),
  };
}

/** Declared groups, plus inline seedRows that no group already carries (the table's own legacy rows). */
export function platformTestGroups(definition: ResolvedTableDefinition): TestSeedGroup[] {
  if (!isPlatformSeedTable(definition)) {
    return [];
  }
  const declared = definition.testSeedGroups ?? [];
  const covered = new Set(declared.flatMap((group) => group.rows.map((row) => JSON.stringify(row))));
  const own = (definition.seedRows ?? []).filter((row) => !covered.has(JSON.stringify(row)));
  if (own.length === 0) {
    return declared;
  }
  return [...declared, { projectId: definition.projectId, moduleId: definition.moduleId, rows: own }];
}

function eligibleTestRows(
  definition: ResolvedTableDefinition,
  rows: ReadonlyArray<Record<string, unknown>>,
  projectMode: ProjectMode,
): Record<string, unknown>[] {
  const selected = selectEligibleSeedRows(
    { ...definition, seedRows: [...rows] },
    {
      tableName: definition.tableName,
      logicalTableName: definition.logicalTableName,
      projectMode,
    },
  );
  return selected.slice(definition.initialSeedRows?.length ?? 0);
}

function bindRow(
  definition: ResolvedTableDefinition,
  row: Record<string, unknown>,
): { names: string[]; values: unknown[] } | null {
  const columns = definition.columns.filter((column) => row[column.name] !== undefined);
  if (columns.length === 0) {
    return null;
  }
  return {
    names: columns.map((column) => column.name),
    values: columns.map((column) => serializeSeedValue(column.postgresType, row[column.name])),
  };
}

function initialOrigin(definition: ResolvedTableDefinition): string {
  const sources = (definition.seedOrigins ?? [])
    .filter((origin) => origin.purpose === 'initial')
    .map((origin) => origin.source);
  return sources.length > 0 ? sources.join(', ') : 'unknown';
}

/**
 * Writes initial rows for every Postgres table. Test rows follow the declaring project's mode.
 * A client table is seeded only when this rebuild created it. A platform group is also seeded
 * when its module is in `rebuildModuleIds`. An existing platform table uses ON CONFLICT DO NOTHING
 * and never updates a row. A test row that collides with initial is omitted before INSERT.
 */
export async function applySeedRows(
  pool: Queryable,
  definitions: ResolvedTableDefinition[],
  input: SeedApplyInput,
): Promise<SeedApplyCounts> {
  const counts: SeedApplyCounts = { initialInserted: 0, initialConflicts: 0, testInserted: 0 };
  const postgres = definitions.filter((definition) => usesPostgres(definition));

  for (const definition of postgres) {
    const initial = definition.initialSeedRows ?? [];
    if (initial.length === 0) {
      continue;
    }
    for (const row of initial) {
      const bound = bindRow(definition, row);
      if (!bound) {
        continue;
      }
      const sql = buildSeedInsertSql(definition.tableName, bound.names, 'initial');
      let rowCount: number | null;
      try {
        const result = await pool.query(sql, bound.values);
        rowCount = result.rowCount;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `initial seed failed for "${definition.tableName}" (origin ${initialOrigin(definition)}): ${message}`,
          { cause: error },
        );
      }
      if (rowCount && rowCount > 0) {
        counts.initialInserted += rowCount;
      } else {
        counts.initialConflicts += 1;
      }
    }
  }

  for (const definition of postgres) {
    if (isPlatformSeedTable(definition)) {
      await applyPlatformTestGroups(pool, definition, input, counts);
      continue;
    }
    if (!input.rebuiltTableNames.has(definition.tableName)) {
      continue;
    }
    const modes = modeInput(definition, input);
    const decision = seedDecisionFor({
      tableName: definition.tableName,
      logicalTableName: definition.logicalTableName,
      projectMode: modes.projectMode,
      projectId: definition.projectId,
      moduleId: definition.moduleId,
    });
    console.info(`[seedApplier] ${decision.reason}`);
    if (!isTestSeedEligible(modes)) {
      continue;
    }
    const eligible = selectEligibleSeedRows(definition, modes);
    const testRows = eligible.slice(definition.initialSeedRows?.length ?? 0);
    await insertTestRows(pool, definition, testRows, false, counts);
  }

  return counts;
}

async function applyPlatformTestGroups(
  pool: Queryable,
  definition: ResolvedTableDefinition,
  input: SeedApplyInput,
  counts: SeedApplyCounts,
): Promise<void> {
  const created = input.rebuiltTableNames.has(definition.tableName);
  for (const group of platformTestGroups(definition)) {
    if (group.rows.length === 0) {
      continue;
    }
    const mode = input.projectMode(group.projectId);
    const decision = seedDecisionFor({
      tableName: definition.tableName,
      logicalTableName: definition.logicalTableName,
      projectMode: mode,
      projectId: group.projectId,
      moduleId: group.moduleId,
    });
    const enters = decision.apply && (created || input.rebuildModuleIds.has(group.moduleId));
    if (!enters) {
      const reason = decision.apply
        ? `skipped seed for platform table "${definition.tableName}" from ${group.projectId}/${group.moduleId}: table already exists and ${group.moduleId} is not in this rebuild`
        : decision.reason;
      console.info(`[seedApplier] ${reason}`);
      continue;
    }
    console.info(`[seedApplier] ${decision.reason}`);
    await insertTestRows(pool, definition, eligibleTestRows(definition, group.rows, mode), !created, counts);
  }
}

async function insertTestRows(
  pool: Queryable,
  definition: ResolvedTableDefinition,
  rows: ReadonlyArray<Record<string, unknown>>,
  onConflict: boolean,
  counts: SeedApplyCounts,
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  try {
    for (const row of rows) {
      const bound = bindRow(definition, row);
      if (!bound) {
        continue;
      }
      const result = await pool.query(
        buildSeedInsertSql(definition.tableName, bound.names, 'test', onConflict),
        bound.values,
      );
      if (result.rowCount && result.rowCount > 0) {
        counts.testInserted += result.rowCount;
      }
    }
  } catch (error) {
    console.warn(
      `[seedApplier] test seed failed for "${definition.tableName}":`,
      error instanceof Error ? error.message : error,
    );
  }
}
