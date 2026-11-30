/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/schemaMigrationPlan.ts" enhancement="_blank" />
/**
 * rt348 — the plan that migrates the tables of a module IN PLACE, without losing rows.
 *
 * Pure: no database. The caller reads what exists (`information_schema`, `pg_index`, `pg_class`) into `ExistingTable[]`,
 * hands the definitions it wants (`NextTable[]`, indexes already sanitized) and gets the ordered steps, or the reason
 * the module must stop untouched. The steps carry the RESOLVED type (`TEXT`, `NUMERIC`, …), the one `registry.ts`
 * (`normalizePostgresType`) writes; the existing type is compared in its canonical form (`canonicalPgType`).
 *
 * What the plan cannot know (a cast that fails on a value, a NOT NULL over nulls, a unique index over duplicates) is
 * found by Postgres when the step runs: the transaction of the module rolls back and the caller reports the code.
 */
import type { ResolvedTableDefinition, TableColumnDefinition, TableIndexColumnDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';

export interface ExistingColumn {
  name: string;
  /** `format_type(atttypid, atttypmod)`: `numeric(20,2)`, `timestamp with time zone`, `text`. */
  type: string;
  nullable: boolean;
  /** `pg_get_expr` of the default, or null. */
  defaultSql: string | null;
}

export interface ExistingIndex {
  name: string;
  unique: boolean;
  /** `col` or `col desc`, in order. The primary key is not listed here. */
  columns: string[];
  where: string | null;
}

export interface ExistingTable {
  name: string;
  columns: ExistingColumn[];
  primaryKey: string[];
  unlogged: boolean;
  /** The time column when the table is a Timescale hypertable. */
  hypertableTimeColumn: string | null;
  rowCount: number;
  indexes: ExistingIndex[];
}

export type NextTable = Pick<ResolvedTableDefinition, 'tableName' | 'columns' | 'primaryKey' | 'indexes' | 'postgres' | 'timescale'>;

export type MigrationStep =
  | { kind: 'createTable'; table: string; definition: NextTable }
  | { kind: 'addColumn'; table: string; column: TableColumnDefinition }
  | { kind: 'alterType'; table: string; column: string; from: string; to: string }
  | { kind: 'dropNotNull'; table: string; column: string }
  | { kind: 'setNotNull'; table: string; column: string }
  | { kind: 'setDefault'; table: string; column: string; defaultSql: string }
  | { kind: 'dropDefault'; table: string; column: string }
  | { kind: 'dropIndex'; table: string; index: string }
  | { kind: 'createIndex'; table: string; index: string; unique: boolean; columns: TableIndexColumnDefinition[]; where?: string }
  /** Nothing runs: the column left the definition and stays, with its data. */
  | { kind: 'orphanColumn'; table: string; column: string };

export type MigrationStopCode = 'reset' | 'notNullWithoutDefault';

export interface MigrationStop {
  code: MigrationStopCode;
  table: string;
  column?: string;
  /** English, one line, no row values. */
  reason: string;
}

export type MigrationPlan = { ok: true; steps: MigrationStep[] } | { ok: false; stop: MigrationStop };

const TYPE_ALIASES: Record<string, string> = {
  timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp without time zone',
  int: 'integer',
  int4: 'integer',
  int8: 'bigint',
  int2: 'smallint',
  bool: 'boolean',
  decimal: 'numeric',
  json: 'json',
  varchar: 'character varying',
  char: 'character',
};

/** One spelling per type: `TIMESTAMPTZ` and `timestamp with time zone`, `numeric(20,2)` and `NUMERIC(20, 2)` are the same. */
export function canonicalPgType(type: string): string {
  const text = type.trim().toLowerCase().replace(/\s+/gu, ' ');
  const match = /^([a-z][a-z0-9 ]*?)\s*(\(\s*\d+\s*(?:,\s*\d+\s*)?\))?(\s*\[\])?$/u.exec(text);
  if (!match) return text;
  const base = TYPE_ALIASES[match[1] as string] ?? (match[1] as string);
  const modifier = (match[2] ?? '').replace(/\s+/gu, '');
  return `${base}${modifier}${match[3] ? '[]' : ''}`;
}

/** `'x'::text` and `'x'` are the same default; so are `NOW()` and `now()`. Compared case-insensitively. */
export function canonicalDefault(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  let text = value.trim().replace(/::\s*[a-z][a-z0-9 ]*(\(\s*\d+\s*(,\s*\d+\s*)?\))?(\[\])?\s*$/giu, '').trim();
  while (/^\(.*\)$/u.test(text) && balanced(text.slice(1, -1))) text = text.slice(1, -1).trim();
  return text.toLowerCase().replace(/\s+/gu, ' ');
}

function balanced(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

/** `CREATE UNIQUE INDEX name ON public.t USING btree (a, b DESC) WHERE (x)` → what the plan compares. Null when it is not a btree-like definition. */
export function parseIndexDef(definition: string): Omit<ExistingIndex, 'name'> | null {
  const head = /^CREATE (UNIQUE )?INDEX \S+ ON \S+(?: USING \w+)? \(/su.exec(definition.trim());
  if (!head) return null;
  const text = definition.trim();
  const start = head[0].length;
  let depth = 1;
  let end = start;
  while (end < text.length && depth > 0) {
    if (text[end] === '(') depth += 1;
    if (text[end] === ')') depth -= 1;
    end += 1;
  }
  if (depth !== 0) return null;
  const columns = splitTopLevel(text.slice(start, end - 1)).map((part) => part.replace(/"/gu, '').replace(/\s+ASC$/iu, '').replace(/\s+DESC$/iu, ' desc').trim().toLowerCase());
  const rest = /^\s*WHERE (.*)$/su.exec(text.slice(end));
  return { unique: head[1] !== undefined, columns, where: rest ? canonicalWhere(rest[1] as string) : null };
}

function canonicalWhere(value: string): string {
  let text = value.trim();
  while (/^\(.*\)$/u.test(text) && balanced(text.slice(1, -1))) text = text.slice(1, -1).trim();
  return text.replace(/::\s*[a-z][a-z0-9 ]*/giu, '').replace(/["()\s]/gu, '').toLowerCase();
}

function nextIndexColumns(columns: TableIndexColumnDefinition[]): string[] {
  return columns.map((column) => (typeof column === 'string' ? column : `${column.name}${column.direction === 'desc' ? ' desc' : ''}`).toLowerCase());
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, i) => item === right[i]);
}

const stop = (code: MigrationStopCode, table: string, reason: string, column?: string): MigrationPlan => ({
  ok: false,
  stop: { code, table, reason, ...(column ? { column } : {}) },
});

function planTable(existing: ExistingTable, next: NextTable): MigrationStep[] | MigrationStop {
  const table = next.tableName;
  const fail = (code: MigrationStopCode, reason: string, column?: string): MigrationStop => ({ code, table, reason, ...(column ? { column } : {}) });

  if (!sameList(existing.primaryKey, next.primaryKey)) {
    return fail('reset', `reset required: the primary key changed (${existing.primaryKey.join(', ') || 'none'} -> ${next.primaryKey.join(', ') || 'none'})`);
  }
  if (existing.unlogged !== (next.postgres?.unlogged === true)) {
    return fail('reset', `reset required: the table ${next.postgres?.unlogged ? 'became' : 'stopped being'} UNLOGGED`);
  }
  const wantedTime = next.timescale?.hypertable.timeColumn ?? null;
  if (existing.hypertableTimeColumn !== wantedTime) {
    return fail('reset', `reset required: the Timescale hypertable changed (${existing.hypertableTimeColumn ?? 'none'} -> ${wantedTime ?? 'none'})`);
  }

  const steps: MigrationStep[] = [];
  const byName = new Map(existing.columns.map((column) => [column.name, column]));
  const wantedNames = new Set(next.columns.map((column) => column.name));

  for (const column of next.columns) {
    const current = byName.get(column.name);
    // as `buildCreateTableSql`: a column is NOT NULL unless it says `nullable: true`
    const nullable = column.nullable === true;
    const wantedDefault = column.defaultSql ?? null;
    if (!current) {
      if (!nullable && wantedDefault === null && existing.rowCount > 0) {
        return fail('notNullWithoutDefault', `new column is NOT NULL without DEFAULT and the table has ${existing.rowCount} rows`, column.name);
      }
      steps.push({ kind: 'addColumn', table, column });
      continue;
    }
    const typeChanged = canonicalPgType(current.type) !== canonicalPgType(column.postgresType);
    const hadDefault = current.defaultSql !== null;
    // A default that cannot be cast to the new type would stop the ALTER: it goes first, and comes back after.
    if (typeChanged && hadDefault) steps.push({ kind: 'dropDefault', table, column: column.name });
    if (typeChanged) steps.push({ kind: 'alterType', table, column: column.name, from: current.type, to: column.postgresType });
    if (current.nullable !== nullable) {
      steps.push({ kind: nullable ? 'dropNotNull' : 'setNotNull', table, column: column.name });
    }
    const defaultChanged = canonicalDefault(current.defaultSql) !== canonicalDefault(wantedDefault);
    if (wantedDefault !== null && (defaultChanged || (typeChanged && hadDefault))) {
      steps.push({ kind: 'setDefault', table, column: column.name, defaultSql: wantedDefault });
    } else if (wantedDefault === null && hadDefault && !typeChanged) {
      steps.push({ kind: 'dropDefault', table, column: column.name });
    }
  }
  for (const column of existing.columns) {
    if (!wantedNames.has(column.name)) steps.push({ kind: 'orphanColumn', table, column: column.name });
  }

  const wantedIndexes = new Map((next.indexes ?? []).map((index) => [index.name, index]));
  for (const index of existing.indexes) {
    const wanted = wantedIndexes.get(index.name);
    if (!wanted) {
      steps.push({ kind: 'dropIndex', table, index: index.name });
      continue;
    }
    const same = index.unique === (wanted.unique === true)
      && sameList(index.columns, nextIndexColumns(wanted.columns))
      && (index.where ?? '') === (wanted.where ? canonicalWhere(wanted.where) : '');
    if (!same) steps.push({ kind: 'dropIndex', table, index: index.name });
  }
  const droppedNames = new Set(steps.filter((step) => step.kind === 'dropIndex').map((step) => (step as { index: string }).index));
  const keptNames = new Set(existing.indexes.map((index) => index.name).filter((name) => !droppedNames.has(name)));
  for (const index of next.indexes ?? []) {
    if (keptNames.has(index.name)) continue;
    steps.push({
      kind: 'createIndex',
      table,
      index: index.name,
      unique: index.unique === true,
      columns: index.columns,
      ...(index.where ? { where: index.where } : {}),
    });
  }
  return steps;
}

/**
 * The steps that take the existing tables of ONE module to the new definitions, in the order they must run, or the
 * reason to stop (and touch nothing). A table that does not exist is created; a column that left the definition stays.
 */
export function planModuleMigration(existing: ExistingTable[], next: NextTable[]): MigrationPlan {
  const byName = new Map(existing.map((table) => [table.name, table]));
  const steps: MigrationStep[] = [];
  for (const definition of next) {
    const current = byName.get(definition.tableName);
    if (!current) {
      steps.push({ kind: 'createTable', table: definition.tableName, definition });
      continue;
    }
    const planned = planTable(current, definition);
    if (!Array.isArray(planned)) return stop(planned.code, planned.table, planned.reason, planned.column);
    steps.push(...planned);
  }
  return { ok: true, steps };
}

/** The log line of a step: `[schema] migrate <table>: <action>` (the caller prefixes). */
export function describeMigrationStep(step: MigrationStep): string {
  switch (step.kind) {
    case 'createTable': return 'create table';
    case 'addColumn': return `add column ${step.column.name} ${step.column.postgresType}`;
    case 'alterType': return `alter column ${step.column} type ${step.from} -> ${step.to}`;
    case 'dropNotNull': return `drop not null ${step.column}`;
    case 'setNotNull': return `set not null ${step.column}`;
    case 'setDefault': return `set default ${step.column}`;
    case 'dropDefault': return `drop default ${step.column}`;
    case 'dropIndex': return `drop index ${step.index}`;
    case 'createIndex': return `create ${step.unique ? 'unique ' : ''}index ${step.index}`;
    case 'orphanColumn': return `orphan column ${step.column} (kept, with its data)`;
  }
}

/** Steps that change the database. An orphan column is only reported. */
export function isExecutableStep(step: MigrationStep): boolean {
  return step.kind !== 'orphanColumn';
}
