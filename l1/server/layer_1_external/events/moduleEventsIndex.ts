/// <mls fileReference="_102034_/l1/server/layer_1_external/events/moduleEventsIndex.ts" enhancement="_blank"/>
/**
 * Who of the active release publishes each module event, and who declared they receive it.
 * A new release is a new process, so the maps are cached for the life of this one.
 */
import { existsSync, readdirSync } from 'node:fs';
import { MDM_ORGANIZATION_MODULE_ID } from '/_102034_/l1/mdm/module.js';
import { distDefsReader } from '/_102034_/l1/workflow/assistantCatalogDefs.js';
import { resolveProjectsPath } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { mdmPlatformCatalog } from '/_102034_/l4/ontology/platform.defs.js';
import {
  moduleEventRefText,
  type ModuleEventsIndex,
} from '/_102034_/l1/server/layer_1_external/events/types.js';

const SAFE_NAME = /^[a-z][A-Za-z0-9]*$/u;
const cache = new Map<string, Promise<ModuleEventsIndex>>();

function warn(message: string): void {
  console.warn(`[events] ${message}`);
}

function rec(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function itemsOf(loaded: unknown, field: 'inbound' | 'outbound'): Record<string, unknown>[] {
  const root = rec(loaded);
  if (root === undefined) return [];
  const list = root[field];
  if (!Array.isArray(list)) return [];
  const items: Record<string, unknown>[] = [];
  for (const item of list) {
    const row = rec(item);
    if (row !== undefined) items.push(row);
  }
  return items;
}

function eventIdOf(row: Record<string, unknown>): string | undefined {
  if (row.kind !== 'event') return undefined;
  const event = row.event;
  if (typeof event === 'string' && event !== '') return event;
  const id = row.id;
  if (typeof id === 'string' && id !== '') return id;
  return undefined;
}

function emptyIndex(): ModuleEventsIndex {
  return { publishes: new Map(), consumers: new Map() };
}

/** Catalogue rows whose `on` is an `MdmEntity` write. Ids stay in the catalogue, not in a second list. */
export function organizationCatalogEvents(): readonly { eventId: string; on: string }[] {
  return mdmPlatformCatalog.events.filter((event) => event.on.startsWith('MdmEntity.'));
}

export function organizationEventIdFor(on: string): string {
  const found = organizationCatalogEvents().find((event) => event.on === on);
  if (found === undefined) {
    throw new Error(`organization catalogue has no event for ${on}`);
  }
  return found.eventId;
}

function addOrganizationPublishes(index: ModuleEventsIndex): void {
  for (const event of organizationCatalogEvents()) {
    const ref = moduleEventRefText({ module: MDM_ORGANIZATION_MODULE_ID, eventId: event.eventId });
    if (index.publishes.has(ref)) {
      warn(`event id refused: published twice (${ref})`);
      index.publishes.delete(ref);
    }
    index.publishes.set(ref, { to: 'any' });
  }
}

/** Problems are logged and left out of the maps. */
export function moduleEventsIndex(projectId: string): Promise<ModuleEventsIndex> {
  const cached = cache.get(projectId);
  if (cached) return cached;
  const built = buildIndex(projectId);
  cache.set(projectId, built);
  return built;
}

/** A test installs the index of one project. The release path does not call this. */
export function rememberModuleEventsIndex(projectId: string, index: ModuleEventsIndex): void {
  cache.set(projectId, Promise.resolve(index));
}

async function buildIndex(projectId: string): Promise<ModuleEventsIndex> {
  const index = emptyIndex();
  if (!/^\d+$/u.test(projectId)) {
    warn('events index refused: project id is not digits');
    addOrganizationPublishes(index);
    return index;
  }

  const reader = distDefsReader(projectId);
  const l4 = resolveProjectsPath(`dist/local/_${projectId}_/l4`);
  if (!existsSync(l4)) {
    addOrganizationPublishes(index);
    return index;
  }

  let moduleIds: string[];
  try {
    moduleIds = readdirSync(l4, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && SAFE_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unreadable';
    warn(`events index unreadable: ${message}`);
    return index;
  }

  const modules = new Set(moduleIds);
  const inbound: { moduleId: string; from: string; eventId: string }[] = [];

  for (const moduleId of moduleIds) {
    let loaded: unknown;
    try {
      loaded = await reader.read(`l4/${moduleId}/integration.defs.js`, 'default');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unreadable';
      warn(`integration defs unreadable: ${message}`);
      continue;
    }
    if (loaded === undefined) continue;

    for (const row of itemsOf(loaded, 'outbound')) {
      const eventId = eventIdOf(row);
      if (eventId === undefined) continue;
      if (!SAFE_NAME.test(eventId)) {
        warn('event id refused: not a plain id');
        continue;
      }
      const toRaw = row.to;
      const to = typeof toRaw === 'string' && toRaw !== '' ? toRaw : 'any';
      if (to !== 'any' && (to === moduleId || !modules.has(to))) {
        warn(`event destination refused: not a sibling (${moduleEventRefText({ module: moduleId, eventId })})`);
        continue;
      }
      const ref = moduleEventRefText({ module: moduleId, eventId });
      if (index.publishes.has(ref)) {
        warn(`event id refused: published twice (${ref})`);
        index.publishes.delete(ref);
        continue;
      }
      index.publishes.set(ref, { to });
    }

    for (const row of itemsOf(loaded, 'inbound')) {
      const eventId = eventIdOf(row);
      if (eventId === undefined) continue;
      const from = row.from;
      if (typeof from !== 'string' || from === '') continue;
      // `organization` is the platform catalogue. Its publishes are the `MdmEntity.*` events, added after this scan.
      // An inbound whose event is not one of those stays here and is reported below as nobody publishes.
      inbound.push({ moduleId, from, eventId });
    }
  }

  addOrganizationPublishes(index);

  for (const [ref, publish] of index.publishes) {
    const declared: string[] = [];
    for (const row of inbound) {
      const want = moduleEventRefText({ module: row.from, eventId: row.eventId });
      if (want !== ref) continue;
      if (publish.to !== 'any' && publish.to !== row.moduleId) continue;
      declared.push(row.moduleId);
    }
    declared.sort();
    index.consumers.set(ref, declared);
  }

  for (const row of inbound) {
    const ref = moduleEventRefText({ module: row.from, eventId: row.eventId });
    if (index.publishes.has(ref)) continue;
    warn(`event subscriber refused: nobody publishes (${ref})`);
  }

  return index;
}
