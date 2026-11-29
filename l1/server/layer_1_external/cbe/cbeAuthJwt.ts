/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/cbeAuthJwt.ts" enhancement="_blank" />
// collab-auth JWT session for the runtime VM cbe module. Mirrors the proven
// pattern of cbe-collab-back-end/src/helpers/authJwt.ts (jose v6,
// createRemoteJWKSet + jwtVerify + grace_until + refresh), kept minimal.
//
// Everything here is ADDITIVE: it only activates when a `cauth` cookie (or an
// authSession call) reaches the VM. Without it the login stays anonymous,
// exactly as before. AUTH_JWT_ENABLED=false hard-disables the whole path
// (rollback = env change + pm2 restart, no deploy).

import { createRemoteJWKSet, jwtVerify, errors as joseErrors, decodeJwt, type JWTPayload } from 'jose';
import { logSessionRefused, projectOrganization } from '/_102034_/l1/server/layer_1_external/cbe/projectOrganization.js';

export interface CollabAuthClaims extends JWTPayload {
  sub: string;
  email: string;
  name?: string;
  /** Standard OIDC profile claim — avatar URL (tokens issued before the claim existed lack it). */
  picture?: string;
  org_id?: string;
  active_org?: { id?: string };
  orgs?: Array<{ id?: string; name?: string }>;
}

// Read at USE time, never at import: the app's `.env` enters the process after this module is imported.
function authBaseUrl(): string {
  return (process.env.COLLAB_AUTH_BASE_URL ?? 'https://auth.collab.codes').replace(/\/$/u, '');
}
function jwksUrl(): string {
  return process.env.COLLAB_AUTH_JWKS_URL ?? `${authBaseUrl()}/.well-known/jwks.json`;
}
function authIssuer(): string {
  return process.env.COLLAB_AUTH_ISSUER ?? 'https://auth.collab.codes';
}
function jwksTimeoutMs(): number {
  return Number(process.env.COLLAB_AUTH_JWKS_TIMEOUT_MS ?? 5000);
}

export function isJwtAuthEnabled(): boolean {
  return process.env.AUTH_JWT_ENABLED !== 'false';
}

// Lazily built so importing this module never does network / URL work at load.
let _jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
function getJwks(): ReturnType<typeof createRemoteJWKSet> {
  if (!_jwks) {
    _jwks = createRemoteJWKSet(new URL(jwksUrl()), { timeoutDuration: jwksTimeoutMs() });
  }
  return _jwks;
}

/**
 * Verifies a collab-auth access token offline against the cached JWKS.
 * Honors `grace_until`: an expired token is still accepted while within its
 * grace window (same behavior as the central cbe / collab-llm).
 */
export async function verifyAccessToken(token: string): Promise<CollabAuthClaims> {
  try {
    const { payload } = await jwtVerify(token, getJwks(), { issuer: authIssuer() });
    return payload as CollabAuthClaims;
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) {
      const payload = decodeJwt(token);
      const graceUntil = payload['grace_until'] as number | undefined;
      const expiredAt = payload.exp;
      if (typeof graceUntil === 'number' && typeof expiredAt === 'number' && Math.floor(Date.now() / 1000) < graceUntil) {
        // The decoded payload only supplies a tolerance. Never trust its claims
        // without verifying the signature and issuer, even during grace.
        const verified = await jwtVerify(token, getJwks(), {
          issuer: authIssuer(),
          clockTolerance: Math.max(0, graceUntil - expiredAt),
        });
        return verified.payload as CollabAuthClaims;
      }
    }
    throw err;
  }
}

/** An org list is a choice, not an active tenant. Conflicting signed claims are invalid. */
export function activeOrganizationId(claims: CollabAuthClaims): string | null {
  const active = claims.active_org?.id;
  const legacy = claims.org_id;
  if (active && legacy && active !== legacy) throw new Error('conflicting organization claims');
  return active || legacy || null;
}

export function availableOrganizations(claims: CollabAuthClaims): Array<{ id: string; name: string }> {
  if (!Array.isArray(claims.orgs)) return [];
  return claims.orgs.filter((org): org is { id: string; name: string } =>
    typeof org?.id === 'string' && Boolean(org.id) && typeof org.name === 'string');
}

export function sameSelectedSession(previous: CollabAuthClaims, current: CollabAuthClaims, orgId: string | null): boolean {
  return Boolean(previous.sub) && current.sub === previous.sub && activeOrganizationId(current) === orgId;
}

export type SelectOrganizationResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'not-member' | 'invalid-token' | 'unavailable' };

/**
 * The issuer checks membership; the returned JWT is checked again locally.
 * The status decides the reason: 403 = no membership, 401 = the token itself is refused,
 * anything else (network, 5xx, invalid answer) = the issuer could not answer.
 */
export async function selectOrganizationResult(accessToken: string, original: CollabAuthClaims, orgId: string): Promise<SelectOrganizationResult> {
  try {
    const response = await fetch(`${authBaseUrl()}/auth/select-org`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ org_id: orgId }),
    });
    if (response.status === 403) return { ok: false, reason: 'not-member' };
    if (response.status === 401) return { ok: false, reason: 'invalid-token' };
    if (!response.ok) return { ok: false, reason: 'unavailable' };
    const data = await response.json() as { access_token?: unknown };
    if (typeof data.access_token !== 'string') return { ok: false, reason: 'unavailable' };
    const selected = await verifyAccessToken(data.access_token);
    if (!sameSelectedSession(original, selected, orgId)) return { ok: false, reason: 'unavailable' };
    return { ok: true, token: data.access_token };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/** The token of the selected organization, or null on any failure (the reason is `selectOrganizationResult`'s). */
export async function selectOrganization(accessToken: string, original: CollabAuthClaims, orgId: string): Promise<string | null> {
  const result = await selectOrganizationResult(accessToken, original, orgId);
  return result.ok ? result.token : null;
}

/** Exchanges a refresh token for a fresh access token; null on any failure. */
export async function refreshAccessToken(refreshToken: string, orgId?: string): Promise<string | null> {
  try {
    const res = await fetch(`${authBaseUrl()}/auth/token/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken, ...(orgId ? { org_id: orgId } : {}) }),
    });
    if (!res.ok) {
      console.info(`[cbe:auth] refresh failed: ${res.status}`);
      return null;
    }
    const data = (await res.json()) as { access_token?: unknown };
    return typeof data.access_token === 'string' ? data.access_token : null;
  } catch (err) {
    console.error('[cbe:auth] refresh error:', (err as Error).message);
    return null;
  }
}

/** Session fields taken from a verified access token. Null when it has no active org. */
export function jwtSessionFromClaims(
  claims: CollabAuthClaims,
  extra: Pick<JwtSession, 'newAccessToken'> = {},
): JwtSession | null {
  const orgId = activeOrganizationId(claims);
  const project = projectOrganization();
  // A session of another organization is anonymous: the app asks for the login again.
  if (project && orgId !== project.id) {
    logSessionRefused(project, orgId, claims.sub);
    return null;
  }
  if (!orgId) return null;
  return { email: claims.email, picture: claims.picture, orgId, ...extra };
}

export interface JwtSession {
  email?: string;
  /** OIDC picture claim — the login response's avatar_url. */
  picture?: string;
  /** Active organization from the verified access token. */
  orgId?: string;
  /** Set when a refresh produced a new access token that should replace the cauth cookie. */
  newAccessToken?: string;
}

/**
 * Resolves the JWT session from the cauth/crefresh cookie values. Returns an
 * empty session (anonymous) when there is no usable JWT — never throws.
 */
export async function resolveJwtSession(cauth: string, crefresh: string): Promise<JwtSession> {
  if (!isJwtAuthEnabled() || !cauth) return {};
  try {
    const claims = await verifyAccessToken(cauth);
    return jwtSessionFromClaims(claims) ?? {};
  } catch {
    if (!crefresh) return {};
    // A signed, expired JWT may supply the previous selection for the refresh
    // request, but cannot authorize a request until the new JWT is verified.
    let previous: CollabAuthClaims;
    try {
      const decoded = decodeJwt(cauth);
      if (typeof decoded.exp !== 'number') return {};
      const verified = await jwtVerify(cauth, getJwks(), {
        issuer: authIssuer(),
        currentDate: new Date((decoded.exp - 1) * 1000),
      });
      previous = verified.payload as CollabAuthClaims;
    } catch {
      return {};
    }
    let previousOrg: string | null;
    try { previousOrg = activeOrganizationId(previous); } catch { return {}; }
    // The project organization wins over "the previous one": the refresh asks for it.
    const orgId = projectOrganization()?.id ?? previousOrg;
    if (!orgId) return {};
    const newAccessToken = await refreshAccessToken(crefresh, orgId);
    if (!newAccessToken) return {};
    try {
      const claims = await verifyAccessToken(newAccessToken);
      if (!sameSelectedSession(previous, claims, orgId)) return {};
      return jwtSessionFromClaims(claims, { newAccessToken }) ?? {};
    } catch {
      return {};
    }
  }
}

/** Parses a Cookie request header into name -> decoded value (last one wins). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}
