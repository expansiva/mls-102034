/// <mls fileReference="_102034_/l2/monitor/web/shared/postgresDatabases.ts" enhancement="_blank" />

const DRAFT_DATABASE_PREFIX = 'collab_app_draft_';

export interface PostgresDatabaseGroups {
  primary: string[];
  drafts: string[];
}

export function isStudioDraftDatabase(databaseName: string): boolean {
  return databaseName.startsWith(DRAFT_DATABASE_PREFIX);
}

/** App database first, then the other live databases, then studio drafts. */
export function groupPostgresDatabases(
  databaseNames: readonly string[],
  appDatabase: string | undefined,
): PostgresDatabaseGroups {
  const unique: string[] = [];
  for (const databaseName of databaseNames) {
    if (!unique.includes(databaseName)) {
      unique.push(databaseName);
    }
  }
  const drafts = unique.filter((databaseName) => isStudioDraftDatabase(databaseName) && databaseName !== appDatabase);
  const live = unique.filter((databaseName) => !isStudioDraftDatabase(databaseName) || databaseName === appDatabase);
  const primary = appDatabase !== undefined && live.includes(appDatabase)
    ? [appDatabase, ...live.filter((databaseName) => databaseName !== appDatabase)]
    : live;
  return { primary, drafts };
}

/** True only when the screen already holds data for the database named on the route. */
export function postgresScreenAlreadyShowsDatabase(
  loadedDatabase: string | undefined,
  routeDatabase: string | undefined,
): boolean {
  if (loadedDatabase === undefined || routeDatabase === undefined) {
    return false;
  }
  return loadedDatabase === routeDatabase;
}
