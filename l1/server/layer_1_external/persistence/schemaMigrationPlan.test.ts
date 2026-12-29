/// <mls fileReference="_102034_/l1/server/layer_1_external/persistence/schemaMigrationPlan.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalDefault,
  canonicalPgType,
  describeMigrationStep,
  parseIndexDef,
  planModuleMigration,
  type ExistingTable,
  type NextTable,
} from '/_102034_/l1/server/layer_1_external/persistence/schemaMigrationPlan.js';

const T = 'mls1_comanda_item';

function existing(overrides: Partial<ExistingTable> = {}): ExistingTable {
  return {
    name: T,
    columns: [
      { name: 'id', type: 'text', nullable: false, defaultSql: null },
      { name: 'price', type: 'text', nullable: false, defaultSql: null },
    ],
    primaryKey: ['id'],
    unlogged: false,
    hypertableTimeColumn: null,
    rowCount: 3,
    indexes: [],
    ...overrides,
  };
}

function next(overrides: Partial<NextTable> = {}): NextTable {
  return {
    tableName: T,
    columns: [
      { name: 'id', postgresType: 'TEXT' },
      { name: 'price', postgresType: 'TEXT' },
    ],
    primaryKey: ['id'],
    ...overrides,
  };
}

const stepsOf = (plan: ReturnType<typeof planModuleMigration>) => {
  assert.equal(plan.ok, true, JSON.stringify(plan));
  return plan.ok ? plan.steps : [];
};

test('rt348: nothing changed is no step', () => {
  assert.deepEqual(stepsOf(planModuleMigration([existing()], [next()])), []);
});

test('rt348: a new table is created', () => {
  const steps = stepsOf(planModuleMigration([], [next()]));
  assert.deepEqual(steps.map((step) => step.kind), ['createTable']);
});

test('rt348: a new nullable column, or one with a DEFAULT, is added', () => {
  const steps = stepsOf(planModuleMigration([existing()], [next({
    columns: [
      { name: 'id', postgresType: 'TEXT' },
      { name: 'price', postgresType: 'TEXT' },
      { name: 'note', postgresType: 'TEXT', nullable: true },
      { name: 'qty', postgresType: 'INTEGER', defaultSql: '1' },
    ],
  })]));
  assert.deepEqual(steps.map((step) => `${step.kind}:${(step as { column: { name: string } }).column.name}`), ['addColumn:note', 'addColumn:qty']);
});

test('rt348: a new NOT NULL column without DEFAULT stops when the table has rows, and is added when it is empty', () => {
  const definition = next({ columns: [{ name: 'id', postgresType: 'TEXT' }, { name: 'price', postgresType: 'TEXT' }, { name: 'tax', postgresType: 'NUMERIC' }] });
  const stopped = planModuleMigration([existing()], [definition]);
  assert.equal(stopped.ok, false);
  if (!stopped.ok) {
    assert.equal(stopped.stop.code, 'notNullWithoutDefault');
    assert.equal(stopped.stop.table, T);
    assert.equal(stopped.stop.column, 'tax');
    assert.match(stopped.stop.reason, /NOT NULL without DEFAULT and the table has 3 rows/u);
  }
  assert.deepEqual(stepsOf(planModuleMigration([existing({ rowCount: 0 })], [definition])).map((step) => step.kind), ['addColumn']);
});

test('rt348: TEXT -> NUMERIC is an ALTER TYPE with the resolved type', () => {
  const steps = stepsOf(planModuleMigration([existing()], [next({ columns: [{ name: 'id', postgresType: 'TEXT' }, { name: 'price', postgresType: 'NUMERIC' }] })]));
  assert.deepEqual(steps, [{ kind: 'alterType', table: T, column: 'price', from: 'text', to: 'NUMERIC' }]);
  assert.equal(describeMigrationStep(steps[0] as never), 'alter column price type text -> NUMERIC');
});

test('rt348: the same type spelled differently is no change', () => {
  const current = existing({ columns: [
    { name: 'id', type: 'text', nullable: false, defaultSql: null },
    { name: 'at', type: 'timestamp with time zone', nullable: false, defaultSql: null },
    { name: 'total', type: 'numeric(20,2)', nullable: false, defaultSql: null },
  ] });
  const definition = next({ columns: [{ name: 'id', postgresType: 'TEXT' }, { name: 'at', postgresType: 'TIMESTAMPTZ' }, { name: 'total', postgresType: 'NUMERIC(20, 2)' }] });
  assert.deepEqual(stepsOf(planModuleMigration([current], [definition])), []);
  assert.equal(canonicalPgType('INT'), 'integer');
  assert.equal(canonicalPgType('VARCHAR(20)'), 'character varying(20)');
  assert.equal(canonicalPgType('numeric'), 'numeric');
});

test('rt348: nullability and default changes', () => {
  const current = existing({ columns: [
    { name: 'id', type: 'text', nullable: false, defaultSql: null },
    { name: 'a', type: 'text', nullable: false, defaultSql: null },
    { name: 'b', type: 'text', nullable: true, defaultSql: null },
    { name: 'c', type: 'text', nullable: true, defaultSql: "'x'::text" },
    { name: 'd', type: 'integer', nullable: true, defaultSql: '1' },
    { name: 'e', type: 'integer', nullable: true, defaultSql: '1' },
  ] });
  const definition = next({ columns: [
    { name: 'id', postgresType: 'TEXT' },
    { name: 'a', postgresType: 'TEXT', nullable: true },
    { name: 'b', postgresType: 'TEXT' },
    { name: 'c', postgresType: 'TEXT', nullable: true, defaultSql: "'x'" },
    { name: 'd', postgresType: 'INTEGER', nullable: true, defaultSql: '2' },
    { name: 'e', postgresType: 'INTEGER', nullable: true },
  ] });
  assert.deepEqual(stepsOf(planModuleMigration([current], [definition])).map(describeMigrationStep), [
    'drop not null a',
    'set not null b',
    'set default d',
    'drop default e',
  ]);
});

test('rt348: a type change takes the default off first and puts it back', () => {
  const current = existing({ columns: [{ name: 'id', type: 'text', nullable: false, defaultSql: null }, { name: 'price', type: 'text', nullable: false, defaultSql: "'0'::text" }] });
  const definition = next({ columns: [{ name: 'id', postgresType: 'TEXT' }, { name: 'price', postgresType: 'NUMERIC', defaultSql: '0' }] });
  assert.deepEqual(stepsOf(planModuleMigration([current], [definition])).map((step) => step.kind), ['dropDefault', 'alterType', 'setDefault']);
});

test('rt348: a column that left the definition stays (orphan), with no executable step', () => {
  const steps = stepsOf(planModuleMigration([existing()], [next({ columns: [{ name: 'id', postgresType: 'TEXT' }] })]));
  assert.deepEqual(steps, [{ kind: 'orphanColumn', table: T, column: 'price' }]);
  assert.match(describeMigrationStep(steps[0] as never), /orphan column price \(kept, with its data\)/u);
});

test('rt348: a changed primary key, UNLOGGED or hypertable stops with "reset required"', () => {
  const pk = planModuleMigration([existing()], [next({ primaryKey: ['id', 'price'] })]);
  const unlogged = planModuleMigration([existing()], [next({ postgres: { unlogged: true } })]);
  const hyper = planModuleMigration([existing()], [next({ timescale: { hypertable: { timeColumn: 'at' } } })]);
  for (const plan of [pk, unlogged, hyper]) {
    assert.equal(plan.ok, false);
    if (!plan.ok) {
      assert.equal(plan.stop.code, 'reset');
      assert.match(plan.stop.reason, /^reset required: /u);
    }
  }
  const unloggedBack = planModuleMigration([existing({ unlogged: true })], [next()]);
  assert.equal(unloggedBack.ok, false);
});

test('rt348: a stop in one table stops the module, whatever the other tables would do', () => {
  const other = { ...existing({ name: 'mls1_comanda_other' }) };
  const plan = planModuleMigration([existing(), other], [
    next({ columns: [{ name: 'id', postgresType: 'TEXT' }, { name: 'price', postgresType: 'NUMERIC' }] }),
    next({ tableName: 'mls1_comanda_other', primaryKey: ['price'] }),
  ]);
  assert.equal(plan.ok, false);
});

test('rt348: indexes — new, changed and gone', () => {
  const current = existing({ indexes: [
    { name: 'ix_keep', unique: false, columns: ['price'], where: null },
    { name: 'ix_change', unique: false, columns: ['price'], where: null },
    { name: 'ix_gone', unique: false, columns: ['id'], where: null },
  ] });
  const steps = stepsOf(planModuleMigration([current], [next({ indexes: [
    { name: 'ix_keep', columns: ['price'] },
    { name: 'ix_change', columns: ['price'], unique: true },
    { name: 'ix_new', columns: [{ name: 'price', direction: 'desc' }, 'id'], unique: true, where: '"id" IS NOT NULL' },
  ] })]));
  assert.deepEqual(steps.map(describeMigrationStep), [
    'drop index ix_change',
    'drop index ix_gone',
    'create unique index ix_change',
    'create unique index ix_new',
  ]);
});

test('rt348: the pg_indexes definition is parsed to what the plan compares', () => {
  assert.deepEqual(parseIndexDef('CREATE UNIQUE INDEX ix ON public.t USING btree (a, b DESC) WHERE ((c)::text = \'x\'::text)'), { unique: true, columns: ['a', 'b desc'], where: "c='x'" });
  assert.deepEqual(parseIndexDef('CREATE INDEX ix ON public.t USING btree (a)'), { unique: false, columns: ['a'], where: null });
  assert.equal(parseIndexDef('not an index'), null);
  const same = planModuleMigration(
    [existing({ indexes: [{ name: 'ix', ...(parseIndexDef('CREATE UNIQUE INDEX ix ON public.t USING btree (price DESC) WHERE (id IS NOT NULL)') as object) } as never] })],
    [next({ indexes: [{ name: 'ix', columns: [{ name: 'price', direction: 'desc' }], unique: true, where: '"id" IS NOT NULL' }] })],
  );
  assert.deepEqual(stepsOf(same), []);
});

test('rt348: defaults are compared without the cast Postgres adds', () => {
  assert.equal(canonicalDefault("'x'::text"), canonicalDefault("'x'"));
  assert.equal(canonicalDefault('NOW()'), canonicalDefault('now()'));
  assert.equal(canonicalDefault('(0)::numeric'), '0');
  assert.equal(canonicalDefault(null), null);
});

test('rt348 s3: a module equal to the database is zero steps (primary key, indexes, defaults, types spelled as Postgres writes them)', () => {
  const current = existing({
    columns: [
      { name: 'id', type: 'text', nullable: false, defaultSql: null },
      { name: 'at', type: 'timestamp with time zone', nullable: false, defaultSql: 'now()' },
      { name: 'total', type: 'numeric(20,2)', nullable: true, defaultSql: '0' },
      { name: 'tags', type: 'text[]', nullable: true, defaultSql: null },
      { name: 'meta', type: 'jsonb', nullable: true, defaultSql: null },
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ix_at', ...(parseIndexDef('CREATE INDEX ix_at ON public.mls1_comanda_item USING btree (at DESC)') as object) } as never,
      { name: 'ix_uniq', ...(parseIndexDef('CREATE UNIQUE INDEX ix_uniq ON public.mls1_comanda_item USING btree (id, total) WHERE (total IS NOT NULL)') as object) } as never,
    ],
  });
  const definition = next({
    columns: [
      { name: 'id', postgresType: 'TEXT' },
      { name: 'at', postgresType: 'TIMESTAMPTZ', defaultSql: 'NOW()' },
      { name: 'total', postgresType: 'NUMERIC(20,2)', nullable: true, defaultSql: '0' },
      { name: 'tags', postgresType: 'TEXT[]', nullable: true },
      { name: 'meta', postgresType: 'JSONB', nullable: true },
    ],
    indexes: [
      { name: 'ix_at', columns: [{ name: 'at', direction: 'desc' }] },
      { name: 'ix_uniq', columns: ['id', 'total'], unique: true, where: '"total" IS NOT NULL' },
    ],
  });
  assert.deepEqual(stepsOf(planModuleMigration([current], [definition])), []);
});

const TAG = 'mdm_tag';
const tagColumns = [
  { name: 'id', postgresType: 'TEXT' },
  { name: 'entityType', postgresType: 'TEXT' },
  { name: 'entityId', postgresType: 'TEXT' },
  { name: 'tag', postgresType: 'TEXT' },
  { name: 'namespace', postgresType: 'TEXT', nullable: true },
  { name: 'module', postgresType: 'TEXT' },
  { name: 'createdBy', postgresType: 'TEXT' },
  { name: 'createdByType', postgresType: 'TEXT' },
  { name: 'createdAt', postgresType: 'TIMESTAMPTZ' },
];
const tagColumnRows = tagColumns.map((column) => ({
  name: column.name,
  type: column.postgresType === 'TIMESTAMPTZ' ? 'timestamp with time zone' : 'text',
  nullable: column.nullable === true,
  defaultSql: null,
}));
const otherTagIndexes = [
  { name: 'idx_mdm_tag_entity', unique: false, columns: ['entitytype', 'entityid'], where: null },
  { name: 'idx_mdm_tag_lookup', unique: false, columns: ['entitytype', 'tag', 'module'], where: null },
  { name: 'idx_mdm_tag_namespace', unique: false, columns: ['entitytype', 'namespace', 'module'], where: null },
  { name: 'idx_mdm_tag_module_tag', unique: false, columns: ['module', 'tag'], where: null },
  { name: 'idx_mdm_tag_login_unique', unique: true, columns: ['namespace', 'tag', 'module'], where: "namespace='login'" },
];

function tagNext(uniqueColumns: string[]): NextTable {
  return {
    tableName: TAG,
    columns: tagColumns,
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_mdm_tag_entity', columns: ['entityType', 'entityId'] },
      { name: 'idx_mdm_tag_lookup', columns: ['entityType', 'tag', 'module'] },
      { name: 'idx_mdm_tag_namespace', columns: ['entityType', 'namespace', 'module'] },
      { name: 'idx_mdm_tag_module_tag', columns: ['module', 'tag'] },
      { name: 'idx_mdm_tag_unique', columns: uniqueColumns, unique: true },
      { name: 'idx_mdm_tag_login_unique', columns: ['namespace', 'tag', 'module'], unique: true, where: `"namespace" = 'login'` },
    ],
  };
}

test('rt413: the old tag unique index is dropped and recreated, and the new one is no step', () => {
  const current = existing({
    name: TAG,
    columns: tagColumnRows,
    indexes: [
      ...otherTagIndexes,
      { name: 'idx_mdm_tag_unique', unique: true, columns: ['entitytype', 'entityid', 'tag', 'module'], where: null },
    ],
  });
  const steps = stepsOf(planModuleMigration([current], [tagNext(['entityType', 'entityId', 'namespace', 'tag', 'module'])]));
  assert.deepEqual(steps.map((step) => step.kind), ['dropIndex', 'createIndex']);
  assert.equal(steps.some((step) => step.kind === 'addColumn' || step.kind === 'alterType'), false);
  assert.equal((steps[1] as { index: string }).index, 'idx_mdm_tag_unique');

  const already = existing({
    name: TAG,
    columns: tagColumnRows,
    indexes: [
      ...otherTagIndexes,
      { name: 'idx_mdm_tag_unique', unique: true, columns: ['entitytype', 'entityid', 'namespace', 'tag', 'module'], where: null },
    ],
  });
  assert.deepEqual(stepsOf(planModuleMigration([already], [tagNext(['entityType', 'entityId', 'namespace', 'tag', 'module'])])), []);
});
