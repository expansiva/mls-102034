/// <mls fileReference="_102034_/l1/server/layer_1_external/connections/connectionCache.ts" enhancement="_blank" />
// rt367: the cache of the reads (`call` + `query`) of a system outside, inside `callConnection`.
// It is behind the route: a request that did not pass the authorities and the actor gate never gets here.
// The epoch of a system (Postgres, shared by the 2 workers of an app) is what invalidates it: a notice of the
// system and every `command` on it add 1; an entry read under an older epoch is thrown away.
import { createHash } from 'node:crypto';
import { readAppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import { getSharedPgPool } from '/_102034_/l1/server/layer_1_external/data/postgres/pg.js';
import type { ExternalRef } from '/_102034_/l1/server/layer_1_external/connections/external/sendExternal.js';
import type { ExternalCallDb } from '/_102034_/l1/server/layer_1_external/connections/external/externalCallStore.js';
import type { TableDefinition } from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import type { ConnectionResult } from '/_102034_/l2/shared/contracts/connections/types.js';

export const CONNECTION_CACHE_EPOCH_TABLE = 'connection_cache_epoch';
export const CONNECTION_CACHE_MAX_ENTRY_BYTES = 256 * 1024;
export const CONNECTION_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const CONNECTION_CACHE_TTL_MS = 10 * 60 * 1000;

/** A table of the platform, not of a module: created by the bootstrap with the others of `platformExternalLog`. */
export const connectionCacheEpochDefinition: TableDefinition = {
  moduleId: 'platformExternalLog',
  repositoryName: CONNECTION_CACHE_EPOCH_TABLE,
  tableName: CONNECTION_CACHE_EPOCH_TABLE,
  purpose: 'controle',
  description: 'Epoch of the cache of the reads of each external system. A notice of the system and every command add 1; an entry read under an older epoch is not served.',
  backupHot: false,
  storageProfile: 'postgres',
  writeMode: 'sync',
  columns: [
    { name: 'project_id', postgresType: 'TEXT' },
    { name: 'module_id', postgresType: 'TEXT' },
    { name: 'system_id', postgresType: 'TEXT' },
    { name: 'epoch', postgresType: 'BIGINT' },
    { name: 'updated_at', postgresType: 'TIMESTAMPTZ' },
  ],
  primaryKey: ['project_id', 'module_id', 'system_id'],
  version: 1,
};

/** The epoch of each system: a number that only goes up. A system never touched has epoch 0. */
export interface EpochStore {
  read(ref: ExternalRef): Promise<number>;
  bump(ref: ExternalRef): Promise<void>;
}

const refKey = (ref: ExternalRef): string => `${ref.projectId}\0${ref.moduleId}\0${ref.systemId}`;

/** Memory mode: the epoch lives in the process (one worker; no other process to tell). */
export function createMemoryEpochStore(): EpochStore {
  const epochs = new Map<string, number>();
  return {
    read: async (ref) => epochs.get(refKey(ref)) ?? 0,
    bump: async (ref) => {
      epochs.set(refKey(ref), (epochs.get(refKey(ref)) ?? 0) + 1);
    },
  };
}

/** Postgres: one read by the primary key; the +1 is one statement, so two workers never lose a bump. */
export function createPgEpochStore(db: ExternalCallDb): EpochStore {
  return {
    read: async (ref) => {
      const result = await db.query(
        `SELECT epoch FROM ${CONNECTION_CACHE_EPOCH_TABLE} WHERE project_id = $1 AND module_id = $2 AND system_id = $3`,
        [ref.projectId, ref.moduleId, ref.systemId],
      );
      const row = result.rows[0] as { epoch?: unknown } | undefined;
      if (!row) return 0;
      const epoch = Number(row.epoch);
      if (!Number.isFinite(epoch)) throw new Error('connection cache epoch is not a number');
      return epoch;
    },
    bump: async (ref) => {
      await db.query(
        `INSERT INTO ${CONNECTION_CACHE_EPOCH_TABLE} (project_id, module_id, system_id, epoch, updated_at)
         VALUES ($1, $2, $3, 1, now())
         ON CONFLICT (project_id, module_id, system_id)
         DO UPDATE SET epoch = ${CONNECTION_CACHE_EPOCH_TABLE}.epoch + 1, updated_at = now()`,
        [ref.projectId, ref.moduleId, ref.systemId],
      );
    },
  };
}

function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

export interface ConnectionCacheKeyParts {
  ref: ExternalRef;
  operationId: string;
  organizationId: string;
  customerId?: string;
  input: unknown;
}

/** Who asks (`actorUserId`, `agentId`, `requestedBy`) is not part of the key: the route already decided who may ask. */
export function connectionCacheKey(parts: ConnectionCacheKeyParts): string {
  const text = [
    parts.ref.projectId, parts.ref.moduleId, parts.ref.systemId, parts.operationId,
    parts.organizationId, parts.customerId ?? '', canonical(parts.input),
  ].join('|');
  return createHash('sha256').update(text).digest('hex');
}

export type ConnectionCacheLookup =
  | { kind: 'hit'; result: ConnectionResult }
  | { kind: 'miss'; epoch: number }
  | { kind: 'skip'; reason: 'epoch' };

export interface ConnectionCache {
  readonly enabled: boolean;
  /** Entry of the key if it is still valid under the epoch now; else a miss that carries the epoch to store under. */
  lookup(ref: ExternalRef, key: string): Promise<ConnectionCacheLookup>;
  /** Stores a successful, already masked result under the epoch read BEFORE the call. Errors and big answers are not stored. */
  store(key: string, epoch: number, result: ConnectionResult): void;
  /** +1 on the system. Throws when the epoch cannot be written. */
  invalidate(ref: ExternalRef): Promise<void>;
}

export interface ConnectionCacheOptions {
  epochs: EpochStore;
  enabled?: boolean;
  now?: () => number;
  ttlMs?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

interface Entry {
  epoch: number;
  storedAt: number;
  bytes: number;
  result: ConnectionResult;
}

export function createConnectionCache(options: ConnectionCacheOptions): ConnectionCache {
  const enabled = options.enabled ?? true;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? CONNECTION_CACHE_TTL_MS;
  const maxEntryBytes = options.maxEntryBytes ?? CONNECTION_CACHE_MAX_ENTRY_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? CONNECTION_CACHE_MAX_TOTAL_BYTES;
  // A Map keeps insertion order: the first key is the least recently used.
  const entries = new Map<string, Entry>();
  let total = 0;

  const drop = (key: string): void => {
    const entry = entries.get(key);
    if (!entry) return;
    total -= entry.bytes;
    entries.delete(key);
  };

  return {
    enabled,
    async lookup(ref, key) {
      let epoch: number;
      try {
        epoch = await options.epochs.read(ref);
      } catch {
        return { kind: 'skip', reason: 'epoch' };
      }
      const entry = entries.get(key);
      if (entry && entry.epoch === epoch && now() - entry.storedAt < ttlMs) {
        entries.delete(key);
        entries.set(key, entry);
        // A copy: whoever receives it can change it without changing the next answer.
        return { kind: 'hit', result: structuredClone(entry.result) };
      }
      if (entry) drop(key);
      return { kind: 'miss', epoch };
    },
    store(key, epoch, result) {
      if (!result.ok) return;
      let bytes: number;
      let copy: ConnectionResult;
      try {
        const text = JSON.stringify(result);
        if (text === undefined) return;
        bytes = Buffer.byteLength(text);
        copy = structuredClone(result);
      } catch {
        return;
      }
      if (bytes > maxEntryBytes) return;
      drop(key);
      entries.set(key, { epoch, storedAt: now(), bytes, result: copy });
      total += bytes;
      while (total > maxTotalBytes) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        drop(oldest.value);
      }
    },
    invalidate: (ref) => options.epochs.bump(ref),
  };
}

let shared: { cache: ConnectionCache; epochs: EpochStore } | undefined;

function sharedParts(): { cache: ConnectionCache; epochs: EpochStore } {
  if (shared) return shared;
  const env = readAppEnv();
  const epochs = env.runtimeMode === 'postgres'
    ? createPgEpochStore({ query: (sql, params) => getSharedPgPool(env).query(sql, params as never[]) })
    : createMemoryEpochStore();
  shared = { cache: createConnectionCache({ epochs, enabled: process.env.CONNECTION_CACHE !== 'off' }), epochs };
  return shared;
}

/** The cache of this process: the same one for `callConnection` and for the arrival of a notice. */
export function productionConnectionCache(): ConnectionCache {
  return sharedParts().cache;
}

export function resetProductionConnectionCacheForTests(): void {
  shared = undefined;
}

/** A test installs the cache (and the epoch store) the production door will use, to count what reaches it. */
export function setProductionConnectionCacheForTests(cache: ConnectionCache, epochs: EpochStore): void {
  shared = { cache, epochs };
}

/** One line at boot: the cache is on or off and why. */
export function connectionCacheBootLine(env: NodeJS.ProcessEnv = process.env): string {
  return env.CONNECTION_CACHE === 'off'
    ? '[connection] cache=off (CONNECTION_CACHE=off)'
    : `[connection] cache=on ttl=${CONNECTION_CACHE_TTL_MS / 60_000}min entry<=${CONNECTION_CACHE_MAX_ENTRY_BYTES / 1024}KB total<=${CONNECTION_CACHE_MAX_TOTAL_BYTES / 1024 / 1024}MB`;
}
