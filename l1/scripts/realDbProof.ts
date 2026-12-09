/// <mls fileReference="_102034_/l1/scripts/realDbProof.ts" enhancement="_blank" />
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { readAppEnv } from '/_102034_/l1/server/layer_1_external/config/env.js';
import {
  databaseUrlEnvFor,
  isTestMode,
  readProjectMode,
} from '/_102034_/l1/server/layer_1_external/config/projectMode.js';
import { getSharedPgPool } from '/_102034_/l1/server/layer_1_external/data/postgres/pg.js';
import {
  matchesTableLookup,
  usesPostgres,
  type ResolvedTableDefinition,
} from '/_102034_/l1/server/layer_1_external/persistence/contracts.js';
import { loadResolvedTableDefinitions } from '/_102034_/l1/server/layer_1_external/persistence/registry.js';
import { getSharedDataRuntime, resetSharedDataRuntime } from '/_102034_/l1/mdm/layer_1_external/data/runtimeFactory.js';
import { getResolvedOrganizationCompanyId } from '/_102034_/l1/mdm/layer_3_usecases/organizationBootstrap.js';
import {
  createRequestContext,
  execBff,
} from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import type { PlatformSessionPerson } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { installCmBench, type CmBench, type CmScript } from '/_102034_/l1/server/layer_1_external/connections/cm/cmBench.js';
import { setCmBenchForTests } from '/_102034_/l1/server/layer_1_external/connections/callConnection.js';
import { cm, type CmCallId, type CmCallOperations } from '/_102034_/l2/shared/contracts/connections/cm.js';
import type { ConnectionErrorCode, ConnectionResult } from '/_102034_/l2/shared/contracts/connections/types.js';
import { runMigrations } from '/_102034_/l1/scripts/migrate.js';

const DEFAULT_PG_BIN = '/opt/homebrew/opt/postgresql@17/bin';
const RESPONSE_LIMIT_BYTES = 2048;
const DATABASE_NAME = 'proof';
const CLUSTER_USER = 'proof';
const SECRET_FIELD = /^(password|token)$/iu;

interface CmCaseBucket {
  calls: ProofCmCallSeen[];
  misses: ProofCmInputMiss[];
}

const phrase = {
  binariesMissing: (bin: string) =>
    `PostgreSQL binaries were not found in ${bin}. Set PG_BIN to the directory that contains initdb and pg_ctl.`,
  portNotConfirmed: 'The port was not confirmed free, so PostgreSQL was not started.',
  serverNotConfirmed: 'PostgreSQL did not accept connections on the port that was reserved.',
  notTestMode: (mode: string) => `appEnv='${mode}' is not a test mode. The proof does not run.`,
  testUrlNotSelected: 'A test mode did not select DATABASE_URL_TEST. The proof does not run.',
  clientRequired: '--client requires a numeric project id.',
  moduleRequired: '--module requires a module id.',
  casesRequired: '--cases requires a path to the case file.',
  outRequired: '--out requires a path for the report.',
  unknownArg: (arg: string) => `Unknown argument ${arg}.`,
  missingValue: (flag: string) => `${flag} requires a value.`,
  caseFile: 'The case file is not valid JSON.',
  caseShape: 'The case file must be an object with module and cases.',
  moduleMismatch: (fileModule: string, asked: string) =>
    `The case file module '${fileModule}' does not match --module '${asked}'.`,
  caseId: 'A case is missing its id.',
  duplicateId: (id: string) => `The case id '${id}' is repeated.`,
  parallelEmpty: (id: string) => `The parallel case '${id}' lists no cases.`,
  parallelMissing: (id: string, ref: string) => `The parallel case '${id}' cites '${ref}', which is not a case.`,
  caseShapeItem: (id: string) => `Case '${id}' needs a routine and an expected status.`,
  templateMissing: (token: string) => `No earlier case provides ${token}.`,
  templateShape: (token: string) => `${token} is not {{<id>.response.<path>}}.`,
  personMissing: (name: string) => `No seeded person is named '${name}'.`,
  personAmbiguous: (name: string) => `More than one seeded person is named '${name}'.`,
  tableMissing: (name: string) => `No Postgres table matches the logical name '${name}'.`,
  tableAmbiguous: (name: string) => `More than one Postgres table matches the logical name '${name}'.`,
  commandFailed: (command: string) => `${command} failed.`,
  cmShape: 'The cm block must be an object with a script.',
  cmOperation: (name: string) => `The cm operation '${name}' is not a call in the contract.`,
  cmScriptShape: (name: string) =>
    `The cm script for '${name}' must be { ok: true, output } or { ok: false, code, message }.`,
  cmPeople: 'The cm people map must name a seeded person and a cm user id.',
  cmExpectWithoutBlock: (id: string) => `Case '${id}' expects cm calls, and the case file has no cm block.`,
  cmUnscripted: (operation: string) => `cm_sem_roteiro: ${operation}`,
  cmCallMissing: (operation: string) => `cm call ${operation} was not made`,
  cmCallInput: (operation: string) => `cm call ${operation} input does not include the expected fields`,
  cmInputMissing: (path: string) => `cm bench: input.${path} missing`,
  seedPath: (path: string) => `The seed person path '${path}' is not a field of the case input.`,
} as const;

const CM_ERROR_CODES = new Set<ConnectionErrorCode>([
  'not_found', 'disabled', 'unavailable', 'conflict', 'refused', 'forbidden', 'invalid',
]);

export class ProofHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProofHarnessError';
  }
}

export type ProofVerdict = 'ok' | 'diverge' | 'erro_do_arnes';

export interface ProofExpect {
  status?: number;
  errorCode?: string;
  has?: readonly string[];
  equals?: Readonly<Record<string, string | number | boolean | null>>;
}

export type ProofCmAnswer =
  | { ok: true; output: CmCallOperations[CmCallId]['output'] }
  | { ok: false; code: ConnectionErrorCode; message: string };

export interface ProofCmBlock {
  script: Partial<Record<CmCallId, ProofCmAnswer>>;
  people: Readonly<Record<string, string>>;
}

export interface ProofExpectCmCall {
  operation: CmCallId;
  inputHas: Readonly<Record<string, unknown>>;
}

export interface ProofCmCallSeen {
  operationId: string;
  input: unknown;
}

export interface ProofCmInputMiss {
  operation: string;
  path: string;
}

export interface ProofCase {
  id: string;
  routine: string;
  actorName?: string;
  input: unknown;
  expect: ProofExpect;
  countTables: readonly string[];
  expectRowDelta: readonly ProofRowDelta[];
  expectCmCalls: readonly ProofExpectCmCall[];
  seedPersonRef: Readonly<Record<string, string>>;
}

export interface ProofRowDelta {
  table: string;
  delta: number;
}

export interface ProofParallel {
  id: string;
  caseIds: readonly string[];
}

export type ProofStep =
  | { kind: 'case'; case: ProofCase }
  | { kind: 'parallel'; parallel: ProofParallel };

export interface ProofFile {
  module: string;
  steps: readonly ProofStep[];
  casesById: ReadonlyMap<string, ProofCase>;
  cm?: ProofCmBlock;
}

export interface ProofRowCount {
  table: string;
  before: number;
  after: number;
}

export interface ProofCaseReport {
  id: string;
  routine: string;
  actor: string;
  statusCode: number | null;
  response: unknown;
  verdict: ProofVerdict;
  difference: string;
  rows: readonly ProofRowCount[];
}

export interface ProofReport {
  module: string;
  cases: readonly ProofCaseReport[];
}

export interface StoredCaseOutput {
  statusCode: number;
  response: unknown;
}

export interface ProofArgs {
  client: string;
  module: string;
  casesPath: string;
  outPath: string;
  pgBin?: string;
}

export interface ProofRunResult {
  exitCode: number;
  clusterDir: string;
  report: ProofReport;
}

interface DisposableCluster {
  dir: string;
  port: number;
  url: string;
  stop: () => Promise<void>;
}

const cmCaseStorage = new AsyncLocalStorage<CmCaseBucket>();
const patchedCmBenches = new WeakSet<CmBench>();

export function redactSecrets(value: string): string {
  return value
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/giu, '[redacted]')
    .replace(/\b(?:password|token|secret|api[_-]?key)=\S+/giu, '[redacted]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/"(password|token)"\s*:\s*"(?:\\.|[^"\\])*"/giu, '"$1":"[redacted]"');
}

export function redactStructuredSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redactStructuredSecrets(item));
  if (value !== null && typeof value === 'object') {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      next[key] = SECRET_FIELD.test(key) ? '[redacted]' : redactStructuredSecrets(item);
    }
    return next;
  }
  return value;
}

export function truncateResponse(value: unknown, maxBytes = RESPONSE_LIMIT_BYTES): unknown {
  const raw = JSON.stringify(redactStructuredSecrets(value));
  if (raw === undefined) return null;
  const safe = redactSecrets(raw);
  if (Buffer.byteLength(safe, 'utf8') <= maxBytes) {
    try {
      return JSON.parse(safe) as unknown;
    } catch {
      return safe;
    }
  }
  return Buffer.from(safe, 'utf8').subarray(0, maxBytes).toString('utf8');
}

export function applyCaseTemplates(
  value: unknown,
  outputs: ReadonlyMap<string, StoredCaseOutput>,
): unknown {
  if (typeof value === 'string') return applyStringTemplate(value, outputs);
  if (Array.isArray(value)) return value.map((item) => applyCaseTemplates(item, outputs));
  if (value !== null && typeof value === 'object') {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      next[key] = applyCaseTemplates(item, outputs);
    }
    return next;
  }
  return value;
}

function applyStringTemplate(value: string, outputs: ReadonlyMap<string, StoredCaseOutput>): unknown {
  const whole = value.match(/^\{\{([^{}]+)\}\}$/u);
  if (whole?.[1]) return resolveTemplate(whole[1], outputs);
  if (!value.includes('{{')) return value;
  return value.replace(/\{\{([^{}]+)\}\}/gu, (_match, token: string) => {
    const resolved = resolveTemplate(token, outputs);
    return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
  });
}

function resolveTemplate(token: string, outputs: ReadonlyMap<string, StoredCaseOutput>): unknown {
  const marker = '.response.';
  const at = token.indexOf(marker);
  if (at <= 0) throw new ProofHarnessError(phrase.templateShape(`{{${token}}}`));
  const id = token.slice(0, at);
  const path = token.slice(at + 1);
  const stored = outputs.get(id);
  if (!stored) throw new ProofHarnessError(phrase.templateMissing(`{{${token}}}`));
  const found = valueAt({ response: stored.response, statusCode: stored.statusCode }, path);
  if (found === undefined) throw new ProofHarnessError(phrase.templateMissing(`{{${token}}}`));
  return found;
}

function valueAt(root: unknown, path: string): unknown {
  let current = root;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function judgeCase(input: {
  statusCode: number;
  payload: unknown;
  errorCode?: string | null;
  expect: ProofExpect;
  expectedDeltas: readonly ProofRowDelta[];
  measuredDeltas: readonly ProofRowDelta[];
}): { verdict: 'ok' | 'diverge'; difference: string } {
  const differences: string[] = [];
  if (input.expect.status !== undefined && input.statusCode !== input.expect.status) {
    differences.push(`status ${input.statusCode} !== ${input.expect.status}`);
  }
  if (input.expect.errorCode !== undefined && input.errorCode !== input.expect.errorCode) {
    differences.push(`errorCode ${input.errorCode ?? ''} !== ${input.expect.errorCode}`);
  }
  for (const path of input.expect.has ?? []) {
    if (valueAt(input.payload, path) === undefined) differences.push(`missing ${path}`);
  }
  for (const [path, expected] of Object.entries(input.expect.equals ?? {})) {
    const actual = valueAt(input.payload, path);
    if (!sameJsonValue(actual, expected)) {
      const leaf = path.split('.').pop() ?? '';
      const hide = SECRET_FIELD.test(leaf);
      const left = hide ? '[redacted]' : redactStructuredSecrets(actual);
      const right = hide ? '[redacted]' : redactStructuredSecrets(expected);
      differences.push(`${path}: ${JSON.stringify(left)} !== ${JSON.stringify(right)}`);
    }
  }
  for (const row of input.expectedDeltas) {
    const actual = input.measuredDeltas.find((item) => item.table === row.table)?.delta;
    if (actual !== row.delta) differences.push(`${row.table} delta ${String(actual)} !== ${row.delta}`);
  }
  const unique = [...new Set(differences)];
  if (unique.length === 0) return { verdict: 'ok', difference: '' };
  return { verdict: 'diverge', difference: redactSecrets(unique.join('; ')) };
}

function sameJsonValue(actual: unknown, expected: string | number | boolean | null): boolean {
  return actual === expected;
}

export function judgeCmCalls(input: {
  scripted: readonly string[];
  calls: readonly ProofCmCallSeen[];
  expectCmCalls: readonly ProofExpectCmCall[];
  inputMisses?: readonly ProofCmInputMiss[];
}): { difference: string } {
  const scripted = new Set(input.scripted);
  const differences: string[] = [];
  const announced = new Set<string>();
  for (const call of input.calls) {
    if (scripted.has(call.operationId) || announced.has(call.operationId)) continue;
    announced.add(call.operationId);
    differences.push(phrase.cmUnscripted(call.operationId));
  }
  const used = new Set<number>();
  for (const expected of input.expectCmCalls) {
    const index = input.calls.findIndex((call, at) => (
      !used.has(at)
      && call.operationId === expected.operation
      && inputHasMatches(call.input, expected.inputHas)
    ));
    if (index >= 0) {
      used.add(index);
      continue;
    }
    const sameOperation = input.calls.some((call) => call.operationId === expected.operation);
    differences.push(sameOperation ? phrase.cmCallInput(expected.operation) : phrase.cmCallMissing(expected.operation));
  }
  for (const miss of input.inputMisses ?? []) differences.push(phrase.cmInputMissing(miss.path));
  return { difference: [...new Set(differences)].join('; ') };
}

function inputHasMatches(input: unknown, expected: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(expected);
  if (keys.length === 0) return true;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  return keys.every((key) => sameUnknown(valueAt(input, key), expected[key]));
}

function sameUnknown(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export async function withCmCaseContext<T>(fn: () => Promise<T>): Promise<{
  value: T;
  cmCalls: ProofCmCallSeen[];
  inputMisses: ProofCmInputMiss[];
}> {
  const bucket: CmCaseBucket = { calls: [], misses: [] };
  const value = await cmCaseStorage.run(bucket, fn);
  return { value, cmCalls: bucket.calls, inputMisses: bucket.misses };
}

export function attachCmCaseContextToBench(bench: CmBench): void {
  if (patchedCmBenches.has(bench)) return;
  patchedCmBenches.add(bench);
  const calls = bench.calls;
  const originalPush = calls.push;
  calls.push = function patchedPush(...items: typeof calls[number][]): number {
    const bucket = cmCaseStorage.getStore();
    if (bucket) {
      for (const item of items) {
        bucket.calls.push({ operationId: item.operationId, input: item.input });
      }
    }
    return originalPush.apply(this, items as [typeof calls[number]]);
  };
}

export function cmScriptOf(block: ProofCmBlock, inputMisses?: ProofCmInputMiss[]): CmScript {
  const recorded = inputMisses ?? [];
  const script: Record<string, (input: unknown) => ConnectionResult> = {};
  for (const [operation, result] of Object.entries(block.script)) {
    if (!result) continue;
    const answer = result;
    script[operation] = (input: unknown) => {
      if (!answer.ok) return answer;
      const misses: string[] = [];
      const output = applyInputTemplates(answer.output, input, misses);
      if (misses.length === 0) return { ok: true, output: output as CmCallOperations[CmCallId]['output'] };
      const bucket = cmCaseStorage.getStore();
      for (const path of misses) {
        const miss = { operation, path };
        if (bucket) bucket.misses.push(miss);
        else recorded.push(miss);
      }
      const path = misses[0] ?? '';
      return { ok: false, code: 'unavailable', message: phrase.cmInputMissing(path) };
    };
  }
  return script as CmScript;
}

function applyInputTemplates(value: unknown, input: unknown, misses: string[]): unknown {
  if (typeof value === 'string') return applyInputString(value, input, misses);
  if (Array.isArray(value)) return value.map((item) => applyInputTemplates(item, input, misses));
  if (value !== null && typeof value === 'object') {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) next[key] = applyInputTemplates(item, input, misses);
    return next;
  }
  return value;
}

function applyInputString(value: string, input: unknown, misses: string[]): unknown {
  const pattern = /\{\{input\.([^{}]+)\}\}/gu;
  const tokens = [...value.matchAll(pattern)];
  if (tokens.length === 0) return value;
  const resolved = new Map<string, unknown>();
  const started = misses.length;
  for (const token of tokens) {
    const path = token[1] ?? '';
    if (resolved.has(path) || misses.includes(path)) continue;
    const found = path === '' ? undefined : valueAt(input, path);
    if (found === undefined) {
      misses.push(path);
      continue;
    }
    resolved.set(path, found);
  }
  if (misses.length > started) return value;
  const whole = value.match(/^\{\{input\.([^{}]+)\}\}$/u);
  if (whole?.[1] && tokens.length === 1) return resolved.get(whole[1]);
  pattern.lastIndex = 0;
  return value.replace(pattern, (_match, path: string) => {
    const found = resolved.get(path);
    return typeof found === 'string' ? found : JSON.stringify(found);
  });
}

export async function applySeedPersonRefs(
  input: unknown,
  refs: Readonly<Record<string, string>>,
  personOf: (name: string) => Promise<{ mdmId: string }>,
): Promise<unknown> {
  const entries = Object.entries(refs);
  if (entries.length === 0) return input;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ProofHarnessError(phrase.seedPath(entries[0]?.[0] ?? 'input'));
  }
  const next = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
  for (const [path, name] of entries) {
    const person = await personOf(name);
    if (!person.mdmId) throw new ProofHarnessError(phrase.personMissing(name));
    writeAt(next, path, person.mdmId);
  }
  return next;
}

function writeAt(root: Record<string, unknown>, path: string, value: string): void {
  const parts = path.split('.');
  const leaf = parts[parts.length - 1] ?? '';
  if (leaf === '' || parts.some((part) => part === '')) throw new ProofHarnessError(phrase.seedPath(path));
  let current = root;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (next === undefined || next === null) {
      const created: Record<string, unknown> = {};
      current[part] = created;
      current = created;
      continue;
    }
    if (typeof next !== 'object' || Array.isArray(next)) throw new ProofHarnessError(phrase.seedPath(path));
    current = next as Record<string, unknown>;
  }
  current[leaf] = value;
}

export async function resolveCmPeople(
  people: Readonly<Record<string, string>>,
  personOf: (name: string) => Promise<{ mdmId: string }>,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  for (const [name, cmUserId] of Object.entries(people)) {
    const person = await personOf(name);
    resolved[person.mdmId] = cmUserId;
  }
  return resolved;
}

export function parseProofArgs(argv: readonly string[]): ProofArgs {
  let client = '';
  let moduleId = '';
  let casesPath = '';
  let outPath = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--client' || arg === '--module' || arg === '--cases' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new ProofHarnessError(phrase.missingValue(arg));
      if (arg === '--client') client = value;
      if (arg === '--module') moduleId = value;
      if (arg === '--cases') casesPath = value;
      if (arg === '--out') outPath = value;
      i += 1;
      continue;
    }
    throw new ProofHarnessError(phrase.unknownArg(arg));
  }
  if (!/^[1-9][0-9]*$/u.test(client)) throw new ProofHarnessError(phrase.clientRequired);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/u.test(moduleId)) throw new ProofHarnessError(phrase.moduleRequired);
  if (!casesPath) throw new ProofHarnessError(phrase.casesRequired);
  if (!outPath) throw new ProofHarnessError(phrase.outRequired);
  return { client, module: moduleId, casesPath, outPath };
}

export function parseProofFile(raw: unknown, moduleId: string): ProofFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProofHarnessError(phrase.caseShape);
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.module !== 'string' || !Array.isArray(record.cases)) {
    throw new ProofHarnessError(phrase.caseShape);
  }
  if (record.module !== moduleId) throw new ProofHarnessError(phrase.moduleMismatch(record.module, moduleId));
  const casesById = new Map<string, ProofCase>();
  const steps: ProofStep[] = [];
  for (const item of record.cases) {
    const step = parseStep(item, casesById);
    steps.push(step);
    if (step.kind === 'case') casesById.set(step.case.id, step.case);
  }
  for (const step of steps) {
    if (step.kind !== 'parallel') continue;
    if (step.parallel.caseIds.length === 0) throw new ProofHarnessError(phrase.parallelEmpty(step.parallel.id));
    for (const id of step.parallel.caseIds) {
      if (!casesById.has(id)) throw new ProofHarnessError(phrase.parallelMissing(step.parallel.id, id));
    }
  }
  const cmBlock = parseCm(record.cm);
  for (const step of steps) {
    if (step.kind === 'case' && step.case.expectCmCalls.length > 0 && !cmBlock) {
      throw new ProofHarnessError(phrase.cmExpectWithoutBlock(step.case.id));
    }
  }
  return { module: record.module, steps, casesById, ...(cmBlock ? { cm: cmBlock } : {}) };
}

function parseStep(item: unknown, casesById: ReadonlyMap<string, ProofCase>): ProofStep {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new ProofHarnessError(phrase.caseShape);
  }
  const record = item as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id === '') throw new ProofHarnessError(phrase.caseId);
  if (casesById.has(record.id)) throw new ProofHarnessError(phrase.duplicateId(record.id));
  if (Array.isArray(record.parallel)) {
    const caseIds = record.parallel.filter((id): id is string => typeof id === 'string' && id !== '');
    if (caseIds.length !== record.parallel.length) throw new ProofHarnessError(phrase.parallelEmpty(record.id));
    return { kind: 'parallel', parallel: { id: record.id, caseIds } };
  }
  if (typeof record.routine !== 'string' || record.routine === '') {
    throw new ProofHarnessError(phrase.caseShapeItem(record.id));
  }
  const expect = parseExpect(record.expect, record.id);
  const actorName = parseActor(record.actor, record.id);
  return {
    kind: 'case',
    case: {
      id: record.id,
      routine: record.routine,
      ...(actorName ? { actorName } : {}),
      input: record.input ?? {},
      expect,
      countTables: parseStringList(record.countTables, record.id),
      expectRowDelta: parseDeltas(record.expectRowDelta, record.id),
      expectCmCalls: parseExpectCmCalls(record.expectCmCalls, record.id),
      seedPersonRef: parseSeedPersonRef(record.seedPersonRef, record.id),
    },
  };
}

function parseCm(value: unknown): ProofCmBlock | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProofHarnessError(phrase.cmShape);
  const record = value as Record<string, unknown>;
  if (!record.script || typeof record.script !== 'object' || Array.isArray(record.script)) {
    throw new ProofHarnessError(phrase.cmShape);
  }
  const script: Partial<Record<CmCallId, ProofCmAnswer>> = {};
  for (const [operation, entry] of Object.entries(record.script)) {
    if (!isCmCallId(operation)) throw new ProofHarnessError(phrase.cmOperation(operation));
    script[operation] = parseCmAnswer(operation, entry);
  }
  return { script, people: parseCmPeople(record.people) };
}

function parseCmAnswer(operation: CmCallId, value: unknown): ProofCmAnswer {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.cmScriptShape(operation));
  }
  const record = value as Record<string, unknown>;
  if (record.ok === true) {
    if (!Object.prototype.hasOwnProperty.call(record, 'output')) throw new ProofHarnessError(phrase.cmScriptShape(operation));
    return { ok: true, output: record.output as CmCallOperations[CmCallId]['output'] };
  }
  if (record.ok === false && typeof record.message === 'string' && isConnectionErrorCode(record.code)) {
    return { ok: false, code: record.code, message: record.message };
  }
  throw new ProofHarnessError(phrase.cmScriptShape(operation));
}

function parseCmPeople(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProofHarnessError(phrase.cmPeople);
  const people: Record<string, string> = {};
  for (const [name, cmUserId] of Object.entries(value)) {
    if (name === '' || typeof cmUserId !== 'string' || cmUserId === '') throw new ProofHarnessError(phrase.cmPeople);
    people[name] = cmUserId;
  }
  return people;
}

function parseExpectCmCalls(value: unknown, id: string): ProofExpectCmCall[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ProofHarnessError(phrase.caseShapeItem(id));
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ProofHarnessError(phrase.caseShapeItem(id));
    const record = item as Record<string, unknown>;
    if (typeof record.operation !== 'string' || !isCmCallId(record.operation)) {
      throw new ProofHarnessError(phrase.cmOperation(String(record.operation)));
    }
    return { operation: record.operation, inputHas: parseInputHas(record.inputHas, id) };
  });
}

function parseInputHas(value: unknown, id: string): Readonly<Record<string, unknown>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProofHarnessError(phrase.caseShapeItem(id));
  const inputHas: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) inputHas[key] = parseJsonValue(item, id);
  return inputHas;
}

function parseJsonValue(value: unknown, id: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => parseJsonValue(item, id));
  if (typeof value === 'object') {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) next[key] = parseJsonValue(item, id);
    return next;
  }
  throw new ProofHarnessError(phrase.caseShapeItem(id));
}

function isCmCallId(value: string): value is CmCallId {
  return cm.operations.some((operation) => operation.direction === 'call' && operation.operationId === value);
}

function isConnectionErrorCode(value: unknown): value is ConnectionErrorCode {
  return typeof value === 'string' && CM_ERROR_CODES.has(value as ConnectionErrorCode);
}

function parseExpect(value: unknown, id: string): ProofExpect {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  const record = value as Record<string, unknown>;
  const hasStatus = typeof record.status === 'number';
  const hasErrorCode = typeof record.errorCode === 'string' && record.errorCode !== '';
  if (record.status !== undefined && !hasStatus) throw new ProofHarnessError(phrase.caseShapeItem(id));
  if (record.errorCode !== undefined && !hasErrorCode) throw new ProofHarnessError(phrase.caseShapeItem(id));
  if (!hasStatus && !hasErrorCode) throw new ProofHarnessError(phrase.caseShapeItem(id));
  const expect: ProofExpect = {};
  if (hasStatus) expect.status = record.status as number;
  if (hasErrorCode) expect.errorCode = record.errorCode as string;
  if (record.has !== undefined) expect.has = parseStringList(record.has, id);
  if (record.equals !== undefined) expect.equals = parseEquals(record.equals, id);
  return expect;
}

function parseEquals(value: unknown, id: string): Readonly<Record<string, string | number | boolean | null>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  const equals: Record<string, string | number | boolean | null> = {};
  for (const [path, item] of Object.entries(value)) {
    if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean' && item !== null) {
      throw new ProofHarnessError(phrase.caseShapeItem(id));
    }
    equals[path] = item;
  }
  return equals;
}

function parseSeedPersonRef(value: unknown, id: string): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  const refs: Record<string, string> = {};
  for (const [path, name] of Object.entries(value)) {
    if (path === '' || path.startsWith('.') || path.endsWith('.') || path.includes('..')) {
      throw new ProofHarnessError(phrase.seedPath(path));
    }
    if (typeof name !== 'string' || name === '') throw new ProofHarnessError(phrase.caseShapeItem(id));
    refs[path] = name;
  }
  return refs;
}

function parseActor(value: unknown, id: string): string | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  const name = (value as Record<string, unknown>).seedPerson;
  if (typeof name !== 'string' || name === '') throw new ProofHarnessError(phrase.caseShapeItem(id));
  return name;
}

function parseStringList(value: unknown, id: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  return value as string[];
}

function parseDeltas(value: unknown, id: string): ProofRowDelta[] {
  if (value === undefined) return [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProofHarnessError(phrase.caseShapeItem(id));
  }
  return Object.entries(value).map(([table, delta]) => {
    if (table === '' || typeof delta !== 'number') throw new ProofHarnessError(phrase.caseShapeItem(id));
    return { table, delta };
  });
}

export function renderTextReport(report: ProofReport): string {
  const lines: string[] = [];
  for (const item of report.cases) {
    lines.push(`${item.id}\t${item.routine}\t${item.actor}\t${item.statusCode ?? ''}\t${item.verdict}\t${item.difference}`);
    for (const row of item.rows) {
      lines.push(`  ${row.table}\t${row.before}\t${row.after}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function runRealDbProof(args: ProofArgs): Promise<ProofRunResult> {
  const bin = args.pgBin ?? pgBinDir();
  assertBinaries(bin);
  const savedEnv = captureProofEnv();
  let cluster: DisposableCluster | null = null;
  let releasePool = false;
  let bench: CmBench | undefined;
  let inputMisses: ProofCmInputMiss[] = [];
  let report: ProofReport = { module: args.module, cases: [] };
  try {
    cluster = await startDisposableCluster(bin);
    pointProcessAtCluster(args.client, cluster.url);
    releasePool = true;
    await runMigrations();
    const file = parseProofFile(JSON.parse(readFileSync(args.casesPath, 'utf8')) as unknown, args.module);
    const installed = await installProofCmBench(file, args.client);
    bench = installed?.bench;
    inputMisses = installed?.inputMisses ?? [];
    report = await executeFile(file, args, bench, inputMisses);
    writeReport(args.outPath, report);
    const exitCode = report.cases.every((item) => item.verdict === 'ok') ? 0 : 1;
    return { exitCode, clusterDir: cluster.dir, report };
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    if (report.cases.length === 0) {
      report = {
        module: args.module,
        cases: [{
          id: 'harness',
          routine: '',
          actor: '',
          statusCode: null,
          response: null,
          verdict: 'erro_do_arnes',
          difference: message,
          rows: [],
        }],
      };
    }
    try { writeReport(args.outPath, report); } catch { /* the original failure is the one that matters */ }
    console.error(message);
    return { exitCode: 1, clusterDir: cluster?.dir ?? '', report };
  } finally {
    try {
      bench?.restore();
    } catch (error) {
      console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
    }
    if (releasePool) await releaseSharedPool();
    await cluster?.stop();
    restoreProofEnv(savedEnv);
  }
}

function captureProofEnv(): Record<'APP_ENV' | 'RUNTIME_MODE' | 'PROJECT_ID' | 'COLLAB_PROJECT_ID' | 'DATABASE_URL_TEST', string | undefined> {
  return {
    APP_ENV: process.env.APP_ENV,
    RUNTIME_MODE: process.env.RUNTIME_MODE,
    PROJECT_ID: process.env.PROJECT_ID,
    COLLAB_PROJECT_ID: process.env.COLLAB_PROJECT_ID,
    DATABASE_URL_TEST: process.env.DATABASE_URL_TEST,
  };
}

function restoreProofEnv(saved: ReturnType<typeof captureProofEnv>): void {
  for (const key of Object.keys(saved) as (keyof ReturnType<typeof captureProofEnv>)[]) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

interface RanCase {
  proofCase: ProofCase;
  statusCode: number | null;
  response: unknown;
  payload: unknown;
  errorCode: string | null;
  harnessError: string | null;
  cmCalls: readonly ProofCmCallSeen[];
  inputMisses: readonly ProofCmInputMiss[];
}

async function installProofCmBench(
  file: ProofFile,
  projectId: string,
): Promise<{ bench: CmBench; inputMisses: ProofCmInputMiss[] } | undefined> {
  if (!file.cm) return undefined;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_TEST });
  pool.on('error', (error: Error) => {
    console.error(redactSecrets(error.message));
  });
  try {
    const people = await resolveCmPeople(file.cm.people, (name) => personByName(pool, name));
    const inputMisses: ProofCmInputMiss[] = [];
    try {
      const bench = installCmBench(projectId, cmScriptOf(file.cm, inputMisses), { people });
      attachCmCaseContextToBench(bench);
      return { bench, inputMisses };
    } catch (error) {
      setCmBenchForTests(undefined);
      throw error;
    }
  } finally {
    await pool.end();
  }
}

async function executeFile(
  file: ProofFile,
  args: ProofArgs,
  bench: CmBench | undefined,
  inputMisses: readonly ProofCmInputMiss[],
): Promise<ProofReport> {
  const env = readAppEnv();
  const definitions = (await loadResolvedTableDefinitions(env)).filter((definition) => usesPostgres(definition));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_TEST });
  pool.on('error', (error: Error) => {
    console.error(redactSecrets(error.message));
  });
  const outputs = new Map<string, StoredCaseOutput>();
  const reports: ProofCaseReport[] = [];
  const parallelIds = new Set(file.steps.flatMap((step) => step.kind === 'parallel' ? step.parallel.caseIds : []));
  try {
    for (const step of file.steps) {
      if (step.kind === 'case') {
        if (parallelIds.has(step.case.id)) continue;
        reports.push(await runCountedCase(step.case, args, definitions, pool, outputs, bench, file.cm, inputMisses));
        continue;
      }
      const group = step.parallel.caseIds.map((id) => {
        const proofCase = file.casesById.get(id);
        if (!proofCase) throw new ProofHarnessError(phrase.parallelMissing(step.parallel.id, id));
        return proofCase;
      });
      const tables = [...new Set(group.flatMap((proofCase) => tablesOf(proofCase)))];
      const before = await countTables(pool, definitions, tables, args);
      const settled = await Promise.all(group.map(async (proofCase) => runOneCase(proofCase, args, pool, outputs, bench, inputMisses)));
      const after = await countTables(pool, definitions, tables, args);
      for (const item of settled) reports.push(finishCase(item, tablesOf(item.proofCase), before, after, file.cm));
    }
  } finally {
    await pool.end();
  }
  return { module: file.module, cases: reports };
}

async function runCountedCase(
  proofCase: ProofCase,
  args: ProofArgs,
  definitions: readonly ResolvedTableDefinition[],
  pool: Pool,
  outputs: Map<string, StoredCaseOutput>,
  bench: CmBench | undefined,
  cmBlock: ProofCmBlock | undefined,
  inputMisses: readonly ProofCmInputMiss[],
): Promise<ProofCaseReport> {
  const tables = tablesOf(proofCase);
  try {
    const before = await countTables(pool, definitions, tables, args);
    const ran = await runOneCase(proofCase, args, pool, outputs, bench, inputMisses);
    const after = await countTables(pool, definitions, tables, args);
    return finishCase(ran, tables, before, after, cmBlock);
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    return baseReport(proofCase, null, null, 'erro_do_arnes', message);
  }
}

async function runOneCase(
  proofCase: ProofCase,
  args: ProofArgs,
  pool: Pool,
  outputs: Map<string, StoredCaseOutput>,
  bench: CmBench | undefined,
  inputMisses: readonly ProofCmInputMiss[],
): Promise<RanCase> {
  const ran = await withCmCaseContext(async (): Promise<Omit<RanCase, 'cmCalls' | 'inputMisses'>> => {
    try {
    const templated = applyCaseTemplates(proofCase.input, outputs);
    const input = await applySeedPersonRefs(templated, proofCase.seedPersonRef, (name) => personByName(pool, name));
    const actor = proofCase.actorName ? await personByName(pool, proofCase.actorName) : undefined;
    const companyId = getResolvedOrganizationCompanyId();
    const executed = await execBff(
      {
        routine: proofCase.routine,
        params: input,
        meta: {
          source: 'test',
          ...(actor ? { actorId: actor.mdmId } : {}),
        },
      },
      createRequestContext(getSharedDataRuntime(), {
        moduleId: args.module,
        sessionContext: {
          ...(companyId ? { activeCompanyId: companyId } : {}),
          ...(actor ? { actorId: actor.mdmId, person: actor } : {}),
        },
      }),
    );
    const payload = executed.response.data ?? executed.response;
    outputs.set(proofCase.id, { statusCode: executed.statusCode, response: payload });
    return {
      proofCase,
      statusCode: executed.statusCode,
      response: truncateResponse(executed.response),
      payload,
      errorCode: errorCodeOf(executed.response),
      harnessError: null,
    };
  } catch (error) {
    return {
      proofCase,
      statusCode: null,
      response: null,
      payload: null,
      errorCode: null,
      harnessError: redactSecrets(error instanceof Error ? error.message : String(error)),
    };
    }
  });
  void inputMisses;
  void bench;
  return { ...ran.value, cmCalls: ran.cmCalls, inputMisses: ran.inputMisses };
}

function errorCodeOf(response: unknown): string | null {
  if (response === null || typeof response !== 'object') return null;
  const error = (response as { error?: unknown }).error;
  if (error === null || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : null;
}

function callsSince(bench: CmBench | undefined, from: number): ProofCmCallSeen[] {
  return (bench?.calls.slice(from) ?? []).map((call) => ({ operationId: call.operationId, input: call.input }));
}

function finishCase(
  ran: RanCase,
  tables: readonly string[],
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  cmBlock: ProofCmBlock | undefined,
): ProofCaseReport {
  const rows = tables.map((table) => ({
    table,
    before: before.get(table) ?? 0,
    after: after.get(table) ?? 0,
  }));
  const cmDifference = judgeCmCalls({
    scripted: Object.keys(cmBlock?.script ?? {}),
    calls: ran.cmCalls,
    expectCmCalls: ran.proofCase.expectCmCalls,
    inputMisses: ran.inputMisses,
  }).difference;
  if ((ran.harnessError !== null || ran.statusCode === null) && cmDifference === '') {
    return { ...baseReport(ran.proofCase, ran.statusCode, ran.response, 'erro_do_arnes', ran.harnessError ?? phrase.commandFailed('case')), rows };
  }
  const measuredDeltas = ran.proofCase.expectRowDelta.map((row) => ({
    table: row.table,
    delta: (after.get(row.table) ?? 0) - (before.get(row.table) ?? 0),
  }));
  const caseDifference = ran.statusCode === null
    ? (ran.harnessError ?? phrase.commandFailed('case'))
    : judgeCase({
      statusCode: ran.statusCode,
      payload: ran.payload,
      expect: ran.proofCase.expect,
      errorCode: ran.errorCode,
      expectedDeltas: ran.proofCase.expectRowDelta,
      measuredDeltas,
    }).difference;
  const difference = [cmDifference, caseDifference].filter((part) => part !== '').join('; ');
  return { ...baseReport(ran.proofCase, ran.statusCode, ran.response, difference === '' ? 'ok' : 'diverge', difference), rows };
}

function tablesOf(proofCase: ProofCase): string[] {
  return [...new Set([...proofCase.countTables, ...proofCase.expectRowDelta.map((row) => row.table)])];
}

function baseReport(
  proofCase: ProofCase,
  statusCode: number | null,
  response: unknown,
  verdict: ProofVerdict,
  difference: string,
): ProofCaseReport {
  return {
    id: proofCase.id,
    routine: proofCase.routine,
    actor: proofCase.actorName ?? '',
    statusCode,
    response,
    verdict,
    difference: redactSecrets(difference),
    rows: [],
  };
}

async function countTables(
  pool: Pool,
  definitions: readonly ResolvedTableDefinition[],
  tables: readonly string[],
  args: ProofArgs,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of tables) {
    const definition = resolveLogicalTable(definitions, table, args);
    const result = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${quoteIdentifier(definition.tableName)}`,
    );
    counts.set(table, result.rows[0]?.n ?? 0);
  }
  return counts;
}

function matchesLogicalTable(definition: ResolvedTableDefinition, name: string): boolean {
  if (matchesTableLookup(definition, name)) return true;
  return definition.logicalTableName.toLowerCase() === name.toLowerCase();
}

function resolveLogicalTable(
  definitions: readonly ResolvedTableDefinition[],
  name: string,
  args: ProofArgs,
): ResolvedTableDefinition {
  const matches = definitions.filter((definition) => matchesLogicalTable(definition, name));
  const narrowed = matches.filter((definition) => definition.moduleId === args.module || definition.projectId === args.client);
  const chosen = narrowed.length > 0 ? narrowed : matches;
  if (chosen.length === 0) throw new ProofHarnessError(phrase.tableMissing(name));
  if (chosen.length > 1) throw new ProofHarnessError(phrase.tableAmbiguous(name));
  const definition = chosen[0];
  if (!definition) throw new ProofHarnessError(phrase.tableMissing(name));
  return definition;
}

async function personByName(pool: Pool, name: string): Promise<PlatformSessionPerson> {
  const result = await pool.query<{ mdmId: string }>(
    `SELECT "mdmId" FROM ${quoteIdentifier('mdm_documents_entities_index')} WHERE subtype = 'Person' AND name = $1`,
    [name],
  );
  if (result.rows.length === 0) throw new ProofHarnessError(phrase.personMissing(name));
  if (result.rows.length > 1) throw new ProofHarnessError(phrase.personAmbiguous(name));
  const mdmId = result.rows[0]?.mdmId;
  if (!mdmId) throw new ProofHarnessError(phrase.personMissing(name));
  return { mdmId, email: '', name };
}

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(identifier)) {
    throw new ProofHarnessError(phrase.tableMissing(identifier));
  }
  return `"${identifier}"`;
}

function pointProcessAtCluster(client: string, url: string): void {
  process.env.APP_ENV = 'development';
  process.env.RUNTIME_MODE = 'postgres';
  process.env.PROJECT_ID = client;
  process.env.COLLAB_PROJECT_ID = client;
  const mode = readProjectMode(client);
  if (!isTestMode(mode)) throw new ProofHarnessError(phrase.notTestMode(mode));
  const selected = databaseUrlEnvFor(mode);
  if (selected !== 'DATABASE_URL_TEST') throw new ProofHarnessError(phrase.testUrlNotSelected);
  process.env[selected] = url;
}

function writeReport(outPath: string, report: ProofReport): void {
  const json = `${JSON.stringify(report, null, 2)}\n`;
  const text = renderTextReport(report);
  if (json.includes('postgresql://') || json.includes('postgres://') || text.includes('postgresql://') || text.includes('postgres://')) {
    throw new ProofHarnessError('The report contained a database URL and was not written.');
  }
  mkdirSync(join(outPath, '..'), { recursive: true });
  writeFileSync(outPath, json);
  const textPath = outPath.endsWith('.json') ? `${outPath.slice(0, -'.json'.length)}.txt` : `${outPath}.txt`;
  writeFileSync(textPath, text);
}

function pgBinDir(): string {
  const configured = process.env.PG_BIN;
  return configured && configured.trim() !== '' ? configured : DEFAULT_PG_BIN;
}

function assertBinaries(bin: string): void {
  if (!existsSync(join(bin, 'initdb')) || !existsSync(join(bin, 'pg_ctl')) || !existsSync(join(bin, 'createdb'))) {
    throw new ProofHarnessError(phrase.binariesMissing(bin));
  }
}

export interface StartDisposableClusterHooks {
  onDir?: (dir: string) => void;
  mkdirSocketDir?: (socketDir: string) => void;
  reserveFreePort?: () => Promise<number>;
}

export async function startDisposableCluster(
  bin: string,
  hooks: StartDisposableClusterHooks = {},
): Promise<DisposableCluster> {
  const dir = mkdtempSync(join(tmpdir(), 'collab-proof-'));
  hooks.onDir?.(dir);
  const dataDir = join(dir, 'data');
  const socketDir = join(dir, 'run');
  try {
    (hooks.mkdirSocketDir ?? ((path: string) => { mkdirSync(path); }))(socketDir);
    const port = await (hooks.reserveFreePort ?? reserveFreePort)();
    try {
    runPg(bin, 'initdb', ['-D', dataDir, '-U', CLUSTER_USER, '--auth=trust', '--no-instructions']);
    runPg(bin, 'pg_ctl', [
      '-D', dataDir,
      '-l', join(dir, 'postgres.log'),
      '-w',
      '-t', '60',
      'start',
      '-o', `-p ${String(port)} -k ${socketDir} -c listen_addresses=127.0.0.1`,
    ]);
    const ready = await waitUntilReady(bin, port);
    if (!ready) throw new ProofHarnessError(phrase.serverNotConfirmed);
    runPg(bin, 'createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', CLUSTER_USER, DATABASE_NAME]);
    } catch (error) {
      await stopCluster(bin, dataDir, dir);
      throw error;
    }
    return {
      dir,
      port,
      url: `postgresql://${CLUSTER_USER}@127.0.0.1:${String(port)}/${DATABASE_NAME}`,
      stop: () => stopCluster(bin, dataDir, dir),
    };
  } catch (error) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function reserveFreePort(): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await listenForPort();
    if (await portIsFree(port)) return port;
  }
  throw new ProofHarnessError(phrase.portNotConfirmed);
}

function listenForPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address !== 'string' ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else if (port === 0) reject(new ProofHarnessError(phrase.portNotConfirmed));
        else resolve(port);
      });
    });
  });
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (free: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(free);
    };
    socket.once('connect', () => finish(false));
    socket.once('error', () => finish(true));
  });
}

async function waitUntilReady(bin: string, port: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const result = spawnSync(join(bin, 'pg_isready'), ['-h', '127.0.0.1', '-p', String(port), '-U', CLUSTER_USER], {
      encoding: 'utf8',
      timeout: 2000,
    });
    if (result.status === 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function runPg(bin: string, command: string, args: readonly string[]): void {
  // An unset or invalid locale makes the macOS postmaster abort at startup; pin one.
  const result = spawnSync(join(bin, command), args, { encoding: 'utf8', timeout: 60000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
  if (result.error || result.status !== 0) {
    const detail = redactSecrets(`${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim());
    throw new ProofHarnessError(detail ? `${phrase.commandFailed(command)} ${detail}` : phrase.commandFailed(command));
  }
}

async function stopCluster(bin: string, dataDir: string, dir: string): Promise<void> {
  if (existsSync(join(dataDir, 'postmaster.pid'))) {
    spawnSync(join(bin, 'pg_ctl'), ['-D', dataDir, '-m', 'fast', '-w', '-t', '20', 'stop'], {
      encoding: 'utf8',
      timeout: 25000,
    });
  }
  const pid = readPostmasterPid(dataDir);
  if (pid !== null) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  rmSync(dir, { recursive: true, force: true });
}

function readPostmasterPid(dataDir: string): number | null {
  const path = join(dataDir, 'postmaster.pid');
  if (!existsSync(path)) return null;
  const line = readFileSync(path, 'utf8').split(/\r?\n/u)[0] ?? '';
  const pid = Number(line);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function releaseSharedPool(): Promise<void> {
  try {
    await getSharedPgPool(readAppEnv()).end();
  } catch (error) {
    console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  }
  resetSharedDataRuntime();
}

export function postgresCommandReferences(dir: string): boolean {
  if (!dir) return false;
  const result = spawnSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8', timeout: 5000 });
  return (result.stdout ?? '').includes(dir);
}

const isMainModule = process.argv[1]?.endsWith('/realDbProof.ts') || process.argv[1]?.endsWith('/realDbProof.js');

if (isMainModule) {
  runRealDbProof(parseProofArgs(process.argv.slice(2)))
    .then((result) => {
      process.exit(result.exitCode);
    })
    .catch((error: unknown) => {
      console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
      process.exit(1);
    });
}
