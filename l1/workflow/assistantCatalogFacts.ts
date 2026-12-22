/// <mls fileReference="_102034_/l1/workflow/assistantCatalogFacts.ts" enhancement="_blank"/>
import { existsSync, readFileSync } from 'node:fs';
import { resolveProjectDistPath } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import type { RouteDescription, RouteInput } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { moduleFacts, type ModuleFactsEntry } from '/_102034_/l1/server/layer_2_controllers/moduleFacts.js';
import { ASSISTANT_CATALOG_SCHEMA } from '/_102034_/l1/workflow/assistantCatalog.js';
import type { PlatformCatalogAction, PlatformModuleCatalog } from '/_102034_/l2/shared/contracts/connections/platform.js';

/**
 * The assistant catalog of one module (`assistant-catalog-v1`), built from what the module says about itself in its
 * generated code (`moduleFacts`): the routes that carry `describe`. What a route does not say is filled here: the wire
 * type from the type, the page address from `l5/config.json`, the paging params, the risk from the kind, and empty
 * texts where the format asks for one that nobody reads. No module name lives here.
 *
 * DECISION (Wagner, 22/12/2026): a `.defs.ts` is a planning file, and only the agents read it. The server uses what
 * the generated code exports. Do not go back to reading a def here, not even as text. If one more fact is needed, add
 * a field to the route description (`contracts.ts`) and have the generator write it.
 */
type CatalogAction = PlatformCatalogAction & { pageParam?: 'page'; pageSizeParam?: 'pageSize' };

type ModuleCatalog = Omit<PlatformModuleCatalog, 'commands' | 'queries'> & {
  commands: CatalogAction[];
  queries: CatalogAction[];
  lookups: [];
  entities: [];
};

/** The part of the app's `l5/config.json` that says where each page is. */
interface AppModulePages {
  moduleId: string;
  frontend?: { pages?: Array<{ pageId?: string; route?: string }> };
  navigation?: Array<{ id?: string; href?: string }>;
}

/** The subject of an action that is not about anything in particular; the screens label it by the i18n. */
const GENERAL_SUBJECT = 'general';

function wireTypeOf(type: RouteInput['type']): 'string' | 'number' | 'boolean' {
  if (type === 'integer' || type === 'number') return 'number';
  return type === 'boolean' ? 'boolean' : 'string';
}

function catalogInput(input: RouteInput): CatalogAction['inputs'][number] {
  return {
    path: input.path,
    label: input.label ?? input.path,
    description: '',
    wireType: wireTypeOf(input.type),
    valueType: input.type,
    enumValues: (input.values ?? []).map(({ value, label }) => ({ value, label })),
    required: input.required === true,
    role: input.role ?? 'value',
    ref: '',
  };
}

function appModulePages(projectId: string, moduleId: string): AppModulePages | undefined {
  const file = resolveProjectDistPath(`_${projectId}_/l5/config.json`);
  if (!existsSync(file)) return undefined;
  const config = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, { modules?: AppModulePages[] }> };
  return config.projects?.[projectId]?.modules?.find((entry) => entry.moduleId === moduleId);
}

/** A route key is `<module>.<page>.<request>`. */
function pageAddressOf(pages: AppModulePages | undefined, routeKey: string): string {
  const pageId = routeKey.split('.')[1] ?? '';
  return pages?.frontend?.pages?.find((page) => page.pageId === pageId)?.route
    || pages?.navigation?.find((item) => item.id === pageId)?.href
    || '';
}

function actionOf(moduleId: string, moduleTitle: string, key: string, describe: RouteDescription, address: string): CatalogAction {
  return {
    route: key,
    routes: [key],
    module: moduleId,
    kind: describe.kind,
    actionId: key,
    title: describe.title,
    ...(describe.purpose ? { purpose: describe.purpose } : {}),
    subject: describe.subject || GENERAL_SUBJECT,
    actors: [...describe.actors],
    assistant: 'included',
    risk: describe.kind === 'qry' ? 'read' : 'write',
    inputs: describe.inputs.map(catalogInput),
    ...(describe.paged ? { pageParam: 'page' as const, pageSizeParam: 'pageSize' as const } : {}),
    ...(address ? { page: { address } } : {}),
    ...(moduleTitle ? { moduleTitle } : {}),
    ...(describe.subject ? { subjectTitle: describe.subject } : {}),
  };
}

function signatureOf(action: CatalogAction): string {
  return action.inputs.map((input) => `${input.path}\u0000${input.wireType}\u0000${input.required ? '1' : '0'}`).sort().join('\n');
}

/**
 * Commands with the same `action` and the same inputs are one action, `<module>.<action>`, with the actors and the
 * purposes of all of them. A route that joins no other keeps its own `key` as id.
 */
function joinActions(
  moduleId: string,
  actions: readonly CatalogAction[],
  actionNameOf: ReadonlyMap<string, string>,
  issues: string[],
): CatalogAction[] {
  const groups = new Map<string, CatalogAction[]>();
  for (const action of actions) {
    const name = action.kind === 'cmd' ? actionNameOf.get(action.route) : undefined;
    if (name) groups.set(name, [...(groups.get(name) ?? []), action]);
  }
  const used = new Set(actions.map((action) => action.actionId));
  /** What takes the place of a joined action: the joined one, or nothing. */
  const replaced = new Map<CatalogAction, CatalogAction | null>();
  for (const [name, group] of groups) {
    if (group.length < 2) continue;
    const bySignature = new Map<string, CatalogAction[]>();
    for (const action of group) bySignature.set(signatureOf(action), [...(bySignature.get(signatureOf(action)) ?? []), action]);
    for (const part of bySignature.values()) {
      const actionId = `${moduleId}.${name}`;
      if (part.length < 2 || used.has(actionId)) {
        issues.push(`ACTION_NOT_MERGED: ${part.map((action) => action.route).join(', ')} share the action ${name} but the inputs differ or the action id is taken`);
        continue;
      }
      used.add(actionId);
      const purposes = [...new Set(part.flatMap((action) => (action.purpose ? [action.purpose] : [])))];
      replaced.set(part[0], {
        ...part[0],
        ...(purposes.length > 0 ? { purpose: purposes.join(' ') } : {}),
        actionId,
        routes: part.map((action) => action.route),
        actors: [...new Set(part.flatMap((action) => action.actors))],
      });
      for (const action of part.slice(1)) replaced.set(action, null);
    }
  }
  return actions.flatMap((action) => {
    const joined = replaced.get(action);
    if (joined === null) return [];
    return [joined ?? action];
  });
}

/** `undefined` when no route of the module is described: an empty catalog would hide that the module has none. */
function catalogOfModule(projectId: string, entry: ModuleFactsEntry, causes: readonly string[]): ModuleCatalog | undefined {
  const { moduleId } = entry;
  const described = entry.routes.flatMap(({ key, describe }) => (describe ? [{ key, describe }] : []));
  if (described.length === 0) return undefined;
  const issues = causes.map((cause) => `MODULE_FACTS: ${cause}`);
  const title = entry.moduleDescription?.title ?? '';
  if (!title) issues.push('MODULE_TITLE_MISSING');

  const pages = appModulePages(projectId, moduleId);
  const actionNameOf = new Map<string, string>();
  const actions = described.map(({ key, describe }) => {
    const address = pageAddressOf(pages, key);
    if (!address) issues.push(`PAGE_UNRESOLVED: ${key}`);
    if (describe.actors.length === 0) issues.push(`ACTORS_UNRESOLVED: ${key}`);
    if (describe.action) actionNameOf.set(key, describe.action);
    return actionOf(moduleId, title, key, describe, address);
  });
  const joined = joinActions(moduleId, actions, actionNameOf, issues);

  return {
    schemaVersion: ASSISTANT_CATALOG_SCHEMA,
    module: moduleId,
    ...(title ? { title } : {}),
    commands: joined.filter((action) => action.kind === 'cmd'),
    queries: joined.filter((action) => action.kind === 'qry'),
    lookups: [],
    entities: [],
    issues,
  };
}

/** The source of `createAssistantCatalogSource`: one catalog per module of the project, from what its code says. */
export function factsCatalogImporter(projectId: string): (moduleId: string) => Promise<unknown | undefined> {
  return async (moduleId) => {
    const facts = await moduleFacts(projectId);
    const entry = facts.modules.find((candidate) => candidate.moduleId === moduleId);
    if (!entry) return undefined;
    return catalogOfModule(projectId, entry, facts.issues.filter((issue) => issue.moduleId === moduleId).map((issue) => issue.cause));
  };
}
