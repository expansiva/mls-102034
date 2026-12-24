/// <mls fileReference="_102034_/l1/server/layer_1_external/config/localTestRoles.ts" enhancement="_blank" />
import type { ProjectModuleConfig, ProjectNavigationEntry, ProjectsConfig } from '/_102029_/l2/runtimeConfigTypes.js';

export interface LocalTestRole {
  moduleId: string;
  actorId: string;
}

export interface LocalTestRoleNames {
  [moduleId: string]: { title?: string; actors: Record<string, string> };
}

export interface LocalTestRoleModule {
  moduleId: string;
  title: string;
  roles: Array<{ actorId: string; title: string; entry: string }>;
}

/** `landings` is written by the release and is not on the shared module type. */
type ModuleWithLandings = ProjectModuleConfig & { landings?: unknown };
type NavigationWithActors = ProjectNavigationEntry & { actors?: unknown };

const ROLE_ID = /^[A-Za-z][A-Za-z0-9]*$/u;

interface ReadLanding {
  actorId: string;
  route?: string;
}

interface ReadNav {
  href?: string;
  actors: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function roleId(value: unknown): string | null {
  return typeof value === 'string' && ROLE_ID.test(value) ? value : null;
}

function isLocalPath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && !value.includes('://');
}

function screenOrRoot(path: string): string {
  return isLocalPath(path) ? path : '/';
}

function textOrCode(code: string, name: string | undefined): string {
  if (name === undefined) return code;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : code;
}

function readLandings(module: ProjectModuleConfig): ReadLanding[] {
  const raw = (module as ModuleWithLandings).landings;
  if (!Array.isArray(raw)) return [];
  const landings: ReadLanding[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const actorId = roleId(item.actorId);
    if (!actorId) continue;
    const landing: ReadLanding = { actorId };
    if (typeof item.route === 'string') landing.route = item.route;
    landings.push(landing);
  }
  return landings;
}

function readNavigation(module: ProjectModuleConfig): ReadNav[] {
  if (!Array.isArray(module.navigation)) return [];
  const rows: ReadNav[] = [];
  for (const entry of module.navigation) {
    if (!isRecord(entry)) continue;
    const actorsRaw = (entry as NavigationWithActors).actors;
    const actors: string[] = [];
    if (Array.isArray(actorsRaw)) {
      for (const actor of actorsRaw) {
        const actorId = roleId(actor);
        if (actorId) actors.push(actorId);
      }
    }
    const href = typeof entry.href === 'string' ? entry.href : undefined;
    rows.push(href === undefined ? { actors } : { href, actors });
  }
  return rows;
}

function actorOrder(landings: readonly ReadLanding[], navigation: readonly ReadNav[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const add = (actorId: string): void => {
    if (seen.has(actorId)) return;
    seen.add(actorId);
    order.push(actorId);
  };
  for (const landing of landings) add(landing.actorId);
  for (const item of navigation) {
    for (const actorId of item.actors) add(actorId);
  }
  return order;
}

function entryFor(
  actorId: string,
  landings: readonly ReadLanding[],
  navigation: readonly ReadNav[],
  basePath: string,
): string {
  for (const landing of landings) {
    if (landing.actorId === actorId && landing.route !== undefined) return screenOrRoot(landing.route);
  }
  for (const item of navigation) {
    if (item.href !== undefined && item.actors.includes(actorId)) return screenOrRoot(item.href);
  }
  return screenOrRoot(basePath);
}

/**
 * Roles of the client project in the running release: landings first, then navigation, first id wins.
 * A module with no role is omitted. An entry that is not one local path becomes `/`.
 */
export function localTestRoleModules(config: ProjectsConfig, names?: LocalTestRoleNames): LocalTestRoleModule[] {
  const modules = config.projects[config.defaultProjectId]?.modules;
  if (!Array.isArray(modules)) return [];
  const result: LocalTestRoleModule[] = [];
  for (const module of modules) {
    const moduleId = roleId(module.moduleId);
    if (!moduleId) continue;
    const landings = readLandings(module);
    const navigation = readNavigation(module);
    const actorIds = actorOrder(landings, navigation);
    if (actorIds.length === 0) continue;
    const moduleNames = names?.[moduleId];
    const basePath = typeof module.basePath === 'string' ? module.basePath : '/';
    result.push({
      moduleId,
      title: textOrCode(moduleId, moduleNames?.title),
      roles: actorIds.map((actorId) => ({
        actorId,
        title: textOrCode(actorId, moduleNames?.actors[actorId]),
        entry: entryFor(actorId, landings, navigation, basePath),
      })),
    });
  }
  return result;
}

/** True when this release lists that module and actor. Names are not consulted. */
export function isLocalTestRole(config: ProjectsConfig, role: LocalTestRole): boolean {
  if (!roleId(role.moduleId) || !roleId(role.actorId)) return false;
  return localTestRoleModules(config).some((module) =>
    module.moduleId === role.moduleId && module.roles.some((item) => item.actorId === role.actorId));
}
