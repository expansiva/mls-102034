/// <mls fileReference="_102034_/l1/server/layer_1_external/config/alphaAuthorities.ts" enhancement="_blank" />
import { existsSync } from 'node:fs';
import { isLocalTestNoAlpha } from '/_102034_/l1/server/layer_1_external/config/localTestConfig.js';
import { resolveProjectDistPath, resolveProjectModuleImportUrl, readProjectsConfig } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';

// Release switch: l5/config.json top-level `"alphaAllAuthorities": true`, copied to the
// release config.json by the build. A new release is a new process, so the value is read once.
type AlphaConfig = { alphaAllAuthorities?: unknown };

let decided: boolean | null = null;
const actorCache = new Map<string, Promise<string[]>>();

/**
 * Per-release alpha switch. True only when config.json has alphaAllAuthorities === true, and never on a lima bench
 * whose manifest says `noAlpha` (the manifest is read only where the bench is switched on).
 */
export function isAlphaAllAuthorities(
  _projectId?: string | number,
  readConfig: () => AlphaConfig = () => readProjectsConfig() as AlphaConfig,
  benchNoAlpha: () => boolean = () => isLocalTestNoAlpha(),
): boolean {
  if (decided !== null) return decided;
  if (benchNoAlpha()) {
    console.warn('[alpha] OFF by local test manifest (noAlpha)');
    decided = false;
    return false;
  }
  const on = readConfig().alphaAllAuthorities === true;
  if (on) {
    console.warn('[alpha] alphaAllAuthorities ON (config.json) — every signed-in user gets every actor of every module (remove before beta)');
  }
  decided = on;
  return on;
}

export function moduleActorRefs(controllersDir: string): Promise<string[]> {
  const cached = actorCache.get(controllersDir);
  if (cached) return cached;
  const pending = loadActorRefs(controllersDir);
  actorCache.set(controllersDir, pending);
  return pending;
}

/**
 * Assembly of the new L1, relative to that module's controllers directory
 * (`<module>/layer_2_application/endpoints` → `<module>/layer_1_external/assembly.js`).
 * One path: the authority search and the composition-root check both use it.
 */
export function moduleAssemblyRelativePath(controllersDir: string): string {
  return `${controllersDir.replace(/\/$/u, '')}/../../layer_1_external/assembly.js`;
}

/**
 * Where a module's authority map sits relative to its controllers, one per L1 layout.
 * The first file that exists wins:
 * - `<module>/layer_1_external/adapters/http/controllers` → `<module>/layer_1_external/auth/` (generated L1);
 * - `<module>/layer_2_controllers` → `<module>/auth/` (the earlier layout);
 * - `<module>/layer_2_application/endpoints` → `<module>/layer_1_external/assembly.js`
 *   (`entries`: `{ grantId, actorRef, scope }`).
 * Only `../../auth/` was tried until 13/10/2026, so the then-current layout always got [] and the alpha super user
 * added no actor: every generated controller answered FORBIDDEN_ACTOR.
 */
const AUTHORITY_MAP_CANDIDATES = ['../../../auth/authorityMap.js', '../../auth/authorityMap.js'] as const;

async function loadActorRefs(controllersDir: string): Promise<string[]> {
  const base = controllersDir.replace(/\/$/u, '');
  const relativePath = [
    ...AUTHORITY_MAP_CANDIDATES.map(candidate => `${base}/${candidate}`),
    moduleAssemblyRelativePath(controllersDir),
  ].find(path => existsSync(resolveProjectDistPath(path)));
  if (!relativePath) {
    return [];
  }
  const mod = await import(resolveProjectModuleImportUrl(relativePath));
  const entries = (mod as { entries?: Array<{ actorRef?: unknown }> }).entries;
  if (!Array.isArray(entries)) {
    console.warn(`[alpha] authority map at ${relativePath} has no entries list`);
    return [];
  }
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const entry of entries) {
    if (entry && typeof entry.actorRef === 'string' && !seen.has(entry.actorRef)) {
      seen.add(entry.actorRef);
      refs.push(entry.actorRef);
    }
  }
  return refs;
}

export function resetAlphaAuthoritiesCache(): void {
  decided = null;
  actorCache.clear();
}
