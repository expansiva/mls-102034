/// <mls fileReference="_102034_/l1/server/layer_2_controllers/moduleFacts.ts" enhancement="_blank" />
/**
 * The one door to what a module says about itself: its `moduleDescription` and the facts of its routes.
 *
 * DECISION (Wagner, 22/12/2026): a `.defs.ts` is a planning file, and only the agents read it. The server uses what
 * the generated code exports. Do not go back to reading a def here, not even as text. If one more fact is needed, add
 * a field to these types and have the generator write it.
 */
import { existsSync } from 'node:fs';
import { resolveProjectDistPath, resolveProjectModuleImportUrl } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { getRunningRelease } from '/_102034_/l1/server/layer_1_external/cbe/cbeRelease.js';
import type { ModuleDescription, RouteFacts } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { getModuleBffRegistrations, loadControllerRoutes } from '/_102034_/l1/server/layer_2_controllers/moduleRegistry.js';

/** A registered route and its facts, without the handler. */
export interface ModuleRoute extends RouteFacts {
  key: string;
}

export interface ModuleFactsEntry {
  moduleId: string;
  /** Absent when the module exports none, or when it could not be loaded (then there is an issue). */
  moduleDescription?: ModuleDescription;
  routes: readonly ModuleRoute[];
}

export interface ModuleFactsIssue {
  moduleId: string;
  cause: string;
}

export interface ModuleFacts {
  modules: readonly ModuleFactsEntry[];
  issues: readonly ModuleFactsIssue[];
}

/** Where the description is looked for, in this order: the first file that exports it wins. */
const DESCRIPTION_FILES = ['layer_1_external/assembly.js', 'layer_1_external/moduleDescription.js'] as const;

function causeOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The folder of the module, whatever the layout of its controllers: what comes before the first `layer_<n>_*`. */
function moduleFolder(controllersDir: string): string {
  return controllersDir.replace(/\/layer_\d+_.*$/u, '');
}

async function loadModuleDescription(
  folder: string,
  report: (cause: string) => void,
): Promise<ModuleDescription | undefined> {
  for (const file of DESCRIPTION_FILES) {
    const path = `${folder}/${file}`;
    if (!existsSync(resolveProjectDistPath(path))) continue;
    try {
      const mod = await import(resolveProjectModuleImportUrl(path)) as { moduleDescription?: ModuleDescription };
      if (mod.moduleDescription) return mod.moduleDescription;
    } catch (error: unknown) {
      report(`${file} could not be loaded: ${causeOf(error)}`);
    }
  }
  return undefined;
}

/** The facts a route carries, or `undefined` when it carries none. */
function factsOf({ describe, serves, consumes }: RouteFacts): RouteFacts | undefined {
  if (describe === undefined && serves === undefined && consumes === undefined) return undefined;
  return {
    ...(describe === undefined ? {} : { describe }),
    ...(serves === undefined ? {} : { serves }),
    ...(consumes === undefined ? {} : { consumes }),
  };
}

async function readModule(
  moduleId: string,
  controllersDir: string,
  report: (cause: string) => void,
): Promise<ModuleFactsEntry> {
  const moduleDescription = await loadModuleDescription(moduleFolder(controllersDir), report);
  const registered = new Map<string, RouteFacts>();
  try {
    const routes = await loadControllerRoutes(controllersDir, (file, error) => {
      report(`controller ${file} could not be loaded: ${causeOf(error)}`);
    });
    for (const route of routes) registered.set(route.key, route);
  } catch (error: unknown) {
    report(`controllers of ${controllersDir} could not be read: ${causeOf(error)}`);
  }
  const described = moduleDescription?.routes ?? {};
  for (const key of Object.keys(described)) {
    if (!registered.has(key)) report(`moduleDescription.routes names "${key}", which is not a route of the module`);
  }
  return {
    moduleId,
    ...(moduleDescription ? { moduleDescription } : {}),
    // What the route itself says replaces the description as a whole: the two are never mixed field by field.
    routes: [...registered].map(([key, route]) => ({ key, ...(factsOf(route) ?? factsOf(described[key] ?? {})) })),
  };
}

/** Only the controllers are loaded, never the composition root of a module. */
async function readModuleFacts(projectId: string): Promise<ModuleFacts> {
  const modules: ModuleFactsEntry[] = [];
  const issues: ModuleFactsIssue[] = [];
  for (const { projectId: owner, moduleId, backendControllers } of getModuleBffRegistrations()) {
    if (owner !== projectId || !backendControllers) continue;
    const report = (cause: string): void => {
      issues.push({ moduleId, cause });
      console.warn(`[moduleFacts] module "${moduleId}": ${cause}`);
    };
    try {
      modules.push(await readModule(moduleId, backendControllers, report));
    } catch (error: unknown) {
      report(`could not be read: ${causeOf(error)}`);
    }
  }
  return { modules, issues };
}

let kept: { releaseId: string; byProject: Map<string, Promise<ModuleFacts>> } | undefined;

/** Kept per release, as a promise, so calls that come together read once. Outside a release every call reads again. */
export function moduleFacts(projectId: string): Promise<ModuleFacts> {
  const releaseId = getRunningRelease()?.id ?? null;
  if (releaseId === null) return readModuleFacts(projectId);
  if (!kept || kept.releaseId !== releaseId) kept = { releaseId, byProject: new Map() };
  let pending = kept.byProject.get(projectId);
  if (!pending) {
    pending = readModuleFacts(projectId);
    kept.byProject.set(projectId, pending);
  }
  return pending;
}
