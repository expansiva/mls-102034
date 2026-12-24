/// <mls fileReference="_102034_/l1/monitor/layer_2_controllers/configHandlers.ts" enhancement="_blank" />
import { ok, type BffHandler, type BffResponse, type FrontendNavigationItem, type IRequestEnvelope } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { isActorEnforcementOn } from '/_102034_/l1/server/layer_1_external/auth/bffAuth.js';
import { readProjectsConfig } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { getFrontendAppRegistrations } from '/_102034_/l1/server/layer_1_external/frontend/appRegistry.js';

export interface AppsMenuEntry<T extends object = FrontendNavigationItem> {
  projectId: string;
  moduleId: string;
  basePath: string;
  navigation: readonly T[];
}

interface AppsMenuPayload {
  apps: Array<AppsMenuEntry<FrontendNavigationItem>>;
}

function actorIdsInModule(authorities: readonly string[], moduleId: string): Set<string> {
  const prefix = `${moduleId}:`;
  const ids = new Set<string>();
  for (const value of authorities) {
    if (value.startsWith(prefix)) ids.add(value.slice(prefix.length));
  }
  return ids;
}

function declaredActors(item: object): string[] {
  const raw = 'actors' in item ? (item as { actors?: unknown }).actors : undefined;
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string') : [];
}

/** Modules the person has a role in, and the items of each: an item with `actors` only when she holds one. */
export function appsMenuForPerson<T extends object>(
  apps: readonly AppsMenuEntry<T>[],
  authorities: readonly string[],
): AppsMenuEntry<T>[] {
  const visible: AppsMenuEntry<T>[] = [];
  for (const app of apps) {
    const actorIds = actorIdsInModule(authorities, app.moduleId);
    if (actorIds.size === 0) continue;
    const navigation = app.navigation.filter(item => {
      const declared = declaredActors(item);
      return declared.length === 0 || declared.some(actor => actorIds.has(actor));
    });
    if (navigation.length === 0) continue;
    visible.push({ ...app, navigation });
  }
  return visible;
}

// Returns the composed workspace config.json (ProjectsConfig) so the monitor can display it
// read-only for inspection — e.g. clientShell.regions.*.profiles used by mls.sites. The file
// carries topology only (no passwords/secrets — those live in .env).
export const monitorConfigLoadHandler: BffHandler = async () => ok(readProjectsConfig());

// Apps menu source for the frontend (collab-messages Apps tab): every hosted
// app with its RESOLVED navigation. Unlike config.json, this includes the
// master modules (monitor/audit/mdm), whose navigation lives in their
// module.ts moduleFrontendDefinition, not in the composed config.
export const monitorAppsMenuHandler: (input: IRequestEnvelope) => Promise<BffResponse<AppsMenuPayload>> = async ({ request }) => {
  const apps = await getFrontendAppRegistrations();
  const rows: AppsMenuPayload['apps'] = apps.map((app) => ({
    projectId: app.projectId,
    moduleId: app.appId,
    basePath: app.basePath,
    navigation: app.navigation ?? [],
  }));
  const refuseByRole = isActorEnforcementOn() || request.meta?.verifiedAuthoritiesOnly === true;
  return ok({
    apps: refuseByRole ? appsMenuForPerson(rows, request.meta?.verifiedAuthorities ?? []) : rows,
  });
};
