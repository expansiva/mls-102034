/// <mls fileReference="_102034_/l1/monitor/layer_3_usecases/externalSystems.ts" enhancement="_blank" />
/**
 * What the monitor shows for the outside systems of one module.
 * A secret setting is only filled or missing. Its value never leaves this module.
 */
import { PLATFORM_ADMIN_AUTHORITY } from '/_102034_/l1/server/layer_1_external/auth/bffAuth.js';
import { externalHookAddress } from '/_102034_/l1/server/layer_1_external/connections/external/externalHook.js';
import type { ExternalCallRow } from '/_102034_/l1/server/layer_1_external/connections/external/externalCallStore.js';
import type { ExternalSettingsStore } from '/_102034_/l1/server/layer_1_external/connections/external/externalSettingsStore.js';
import type { ExternalRef } from '/_102034_/l1/server/layer_1_external/connections/external/sendExternal.js';
import type {
  ExternalHost,
  ExternalSystemDeclaration,
} from '/_102034_/l2/shared/contracts/connections/externalSystem.js';

export interface ExternalSystemsDeps {
  systemsOf(projectId: string): Promise<Map<string, string>>;
  declarationOf(ref: ExternalRef): Promise<ExternalSystemDeclaration | null>;
  settings: Pick<ExternalSettingsStore, 'status' | 'settingOf' | 'set' | 'clear'>;
  recentCalls(projectId: string, moduleId: string, systemId: string): Promise<ExternalCallRow[]>;
  writeFailureCount(): number;
  /** `https://host` of this app, or empty when the app has no public domain yet. */
  publicOrigin(): string;
  /** Is the test bench on (see `ExternalSettingsDeps.benchWritesGenerated`)? Absent: off. */
  benchWritesGenerated?(): boolean;
  /** rt367: +1 on the epoch of the system, so the reads cached under the old configuration are not served again. Absent: no cache to tell. */
  invalidateReads?(ref: ExternalRef): Promise<void>;
}

/** The configuration (a host, a base folder, a key) changes what a read returns and is not in the cache key. A failure here never hides the write. */
async function configChanged(deps: ExternalSystemsDeps, ref: ExternalRef): Promise<void> {
  if (!deps.invalidateReads) return;
  try {
    await deps.invalidateReads(ref);
  } catch (error) {
    console.warn(`[external] ${ref.systemId} cache epoch not bumped after a setting change: ${error instanceof Error ? error.name : 'error'}`);
  }
}

export interface ExternalHostView {
  host?: string;
  fromSetting?: string;
  /** Present only when the setting is filled and is not a secret. */
  value?: string;
}

export interface ExternalOperationView {
  operationId: string;
  direction: 'call' | 'serve';
  hook?: string;
}

export interface ExternalSettingView {
  settingId: string;
  status: 'filled' | 'missing';
  secret: boolean;
  /** The platform makes the value: the screen shows no input, only whether there is one and a way to delete it. */
  generated: boolean;
}

export interface ExternalCallLine {
  occurredAt: string;
  direction: 'out' | 'in';
  operationId: string;
  server: string;
  outcome: string;
  httpStatus: number | null;
  durationMs: number | null;
}

export interface ExternalSystemView {
  systemId: string;
  title: string;
  hosts: ExternalHostView[];
  operations: ExternalOperationView[];
  settings: ExternalSettingView[];
  recent: ExternalCallLine[];
  writeFailureCount: number;
}

export interface ExternalSystemsOfResult {
  systems: ExternalSystemView[];
  /** The test bench is on: the panel may write a `generated` setting (the value stays sealed and out of the log). */
  benchWritesGenerated: boolean;
}

/**
 * App admin: `monitor:admin` (the authority the monitor's own routines carry: the server keeps only the authorities of the
 * module a routine belongs to) or `collab-sites:admin` (the platform's role, for the paths that do not filter). Not any
 * `<module>:admin`: the admin of a generated module, or an agent that holds one, must not read or write the secrets of
 * another system. The monitor's release pages do not check anything yet; this door does.
 */
export function isAppAdmin(authorities: readonly string[] | undefined): boolean {
  return (authorities ?? []).some((item) => item === 'monitor:admin' || item === PLATFORM_ADMIN_AUTHORITY);
}

export type ExternalSystemsScope = 'all' | 'module' | 'denied';

/**
 * Who may do what. An agent never writes, whatever the authority. `all`: the monitor/platform admin, any module, with or
 * without `module`. `module`: the admin of THAT module only (`<module>:admin` and the module asked for is the same), never
 * without `module`. Everything else is `denied`.
 */
export function externalSystemsScope(
  authorities: readonly string[] | undefined,
  moduleId: string,
  options: { write: boolean; agent: boolean },
): ExternalSystemsScope {
  if (options.write && options.agent) return 'denied';
  if (isAppAdmin(authorities)) return 'all';
  if (moduleId === '' || !(authorities ?? []).includes(`${moduleId}:admin`)) return 'denied';
  return 'module';
}

function lineOf(row: ExternalCallRow): ExternalCallLine {
  return {
    occurredAt: row.occurredAt,
    direction: row.direction,
    operationId: row.operationId,
    server: row.server.split('?')[0] ?? row.server,
    outcome: row.outcome,
    httpStatus: row.httpStatus,
    durationMs: row.durationMs,
  };
}

async function hostView(
  deps: ExternalSystemsDeps,
  ref: ExternalRef,
  declaration: ExternalSystemDeclaration,
  host: ExternalHost,
): Promise<ExternalHostView> {
  if ('host' in host) return { host: host.host };
  const declared = declaration.settings.find((item) => item.id === host.fromSetting);
  if (!declared || declared.secret) return { fromSetting: host.fromSetting };
  const value = await deps.settings.settingOf(ref, host.fromSetting);
  if (value === undefined || value === '') return { fromSetting: host.fromSetting };
  return { fromSetting: host.fromSetting, value };
}

/** Module ids that declare at least one outside system. */
export function modulesWithSystems(index: ReadonlyMap<string, string>): string[] {
  return [...new Set(index.values())].sort();
}

export async function externalSystemsOf(
  deps: ExternalSystemsDeps,
  projectId: string,
  moduleId: string,
): Promise<ExternalSystemsOfResult> {
  const index = await deps.systemsOf(projectId);
  const systems: ExternalSystemView[] = [];
  const ids = [...index.entries()]
    .filter(([, owner]) => owner === moduleId)
    .map(([systemId]) => systemId)
    .sort();

  for (const systemId of ids) {
    const ref: ExternalRef = { projectId, moduleId, systemId };
    const declaration = await deps.declarationOf(ref);
    if (!declaration || declaration.systemId !== systemId) continue;
    const status = await deps.settings.status(projectId, systemId);
    const filled = new Map(status.map((item) => [item.settingId, item.filled]));
    const hosts: ExternalHostView[] = [];
    for (const host of declaration.hosts) {
      hosts.push(await hostView(deps, ref, declaration, host));
    }
    const recent = (await deps.recentCalls(projectId, moduleId, systemId)).slice(0, 50);
    systems.push({
      systemId,
      title: declaration.title,
      hosts,
      operations: declaration.operations.map((operation) => ({
        operationId: operation.operationId,
        direction: operation.direction,
        ...(operation.direction === 'serve'
          ? { hook: externalHookAddress(deps.publicOrigin(), ref, operation.operationId) }
          : {}),
      })),
      settings: declaration.settings.map((item) => ({
        settingId: item.id,
        status: filled.get(item.id) === true ? 'filled' : 'missing',
        secret: item.secret,
        generated: item.generated === true,
      })),
      recent: recent.map(lineOf),
      writeFailureCount: deps.writeFailureCount(),
    });
  }

  return { systems, benchWritesGenerated: deps.benchWritesGenerated?.() === true };
}

export async function setExternalSetting(
  deps: ExternalSystemsDeps,
  ref: ExternalRef,
  settingId: string,
  value: string,
  by: string,
): Promise<{ ok: true } | { ok: false; code: 'disabled' | 'refused' | 'generated' }> {
  const written = await deps.settings.set(ref, settingId, value, by);
  if (!written.ok) return written;
  await configChanged(deps, ref);
  return { ok: true };
}

export async function clearExternalSetting(
  deps: ExternalSystemsDeps,
  ref: ExternalRef,
  settingId: string,
  by: string,
): Promise<{ ok: true } | { ok: false; code: 'refused' }> {
  const cleared = await deps.settings.clear(ref, settingId, by);
  if (cleared.ok) await configChanged(deps, ref);
  return cleared;
}
