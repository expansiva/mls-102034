/// <mls fileReference="_102034_/l1/server/layer_1_external/events/moduleEventsIndex.ts" enhancement="_blank"/>
/**
 * Who of the active release publishes each module event, and who declared they receive it.
 * A new release is a new process, so the maps are cached for the life of this one.
 * Both come from `moduleFacts`, never from a def: see the decision in `moduleFacts.ts`.
 */
import { readProjectsConfig } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { moduleFacts, type ModuleFactsEntry } from '/_102034_/l1/server/layer_2_controllers/moduleFacts.js';
import {
  moduleEventRefText,
  type ModuleEventsIndex,
} from '/_102034_/l1/server/layer_1_external/events/types.js';

const SAFE_NAME = /^[a-z][A-Za-z0-9]*$/u;
const cache = new Map<string, Promise<ModuleEventsIndex>>();

function warn(message: string): void {
  console.warn(`[events] ${message}`);
}

function emptyIndex(): ModuleEventsIndex {
  return { publishes: new Map(), consumers: new Map() };
}

/** Problems are logged and left out of the maps. */
export function moduleEventsIndex(projectId: string): Promise<ModuleEventsIndex> {
  const cached = cache.get(projectId);
  if (cached) return cached;
  const built = buildIndex(projectId);
  cache.set(projectId, built);
  return built;
}

async function buildIndex(projectId: string): Promise<ModuleEventsIndex> {
  const index = emptyIndex();
  if (!/^\d+$/u.test(projectId)) {
    warn('events index refused: project id is not digits');
    return index;
  }

  let modules: readonly ModuleFactsEntry[];
  let siblings: Set<string>;
  try {
    modules = (await moduleFacts(projectId)).modules.filter((module) => SAFE_NAME.test(module.moduleId));
    // A destination is any module of the release, with a backend or not.
    siblings = new Set((readProjectsConfig().projects[projectId]?.modules ?? []).map((entry) => entry.moduleId));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unreadable';
    warn(`events index unreadable: ${message}`);
    return index;
  }
  if (modules.length === 0) {
    warn(`no modules for project ${projectId}`);
    return index;
  }

  for (const { moduleId, moduleDescription } of modules) {
    const published: unknown = moduleDescription?.publishes;
    if (!Array.isArray(published)) continue;
    for (const row of published as readonly unknown[]) {
      const { eventId, to: toRaw } = (row ?? {}) as { eventId?: unknown; to?: unknown };
      if (typeof eventId !== 'string' || eventId === '') continue;
      if (!SAFE_NAME.test(eventId)) {
        warn('event id refused: not a plain id');
        continue;
      }
      const to = typeof toRaw === 'string' && toRaw !== '' ? toRaw : 'any';
      const ref = moduleEventRefText({ module: moduleId, eventId });
      if (to !== 'any' && (to === moduleId || !siblings.has(to))) {
        warn(`event destination refused: not a sibling (${ref})`);
        continue;
      }
      if (index.publishes.has(ref)) {
        warn(`event id refused: published twice (${ref})`);
        index.publishes.delete(ref);
        continue;
      }
      index.publishes.set(ref, { to });
    }
  }

  // Who receives is who has a route with `consumes`. A module with two such routes is queued once.
  const receivers = new Map<string, Set<string>>();
  for (const { moduleId, routes } of modules) {
    for (const { consumes } of routes) {
      if (typeof consumes !== 'string' || consumes === '') continue;
      // `organization` is the platform's own event catalogue, not a sibling module: nothing to match it against here.
      if (consumes.startsWith('organization.')) continue;
      receivers.set(consumes, (receivers.get(consumes) ?? new Set<string>()).add(moduleId));
    }
  }

  for (const [ref, publish] of index.publishes) {
    const found = [...(receivers.get(ref) ?? [])].filter((moduleId) => publish.to === 'any' || publish.to === moduleId);
    index.consumers.set(ref, found.sort());
  }

  for (const ref of receivers.keys()) {
    if (!index.publishes.has(ref)) warn(`event subscriber refused: nobody publishes (${ref})`);
  }

  return index;
}
