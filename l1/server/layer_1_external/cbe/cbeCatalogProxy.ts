/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeCatalogProxy.ts" enhancement="_blank" />
// Closed list of catalog actions on POST /exec. The server builds the sites call.
// The browser's user, organization, project and source are ignored.

import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { readCatalogConfig } from '/_102034_/l1/server/layer_1_external/cbe/cbeCatalogConfig.js';
import { resolveProjectSourcePath } from '/_102034_/l1/server/layer_1_external/cbe/cbeCompiledLocal.js';
import { assembleUploadBytes, removeUploads } from '/_102034_/l1/server/layer_1_external/cbe/cbeUploads.js';
import { projectOrganizationOf } from '/_102034_/l1/server/layer_1_external/cbe/projectOrganization.js';
import { existsSyncOrDenied } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';

export const CATALOG_ACTIONS = [
  'catalogExport',
  'catalogExported',
  'catalogFacets',
  'catalogSearch',
  'catalogItem',
  'catalogCopy',
  'catalogStar',
  'catalogComment',
  'catalogReport',
] as const;

export type CatalogAction = (typeof CATALOG_ACTIONS)[number];

/** Default sites deadline. Override with the env var of the same name. */
export const CBE_CATALOG_TIMEOUT_MS = 15_000;
/** Bucket download deadline. The sites call stays on `CBE_CATALOG_TIMEOUT_MS`. */
export const CBE_CATALOG_DOWNLOAD_TIMEOUT_MS = 60_000;
/** Both directions: the zip the browser uploads and the zip the bucket returns. */
export const CBE_CATALOG_PACKAGE_MAX_BYTES = 10_485_760;

const MODULE_ACTIONS = new Set<CatalogAction>(['catalogExport', 'catalogExported']);
const MODULE_NAME = /^[A-Za-z0-9_-]{1,100}$/u;
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/iu;
const ITEM_ID = /^[A-Za-z0-9_-]{1,200}$/u;
const SHORT_TOKEN = /^[A-Za-z0-9_-]{1,40}$/u;
const LANG = /^[A-Za-z]{2,12}(?:-[A-Za-z0-9]{1,8})?$/u;

const ACTION_SET = new Set<string>(CATALOG_ACTIONS);

export function isCatalogAction(action: string): action is CatalogAction {
  return ACTION_SET.has(action);
}

export interface CatalogCaller {
  email?: string;
  /** Session name. Empty falls back to the local part of the e-mail. */
  name?: string;
  /** Organization the session brought. Absent does not forbid. */
  orgId?: string;
}

export interface CatalogPlanContext {
  caller: CatalogCaller;
  projectOrgId: string | null;
  moduleExists: (moduleName: string) => boolean;
}

export interface CatalogHttpCall {
  method: 'GET' | 'PUT' | 'POST';
  path: string;
  body?: Record<string, unknown>;
}

export interface CatalogExportPlan {
  uploadId: string;
  proposed: Record<string, unknown>;
  exportedAt: string;
  moduleName: string;
  itemId?: string;
}

export interface CatalogCopyPlan {
  itemId: string;
  moduleName: string;
  version?: number;
}

export type CatalogPlan =
  | { ok: true; kind: 'call'; call: CatalogHttpCall }
  | { ok: true; kind: 'export'; exportPlan: CatalogExportPlan }
  | { ok: true; kind: 'copy'; copyPlan: CatalogCopyPlan }
  | { ok: false; statusCode: number; code: string; msg: string };

export interface CatalogResult {
  statusCode: number;
  body: Record<string, unknown>;
}

export interface CatalogCallOptions {
  projectId: number;
  caller: CatalogCaller;
  env?: Record<string, string | undefined>;
  moduleExists?: (moduleName: string) => boolean;
  /** Draft folder `setContentsPart` uses. `catalogExport` reads the zip from here. */
  uploads?: { base: string; scope: string };
}

/**
 * A module of this project is a single path segment that names a directory `l4/<module>`
 * in the project tree. The dist systems index is a different list and a stricter name.
 */
export function projectModuleDirExists(projectId: number, moduleName: string): boolean {
  if (!Number.isInteger(projectId) || projectId <= 0 || !MODULE_NAME.test(moduleName)) return false;
  const root = resolve(resolveProjectSourcePath(projectId, 'l4'));
  const dir = resolve(resolveProjectSourcePath(projectId, `l4/${moduleName}`));
  if (dir !== root && !dir.startsWith(root + sep)) {
    console.error('[cbe:catalog] module path escaped the project tree');
    return false;
  }
  if (!existsSyncOrDenied(dir)) return false;
  try {
    return statSync(dir).isDirectory();
  } catch (err) {
    console.error(`[cbe:catalog] module check failed: ${(err as Error).message}`);
    return false;
  }
}

export function planCatalogCall(action: string, body: unknown, ctx: CatalogPlanContext): CatalogPlan {
  if (!isCatalogAction(action)) {
    return fail(400, 'catalog.invalid_action', 'Unknown catalog action');
  }
  const email = (ctx.caller.email ?? '').trim();
  if (email === '') return fail(401, 'catalog.unauthorized', 'A signed-in person is required');
  const sessionOrg = (ctx.caller.orgId ?? '').trim();
  const projectOrg = (ctx.projectOrgId ?? '').trim();
  if (sessionOrg !== '' && projectOrg !== '' && sessionOrg !== projectOrg) {
    return fail(403, 'catalog.forbidden_organization', 'The session organization does not match this project');
  }
  const record = asRecord(body);
  if (action === 'catalogCopy') {
    const modulePlan = copyModuleOf(record, ctx.moduleExists);
    if (modulePlan.ok === false) return modulePlan;
    if (!record) return fail(400, 'catalog.invalid_body', 'The catalog request is invalid');
    return planCopy(record, modulePlan.moduleName);
  }
  let moduleName: string | undefined;
  if (MODULE_ACTIONS.has(action)) {
    const modulePlan = moduleOf(record, ctx.moduleExists);
    if (modulePlan.ok === false) return modulePlan;
    moduleName = modulePlan.moduleName;
  }
  if (action === 'catalogExport') {
    if (!record || !moduleName) return fail(400, 'catalog.invalid_body', 'The catalog request is invalid');
    return planExport(record, moduleName);
  }
  if (!record) return fail(400, 'catalog.invalid_body', 'The catalog request is invalid');
  const userName = displayName(email, ctx.caller.name);
  return planAction(action, record, email, userName, moduleName);
}

export async function callCatalog(
  action: string,
  body: unknown,
  options: CatalogCallOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<CatalogResult> {
  const projectId = options.projectId;
  if (!Number.isInteger(projectId) || projectId <= 0) {
    if ((options.caller.email ?? '').trim() === '') {
      return errorResult(401, 'catalog.unauthorized', 'A signed-in person is required');
    }
    console.error('[cbe:catalog] project id is missing');
    return errorResult(503, 'catalog.not_configured', 'The catalog is not configured');
  }
  const projectOrgId = projectOrganizationOf(projectId)?.id ?? null;
  const plan = planCatalogCall(action, body, {
    caller: options.caller,
    projectOrgId,
    moduleExists: options.moduleExists ?? ((moduleName) => projectModuleDirExists(projectId, moduleName)),
  });
  if (!plan.ok) return errorResult(plan.statusCode, plan.code, plan.msg);
  if (plan.kind === 'export') return runCatalogExport(plan.exportPlan, options, projectOrgId, fetchImpl);
  if (plan.kind === 'copy') return runCatalogCopy(plan.copyPlan, options, fetchImpl);
  return runCatalogJson(action, plan.call, options, fetchImpl);
}

async function runCatalogExport(
  spec: CatalogExportPlan,
  options: CatalogCallOptions,
  projectOrgId: string | null,
  fetchImpl: typeof fetch,
): Promise<CatalogResult> {
  const where = options.uploads;
  if (!where) {
    console.error('[cbe:catalog] export has no upload scope');
    return errorResult(400, 'catalog.invalid_upload', 'The upload is not available');
  }
  const env = options.env ?? process.env;
  try {
    const assembled = assembleUploadBytes(where.base, options.projectId, where.scope, spec.uploadId, 'base64');
    if (!assembled.ok) {
      console.error(`[cbe:catalog] upload refused: ${assembled.msg}`);
      return errorResult(400, 'catalog.invalid_upload', assembled.msg);
    }
    if (assembled.bytes.length > CBE_CATALOG_PACKAGE_MAX_BYTES) {
      console.error('[cbe:catalog] package exceeds 10 MB');
      return errorResult(413, 'catalog.package_too_large', 'The package exceeds 10 MB');
    }
    if (!projectOrgId) {
      console.error('[cbe:catalog] project organization is missing');
      return errorResult(503, 'catalog.not_configured', 'The catalog is not configured');
    }
    const config = loadCatalog(options.projectId, env);
    if (!config.ok) return config.result;
    const email = (options.caller.email ?? '').trim();
    const request: Record<string, unknown> = {
      userEmail: email,
      userName: displayName(email, options.caller.name),
      exportedAt: spec.exportedAt,
      source: { orgId: projectOrgId, projectId: String(options.projectId), module: spec.moduleName },
      proposed: spec.proposed,
    };
    if (spec.itemId) request.itemId = spec.itemId;
    const form = new FormData();
    // fetch sets the multipart boundary. The request Authorization is not copied.
    form.append('request', JSON.stringify(request));
    form.append('file', new Blob([new Uint8Array(assembled.bytes)], { type: 'application/zip' }), 'package.zip');
    const sites = await requestSites('catalogExport', config.url, config.token, {
      method: 'POST',
      path: '/catalog/requests',
      body: form,
      json: false,
    }, fetchImpl, timeoutOf(env));
    if (!sites.ok) return sites.result;
    return forwardSites(sites.status, sites.parsed, config.token);
  } finally {
    removeUploads(where.base, options.projectId, where.scope, [spec.uploadId]);
  }
}

async function runCatalogCopy(
  spec: CatalogCopyPlan,
  options: CatalogCallOptions,
  fetchImpl: typeof fetch,
): Promise<CatalogResult> {
  const env = options.env ?? process.env;
  const config = loadCatalog(options.projectId, env);
  if (!config.ok) return config.result;
  const email = (options.caller.email ?? '').trim();
  const payload: Record<string, unknown> = {
    userEmail: email,
    userName: displayName(email, options.caller.name),
  };
  if (spec.version !== undefined) payload.version = spec.version;
  const sites = await requestSites('catalogCopy', config.url, config.token, {
    method: 'POST',
    path: `/catalog/items/${encodeURIComponent(spec.itemId)}/download`,
    body: JSON.stringify(payload),
    json: true,
  }, fetchImpl, timeoutOf(env));
  if (!sites.ok) return sites.result;
  // The signed url is read from the raw body. scrubValue would drop it, and it never reaches the browser or a log.
  const described = readPackageDownload(sites.parsed);
  if (!described.ok) {
    console.error(`[cbe:catalog] package unavailable: ${described.msg}`);
    return errorResult(502, 'catalog.package_unavailable', described.msg);
  }
  const downloaded = await downloadPackage(described.url, config.token, fetchImpl, downloadTimeoutOf(env));
  if (!downloaded.ok) return downloaded.result;
  const actual = createHash('sha256').update(downloaded.bytes).digest('hex');
  if (actual !== described.sha256) {
    console.error('[cbe:catalog] package hash does not match');
    return errorResult(502, 'catalog.package_unavailable', 'The package hash does not match');
  }
  return {
    statusCode: sites.status,
    body: {
      statusCode: sites.status,
      version: described.version,
      sha256: described.sha256,
      sizeBytes: downloaded.bytes.length,
      firstCopyOfProject: described.firstCopyOfProject,
      encoding: 'base64',
      data: downloaded.bytes.toString('base64'),
    },
  };
}

async function runCatalogJson(
  action: string,
  call: CatalogHttpCall,
  options: CatalogCallOptions,
  fetchImpl: typeof fetch,
): Promise<CatalogResult> {
  const env = options.env ?? process.env;
  const config = loadCatalog(options.projectId, env);
  if (!config.ok) return config.result;
  const sites = await requestSites(action, config.url, config.token, {
    method: call.method,
    path: call.path,
    body: call.body ? JSON.stringify(call.body) : undefined,
    json: Boolean(call.body),
  }, fetchImpl, timeoutOf(env));
  if (!sites.ok) return sites.result;
  return forwardSites(sites.status, sites.parsed, config.token);
}

function planExport(record: Record<string, unknown>, moduleName: string): CatalogPlan {
  const uploadId = record.uploadId;
  if (typeof uploadId !== 'string' || !UPLOAD_ID.test(uploadId)) {
    return fail(400, 'catalog.invalid_upload', 'uploadId is invalid');
  }
  const exportedAt = record.exportedAt;
  if (typeof exportedAt !== 'string' || !ISO_WITH_ZONE.test(exportedAt) || Number.isNaN(Date.parse(exportedAt))) {
    return fail(400, 'catalog.invalid_body', 'exportedAt must be an ISO date with a timezone');
  }
  const proposed = record.proposed;
  if (!proposed || typeof proposed !== 'object' || Array.isArray(proposed)) {
    return fail(400, 'catalog.invalid_body', 'proposed is invalid');
  }
  let itemId: string | undefined;
  if (record.itemId !== undefined && record.itemId !== null && record.itemId !== '') {
    const parsed = itemIdOf(record.itemId);
    if (!parsed) return fail(400, 'catalog.invalid_body', 'itemId is invalid');
    itemId = parsed;
  }
  return {
    ok: true,
    kind: 'export',
    exportPlan: {
      uploadId,
      proposed: proposed as Record<string, unknown>,
      exportedAt,
      moduleName,
      ...(itemId ? { itemId } : {}),
    },
  };
}

function planCopy(record: Record<string, unknown>, moduleName: string): CatalogPlan {
  const itemId = itemIdOf(record.itemId);
  if (!itemId) return fail(400, 'catalog.invalid_body', 'itemId is invalid');
  let version: number | undefined;
  if (record.version !== undefined && record.version !== null) {
    const given = record.version;
    if (typeof given !== 'number' || !Number.isInteger(given) || given < 1) {
      return fail(400, 'catalog.invalid_body', 'version must be a positive integer');
    }
    version = given;
  }
  return {
    ok: true,
    kind: 'copy',
    copyPlan: { itemId, moduleName, ...(version !== undefined ? { version } : {}) },
  };
}

function planAction(
  action: CatalogAction,
  record: Record<string, unknown>,
  email: string,
  userName: string,
  moduleName: string | undefined,
): CatalogPlan {
  if (action === 'catalogFacets') return callOf({ method: 'GET', path: '/catalog/facets' });
  if (action === 'catalogExported') {
    return callOf({ method: 'GET', path: `/catalog/mine?${new URLSearchParams({ module: moduleName ?? '' })}` });
  }
  if (action === 'catalogSearch') return planSearch(record);
  if (action === 'catalogItem') return planItem(record);
  if (action === 'catalogStar') return planStar(record, email);
  if (action === 'catalogComment') return planComment(record, email, userName);
  if (action === 'catalogReport') return planReport(record, email);
  return fail(400, 'catalog.invalid_action', 'Unknown catalog action');
}

function planSearch(record: Record<string, unknown>): CatalogPlan {
  const q = takeString(record, 'q', 200);
  const country = takeString(record, 'country', 40);
  const category = takeString(record, 'category', 80);
  const language = takeLang(record, 'language');
  const sort = takeToken(record, 'sort');
  const cursor = takeString(record, 'cursor', 400);
  const lang = takeLang(record, 'lang');
  const limit = takeLimit(record);
  const include = takeFlag(record, 'includeOtherCountries');
  const fields = [q, country, category, language, sort, cursor, lang, limit, include];
  const bad = fields.find((field) => field.ok === false);
  if (bad && bad.ok === false) return fail(400, 'catalog.invalid_body', bad.msg);
  const params = new URLSearchParams();
  setParam(params, 'q', q);
  setParam(params, 'country', country);
  if (include.ok && include.value !== undefined) params.set('includeOtherCountries', include.value ? 'true' : 'false');
  setParam(params, 'category', category);
  setParam(params, 'language', language);
  setParam(params, 'sort', sort);
  if (limit.ok && limit.value !== undefined) params.set('limit', String(limit.value));
  setParam(params, 'cursor', cursor);
  setParam(params, 'lang', lang);
  const query = params.toString();
  return callOf({ method: 'GET', path: query === '' ? '/catalog/items' : `/catalog/items?${query}` });
}

function planItem(record: Record<string, unknown>): CatalogPlan {
  const itemId = itemIdOf(record.itemId);
  if (!itemId) return fail(400, 'catalog.invalid_body', 'itemId is invalid');
  const lang = takeLang(record, 'lang');
  if (!lang.ok) return fail(400, 'catalog.invalid_body', lang.msg);
  const params = new URLSearchParams();
  if (lang.value) params.set('lang', lang.value);
  const query = params.toString();
  const path = `/catalog/items/${encodeURIComponent(itemId)}${query === '' ? '' : `?${query}`}`;
  return callOf({ method: 'GET', path });
}

function planStar(record: Record<string, unknown>, email: string): CatalogPlan {
  const itemId = itemIdOf(record.itemId);
  if (!itemId) return fail(400, 'catalog.invalid_body', 'itemId is invalid');
  const stars = record.stars;
  if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return fail(400, 'catalog.invalid_body', 'stars must be an integer from 1 to 5');
  }
  return callOf({
    method: 'PUT',
    path: `/catalog/items/${encodeURIComponent(itemId)}/stars`,
    body: { userEmail: email, stars },
  });
}

function planComment(record: Record<string, unknown>, email: string, userName: string): CatalogPlan {
  const itemId = itemIdOf(record.itemId);
  if (!itemId) return fail(400, 'catalog.invalid_body', 'itemId is invalid');
  const text = takeString(record, 'text', 2_000);
  if (!text.ok) return fail(400, 'catalog.invalid_body', text.msg);
  if (!text.value) return fail(400, 'catalog.invalid_body', 'text is required');
  const language = takeLang(record, 'language');
  if (!language.ok) return fail(400, 'catalog.invalid_body', language.msg);
  const payload: Record<string, unknown> = { userEmail: email, userName, text: text.value };
  if (language.value) payload.language = language.value;
  return callOf({
    method: 'POST',
    path: `/catalog/items/${encodeURIComponent(itemId)}/comments`,
    body: payload,
  });
}

function planReport(record: Record<string, unknown>, email: string): CatalogPlan {
  const targetType = record.targetType;
  if (targetType !== 'item' && targetType !== 'comment') {
    return fail(400, 'catalog.invalid_body', 'targetType must be item or comment');
  }
  const targetId = itemIdOf(record.targetId);
  if (!targetId) return fail(400, 'catalog.invalid_body', 'targetId is invalid');
  const reason = takeString(record, 'reason', 200);
  if (!reason.ok) return fail(400, 'catalog.invalid_body', reason.msg);
  if (!reason.value) return fail(400, 'catalog.invalid_body', 'reason is required');
  const text = takeString(record, 'text', 8_000);
  if (!text.ok) return fail(400, 'catalog.invalid_body', text.msg);
  const payload: Record<string, unknown> = {
    userEmail: email,
    targetType,
    targetId,
    reason: reason.value,
  };
  if (text.value) payload.text = text.value;
  return callOf({ method: 'POST', path: '/catalog/reports', body: payload });
}

function callOf(call: CatalogHttpCall): CatalogPlan {
  return { ok: true, kind: 'call', call };
}

function moduleOf(
  record: Record<string, unknown> | null,
  moduleExists: (moduleName: string) => boolean,
): { ok: true; moduleName: string } | CatalogPlan & { ok: false } {
  const moduleName = record?.module;
  if (typeof moduleName !== 'string' || !MODULE_NAME.test(moduleName) || !moduleExists(moduleName)) {
    return fail(400, 'catalog.invalid_module', 'The module is not part of this project');
  }
  return { ok: true, moduleName };
}

/** Copy creates a new module. Syntax only; an existing `l4/<module>` is 409. */
function copyModuleOf(
  record: Record<string, unknown> | null,
  moduleExists: (moduleName: string) => boolean,
): { ok: true; moduleName: string } | CatalogPlan & { ok: false } {
  const moduleName = record?.module;
  if (typeof moduleName !== 'string' || !MODULE_NAME.test(moduleName)) {
    return fail(400, 'catalog.invalid_module', 'The module name is invalid');
  }
  if (moduleExists(moduleName)) {
    console.info('[cbe:catalog] copy refused: module already exists');
    return fail(409, 'catalog.module_exists', 'The module already exists in this project');
  }
  return { ok: true, moduleName };
}

type Taken<T> = { ok: true; value: T | undefined } | { ok: false; msg: string };

function takeString(record: Record<string, unknown>, key: string, max: number): Taken<string> {
  if (!Object.prototype.hasOwnProperty.call(record, key) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (typeof value !== 'string') return { ok: false, msg: `${key} must be a string` };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: undefined };
  if (trimmed.length > max || /[\u0000-\u001F\u007F]/u.test(trimmed)) return { ok: false, msg: `${key} is invalid` };
  return { ok: true, value: trimmed };
}

function takeToken(record: Record<string, unknown>, key: string): Taken<string> {
  const taken = takeString(record, key, 40);
  if (!taken.ok || taken.value === undefined) return taken;
  if (!SHORT_TOKEN.test(taken.value)) return { ok: false, msg: `${key} is invalid` };
  return taken;
}

function takeLang(record: Record<string, unknown>, key: string): Taken<string> {
  const taken = takeString(record, key, 21);
  if (!taken.ok || taken.value === undefined) return taken;
  if (!LANG.test(taken.value)) return { ok: false, msg: `${key} is invalid` };
  return taken;
}

function takeLimit(record: Record<string, unknown>): Taken<number> {
  if (!Object.prototype.hasOwnProperty.call(record, 'limit') || record.limit === undefined) return { ok: true, value: undefined };
  const limit = record.limit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return { ok: false, msg: 'limit must be an integer from 1 to 100' };
  }
  return { ok: true, value: limit };
}

function takeFlag(record: Record<string, unknown>, key: string): Taken<boolean> {
  if (!Object.prototype.hasOwnProperty.call(record, key) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (typeof value !== 'boolean') return { ok: false, msg: `${key} must be a boolean` };
  return { ok: true, value };
}

function setParam(params: URLSearchParams, key: string, taken: Taken<string>): void {
  if (taken.ok && taken.value !== undefined) params.set(key, taken.value);
}

function itemIdOf(value: unknown): string | null {
  return typeof value === 'string' && ITEM_ID.test(value) ? value : null;
}

function displayName(email: string, name: string | undefined): string {
  const trimmed = (name ?? '').trim();
  if (trimmed !== '') return trimmed;
  const local = email.split('@')[0]?.trim() ?? '';
  return local === '' ? email : local;
}

function asRecord(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

function fail(statusCode: number, code: string, msg: string): CatalogPlan & { ok: false } {
  return { ok: false, statusCode, code, msg };
}

function errorResult(statusCode: number, code: string, msg: string): CatalogResult {
  return { statusCode, body: { statusCode, code, msg } };
}

function timeoutOf(env: Record<string, string | undefined>): number {
  const raw = Number(env.CBE_CATALOG_TIMEOUT_MS ?? CBE_CATALOG_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : CBE_CATALOG_TIMEOUT_MS;
}

function downloadTimeoutOf(env: Record<string, string | undefined>): number {
  const raw = Number(env.CBE_CATALOG_DOWNLOAD_TIMEOUT_MS ?? CBE_CATALOG_DOWNLOAD_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : CBE_CATALOG_DOWNLOAD_TIMEOUT_MS;
}

function loadCatalog(
  projectId: number,
  env: Record<string, string | undefined>,
): { ok: true; url: string; token: string } | { ok: false; result: CatalogResult } {
  const config = readCatalogConfig(projectId, env);
  if (!config.token) return { ok: false, result: errorResult(503, 'catalog.not_configured', 'The catalog is not configured') };
  return { ok: true, url: config.url, token: config.token };
}

function forwardSites(status: number, parsed: unknown, token: string): CatalogResult {
  const forwarded = scrubValue(parsed, token);
  const payload = forwarded && typeof forwarded === 'object' && !Array.isArray(forwarded)
    ? { ...(forwarded as Record<string, unknown>) }
    : {};
  payload.statusCode = status;
  return { statusCode: status, body: payload };
}

async function requestSites(
  action: string,
  baseUrl: string,
  token: string,
  call: { method: string; path: string; body?: RequestInit['body']; json: boolean },
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; status: number; parsed: unknown } | { ok: false; result: CatalogResult }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    const init: RequestInit = {
      method: call.method,
      redirect: 'manual',
      signal: controller.signal,
      headers,
    };
    if (call.body !== undefined) {
      if (call.json) headers['Content-Type'] = 'application/json';
      init.body = call.body;
    }
    const response = await fetchImpl(`${baseUrl}${call.path}`, init);
    if (response.status >= 300 && response.status < 400) {
      console.error('[cbe:catalog] transport unavailable: catalog redirect denied');
      return { ok: false, result: errorResult(503, 'catalog.transport_unavailable', 'The catalog is unavailable') };
    }
    const text = await response.text();
    if (response.status >= 500) {
      console.error(`[cbe:catalog] transport unavailable: sites status ${response.status}`);
      return { ok: false, result: errorResult(503, 'catalog.transport_unavailable', 'The catalog is unavailable') };
    }
    let parsed: unknown;
    if (text === '') parsed = {};
    else {
      try {
        parsed = JSON.parse(text);
      } catch {
        console.error('[cbe:catalog] transport unavailable: sites returned non-JSON');
        return { ok: false, result: errorResult(503, 'catalog.transport_unavailable', 'The catalog is unavailable') };
      }
    }
    if (response.status === 401) {
      // The project credential was refused: not the person's session, so it must not read as a login problem.
      console.error('[cbe:catalog] the sites refused the project credential (401)');
      return { ok: false, result: errorResult(503, 'catalog.credential_rejected', 'The catalog refused the project credential') };
    }
    if (response.status >= 400) {
      const refused = upstreamError(response.status, parsed, token);
      console.info(`[cbe:catalog] sites refused ${action} status=${response.status} code=${String(refused.code)}`);
      return { ok: false, result: { statusCode: response.status, body: refused } };
    }
    if (response.status !== 200 && response.status !== 201) {
      console.error(`[cbe:catalog] transport unavailable: sites status ${response.status}`);
      return { ok: false, result: errorResult(503, 'catalog.transport_unavailable', 'The catalog is unavailable') };
    }
    return { ok: true, status: response.status, parsed };
  } catch (err) {
    const reason = controller.signal.aborted ? 'catalog timed out' : safeReason(err, token);
    console.error(`[cbe:catalog] transport unavailable: ${reason}`);
    return { ok: false, result: errorResult(503, 'catalog.transport_unavailable', 'The catalog is unavailable') };
  } finally {
    clearTimeout(timer);
  }
}

/** Fields of the sites download, including the bucket address that must stay inside this process. */
function readPackageDownload(parsed: unknown):
  | { ok: true; url: string; version: number; sha256: string; firstCopyOfProject: boolean }
  | { ok: false; msg: string } {
  const record = asRecord(parsed);
  if (!record) return { ok: false, msg: 'The catalog download is incomplete' };
  const url = record.url;
  if (typeof url !== 'string' || !/^https?:\/\//iu.test(url)) {
    return { ok: false, msg: 'The catalog did not return a download address' };
  }
  const version = record.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, msg: 'The catalog download is incomplete' };
  }
  const sha = record.sha256;
  if (typeof sha !== 'string' || !SHA256_HEX.test(sha)) {
    return { ok: false, msg: 'The catalog download is incomplete' };
  }
  if (typeof record.firstCopyOfProject !== 'boolean') {
    return { ok: false, msg: 'The catalog download is incomplete' };
  }
  return {
    ok: true,
    url,
    version,
    sha256: sha.toLowerCase(),
    firstCopyOfProject: record.firstCopyOfProject,
  };
}

async function downloadPackage(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; result: CatalogResult }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'application/octet-stream' },
    });
    if (response.status >= 300 && response.status < 400) {
      console.error('[cbe:catalog] package unavailable: download redirect denied');
      return { ok: false, result: errorResult(502, 'catalog.package_unavailable', 'The package download was redirected') };
    }
    if (response.status !== 200 && response.status !== 201) {
      const limited = await readCapped(response, 4_096);
      const raw = limited.ok ? limited.bytes.toString('utf8') : '';
      const reason = publicReason(raw || `download status ${response.status}`, token);
      console.error(`[cbe:catalog] package unavailable: download status ${response.status}: ${reason}`);
      return { ok: false, result: errorResult(502, 'catalog.package_unavailable', reason) };
    }
    const limited = await readCapped(response, CBE_CATALOG_PACKAGE_MAX_BYTES);
    if (!limited.ok && limited.tooLarge) {
      console.error('[cbe:catalog] package exceeds 10 MB');
      return { ok: false, result: errorResult(413, 'catalog.package_too_large', 'The package exceeds 10 MB') };
    }
    if (!limited.ok) {
      const reason = publicReason(limited.msg, token);
      console.error(`[cbe:catalog] package unavailable: ${reason}`);
      return { ok: false, result: errorResult(502, 'catalog.package_unavailable', reason) };
    }
    return { ok: true, bytes: limited.bytes };
  } catch (err) {
    const timedOut = controller.signal.aborted;
    const reason = timedOut ? 'The package download timed out' : publicReason(safeReason(err, token), token);
    console.error(`[cbe:catalog] package unavailable: ${timedOut ? 'download timed out' : reason}`);
    return { ok: false, result: errorResult(502, 'catalog.package_unavailable', reason) };
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(
  response: Response,
  max: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; tooLarge: boolean; msg: string }> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    return { ok: false, tooLarge: true, msg: 'The package exceeds 10 MB' };
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > max) return { ok: false, tooLarge: true, msg: 'The package exceeds 10 MB' };
    return { ok: true, bytes };
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      if (!step.value) continue;
      if (total + step.value.byteLength > max) {
        await reader.cancel();
        return { ok: false, tooLarge: true, msg: 'The package exceeds 10 MB' };
      }
      chunks.push(Buffer.from(step.value));
      total += step.value.byteLength;
    }
  } catch (err) {
    return { ok: false, tooLarge: false, msg: err instanceof Error ? err.message : 'The package download failed' };
  }
  return { ok: true, bytes: Buffer.concat(chunks, total) };
}

function publicReason(text: string, token: string): string {
  const clean = redactUrls(scrubString(text, token)).replace(/\s+/gu, ' ').trim().slice(0, 200);
  return clean === '' ? 'The package download failed' : clean;
}

function safeReason(err: unknown, token: string): string {
  const raw = err instanceof Error ? err.message : 'catalog transport failed';
  const scrubbed = redactUrls(scrubString(raw, token)).replace(/bearer\s+\S+/giu, '').trim();
  return scrubbed === '' ? 'catalog transport failed' : scrubbed;
}

function upstreamError(statusCode: number, parsed: unknown, token: string): Record<string, unknown> {
  const record = asRecord(parsed);
  const code = typeof record?.code === 'string' && record.code.trim() !== ''
    ? scrubString(record.code, token)
    : 'catalog.upstream_error';
  const errorText = typeof record?.error === 'string'
    ? redactUrls(scrubString(record.error, token))
    : typeof record?.msg === 'string'
      ? redactUrls(scrubString(record.msg, token))
      : '';
  const msg = errorText.trim() === '' ? 'The catalog refused the request' : errorText;
  const body: Record<string, unknown> = { statusCode, code, msg };
  if (typeof record?.error === 'string') body.error = msg;
  return body;
}

function scrubValue(value: unknown, token: string): unknown {
  if (typeof value === 'string') return scrubString(value, token);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, token));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key.toLowerCase() === 'token' || key.toLowerCase() === 'authorization') continue;
    if (key === 'url' && typeof child === 'string' && /^https?:\/\//iu.test(child)) continue;
    out[key] = scrubValue(child, token);
  }
  return out;
}

function scrubString(value: string, token: string): string {
  return value.includes(token) ? value.split(token).join('') : value;
}

function redactUrls(value: string): string {
  return value.replace(/https?:\/\/\S+/giu, '[redacted]');
}
