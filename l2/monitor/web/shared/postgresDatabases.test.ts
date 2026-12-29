/// <mls fileReference="_102034_/l2/monitor/web/shared/postgresDatabases.test.ts" enhancement="_blank" />

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupPostgresDatabases,
  postgresScreenAlreadyShowsDatabase,
} from '/_102034_/l2/monitor/web/shared/postgresDatabases.js';

const names = [
  'mdm',
  'collab_app_test',
  'cm',
  'collab_test',
  'postgres',
  'collab_app_draft_pessoa',
  'collab_app_draft_equipe',
];

test('the app database is listed first and drafts stay in their own group', () => {
  const groups = groupPostgresDatabases(names, 'collab_app_test');
  assert.deepEqual(groups.primary, ['collab_app_test', 'mdm', 'cm', 'collab_test', 'postgres']);
  assert.deepEqual(groups.drafts, ['collab_app_draft_pessoa', 'collab_app_draft_equipe']);
});

test('an empty database list stays empty', () => {
  assert.deepEqual(groupPostgresDatabases([], 'collab_app_test'), { primary: [], drafts: [] });
});

test('postgresScreenAlreadyShowsDatabase matches only loaded data for the route database', () => {
  assert.equal(postgresScreenAlreadyShowsDatabase('collab_app_test', 'collab_app_test'), true);
  assert.equal(postgresScreenAlreadyShowsDatabase('collab_app_test', 'mdm'), false);
  assert.equal(postgresScreenAlreadyShowsDatabase(undefined, 'mdm'), false);
  assert.equal(postgresScreenAlreadyShowsDatabase('collab_app_test', undefined), false);
});
