/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeCatalogConfig.ts" enhancement="_blank" />
// Where the app server finds the sites catalog and the project's credential for it.
// Token order: `catalog.token` in the project file the sites writes (read through
// readProjectFile, so the mtime cache is shared), then CATALOG_TOKEN (lima), else none.
// The token is never logged, thrown or returned in an error; the sites validates it.

import { readProjectFile } from '/_102034_/l1/server/layer_1_external/cbe/cbeLogin.js';

const DEFAULT_CATALOG_URL = 'https://sites.collab.codes';

let warnedNotConfigured = false;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function readCatalogConfig(
  projectId: number,
  env: Record<string, string | undefined> = process.env,
): { url: string; token: string | null; reason: 'ok' | 'not_configured' } {
  const url = (nonEmptyString(env.CATALOG_URL) ?? DEFAULT_CATALOG_URL).replace(/\/+$/, '');

  const catalog = readProjectFile(projectId)?.catalog;
  const fileToken = catalog && typeof catalog === 'object' ? nonEmptyString((catalog as { token?: unknown }).token) : null;
  const token = fileToken ?? nonEmptyString(env.CATALOG_TOKEN);

  if (token) return { url, token, reason: 'ok' };

  if (!warnedNotConfigured) {
    warnedNotConfigured = true;
    console.error(`[cbe] project ${projectId}: catalog not configured (no catalog.token in the project file, no CATALOG_TOKEN)`);
  }
  return { url, token: null, reason: 'not_configured' };
}
