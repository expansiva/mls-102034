/// <mls fileReference="_102034_/l1/server/layer_1_external/auth/bffAuth.ts" enhancement="_blank" />
// Collab-auth JWT verification for the single door of a generated app (`POST /execBff`).
//
// Mirrors the proven verifier of the platform (collab-messages authJwt.ts, itself mirrored from
// collab-billing/cbe): jose v6, `createRemoteJWKSet` + `jwtVerify`, issuer from env, and the same
// `grace_until` tolerance, so a token the cbe accepted inside its grace window is accepted here too.
//
// TOKEN SOURCE — the cookie comes FIRST here, and that is the whole point. The runtime login stores the
// access token in the **httpOnly** `cauth` cookie, which is exactly why the browser cannot send an
// Authorization header: JS never sees the token. Same-origin requests carry the cookie by themselves, so
// the page needs no change at all. The Bearer header stays as the secondary path for callers that do hold
// a token (server-to-server, the test runner). Never a query parameter.

import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, errors as joseErrors, decodeJwt, type JWTPayload } from 'jose';
import { logSessionRefused, projectOrganization } from '/_102034_/l1/server/layer_1_external/cbe/projectOrganization.js';
import { activeOrganizationId, parseCookies, resolveJwtSession } from '/_102034_/l1/server/layer_1_external/cbe/cbeAuthJwt.js';
import { localTestSessionFromHeaders } from '/_102034_/l1/server/layer_1_external/auth/localTestSession.js';
import { isLocalTestNoAlpha } from '/_102034_/l1/server/layer_1_external/config/localTestConfig.js';

export interface CollabAuthClaims extends JWTPayload {
  sub: string;
  email: string;
  name?: string;
  /**
   * Module authorities of the user, as `<moduleId>:<actorId>` (`petShop:admin`) — the platform's own role
   * shape (`collab-sites:admin`, `collab-llm:operator`) and exactly what the generated controllers already gate
   * on. The issuer writes them on `active_org.teams[].roles`; these top-level fields are read if present.
   */
  authorities?: string[];
  /** Same list under the name the platform uses elsewhere; whichever arrives is read. */
  roles?: string[];
  /** Org selected at login. `teams[].roles` is `<module>:<permission>` — the platform convention. */
  active_org?: { id?: string; teams?: Array<{ id?: string; name?: string; roles?: string[] }> };
}

/**
 * Every authority in the verified claims: top-level `authorities` ∪ `roles` ∪ `active_org.teams[].roles`.
 * Non-empty strings, deduplicated, no module filter. `/session/info` returns this set to the shell menu
 * and the monitor card; `moduleAuthorities` is the same list kept when it starts with `<moduleId>:`.
 */
export function claimAuthorities(claims: CollabAuthClaims | undefined): string[] {
  if (!claims) return [];
  const teamRoles = (claims.active_org?.teams ?? []).flatMap(team =>
    Array.isArray(team.roles) ? team.roles : [],
  );
  const declared = [
    ...(Array.isArray(claims.authorities) ? claims.authorities : []),
    ...(Array.isArray(claims.roles) ? claims.roles : []),
    ...teamRoles,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
  return [...new Set(declared)];
}

/**
 * The authorities of a module, from verified claims — `<moduleId>:<actorId>` filtered by this module.
 *
 * The prefix is the filter, not a convention to re-derive: an authority of another module says nothing
 * about this one. The list is what `sessionContext.actorScope` becomes, which is what `enforceActors` in
 * every generated controller reads.
 */
export function moduleAuthorities(claims: CollabAuthClaims | undefined, moduleId: string): string[] {
  if (!claims || !moduleId) return [];
  const prefix = `${moduleId}:`;
  return claimAuthorities(claims).filter(value => value.startsWith(prefix));
}

/**
 * The routines of the monitor that a MODULE admin may reach for its own module (the external-systems screen).
 * `PERSON_MENU_ROUTINE` is the other exception. For every remaining routine, `monitor.*` keeps only `monitor:`
 * authorities, as before. The routine itself decides what the extra authorities allow: it must still check that
 * the module asked for is the one the authority names.
 */
export const MODULE_ADMIN_ROUTINES: ReadonlySet<string> = new Set([
  'monitor.externalSystems.list',
  'monitor.externalSettings.set',
]);

/**
 * The apps menu belongs to the person, not to the monitor. This routine receives every role she holds, so the
 * gate can admit her and the handler can keep only what she may open. Every other monitor routine, including
 * `monitor.config.load`, still receives only `monitor:` authorities.
 */
export const PERSON_MENU_ROUTINE = 'monitor.appsMenu.load';

/**
 * The platform admin role as the issuer writes it on the token (`active_org.teams[].roles`): `collab-sites:admin`, the role
 * collab-sites requires to publish (`collab-workspace/collab-sites/src/layer_1_external/middleware/auth.ts:20`). One place:
 * a name no issuer emits (`sites:admin`) was checked here until 20/11 and denied the real admin (rt278).
 */
export const PLATFORM_ADMIN_AUTHORITY = 'collab-sites:admin';

/** alpha; o papel do beta volta com a segurança, decisão do gerente de 19/11 */
export const PROJECT_ADMIN_SOURCE = PLATFORM_ADMIN_AUTHORITY;

/**
 * Token authorities plus `<module>:admin` for every project module, when the list holds `PROJECT_ADMIN_SOURCE`.
 * Without that source the copy is unchanged. Existing entries are not repeated.
 */
export function derivedModuleAdmins(authorities: readonly string[], projectModules: readonly string[]): string[] {
  const copy = [...authorities];
  if (!copy.includes(PROJECT_ADMIN_SOURCE)) return copy;
  for (const moduleId of projectModules) {
    const admin = `${moduleId}:admin`;
    if (!copy.includes(admin)) copy.push(admin);
  }
  return copy;
}

/** `moduleAuthorities`, plus every `<module>:admin` for `MODULE_ADMIN_ROUTINES`. `PERSON_MENU_ROUTINE` receives every role. */
export function routineAuthorities(
  claims: CollabAuthClaims | undefined,
  moduleId: string,
  routine: string,
  projectModules: readonly string[] = [],
): string[] {
  if (routine === PERSON_MENU_ROUTINE) return derivedModuleAdmins(claimAuthorities(claims), projectModules);
  const own = moduleAuthorities(claims, moduleId);
  if (!MODULE_ADMIN_ROUTINES.has(routine)) return own;
  const admins = derivedModuleAdmins(claimAuthorities(claims), projectModules)
    .filter(value => value.endsWith(':admin') && !own.includes(value));
  return [...own, ...admins];
}

/** A bench session that entered as one role: `local_test_role` is a non-empty string. Alpha must not add authorities. */
export function holdsOnlyItsRole(claims: CollabAuthClaims | undefined): boolean {
  const mark = claims?.local_test_role;
  return typeof mark === 'string' && mark.length > 0;
}

/**
 * Is an EMPTY authority list a refusal?
 *
 * Today it is not: `enforceActors` treats an empty scope as permissive, which is why the actor gate is
 * inert for real HTTP traffic. Flipping that before the issuer emits authorities would lock every user out
 * of every module, so it waits behind its own flag (`BFF_ACTORS_ENFORCED`, default false) — the same staged
 * shape as the authentication itself.
 */
export function isActorEnforcementOn(benchNoAlpha: () => boolean = () => isLocalTestNoAlpha()): boolean {
  // A lima bench in the mode without the alpha turns the refusal on too (its manifest, read only where the bench is on).
  return process.env.BFF_ACTORS_ENFORCED === 'true' || benchNoAlpha();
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

/**
 * Is the 401 ENFORCED?
 *
 * Default **false** on purpose (stage 1 of the rollout): the verifier runs and the server reports who
 * WOULD have been rejected, without locking anyone out of an app that is already published. Flipping
 * `BFF_JWT_ENABLED=true` is a later act — env + restart, no deploy — and the same env back to `false` is
 * the emergency rollback afterwards.
 */
export function isBffAuthEnforced(): boolean {
  return process.env.BFF_JWT_ENABLED === 'true';
}

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
function getJwks(): ReturnType<typeof createRemoteJWKSet> {
  if (!jwks) jwks = createRemoteJWKSet(new URL(jwksUrl()), { timeoutDuration: jwksTimeoutMs() });
  return jwks;
}

/** A bearer token from an Authorization header value, or '' when absent/malformed. */
export function bearerFromHeader(authorization: string | undefined): string {
  if (!authorization) return '';
  const match = /^Bearer\s+(.+)$/iu.exec(authorization.trim());
  return match ? match[1].trim() : '';
}

/** The value of one cookie from a raw Cookie header, or '' when absent. */
export function cookieFromHeader(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`, 'u').exec(cookieHeader);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Cookie `cauth` first (the browser path), Authorization header second. */
export function tokenFromRequest(headers: Record<string, string | string[] | undefined> | undefined): string {
  const read = (name: string): string | undefined => {
    const value = headers?.[name];
    return Array.isArray(value) ? value[0] : value;
  };
  return cookieFromHeader(read('cookie'), 'cauth') || bearerFromHeader(read('authorization'));
}

/** Verified claims, honouring `grace_until` exactly like the rest of the platform. */
export async function verifyAccessToken(token: string): Promise<CollabAuthClaims> {
  try {
    const { payload } = await jwtVerify(token, getJwks(), { issuer: authIssuer() });
    return payload as CollabAuthClaims;
  } catch (error) {
    if (error instanceof joseErrors.JWTExpired) {
      const payload = decodeJwt(token);
      const graceUntil = payload.grace_until as number | undefined;
      if (typeof graceUntil === 'number' && typeof payload.exp === 'number' && Math.floor(Date.now() / 1000) < graceUntil) {
        const verified = await jwtVerify(token, getJwks(), {
          issuer: authIssuer(),
          clockTolerance: Math.max(0, graceUntil - payload.exp),
        });
        return verified.payload as CollabAuthClaims;
      }
    }
    throw error;
  }
}

export interface BffAuthOutcome {
  /** Verified identity, when a valid token was presented. */
  claims?: CollabAuthClaims;
  /** True when the request must be refused (no/invalid token AND enforcement is on). */
  reject: boolean;
  reason: 'ok' | 'missing-token' | 'invalid-token';
  newAccessToken?: string;
  /** Set only when the identity came from the lima bench cookie, not from collab-auth. */
  source?: 'local-test';
}

const DRAFT_IDENTITY_SECRET_HEADER = 'x-collab-draft-identity-secret';
const DRAFT_IDENTITY_HEADER = 'x-collab-draft-identity';

function oneHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  const value = headers?.[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : '';
}

function draftSecretsMatch(presented: string, expected: string): boolean {
  const presentedBytes = Buffer.from(presented);
  const expectedBytes = Buffer.from(expected);
  return presentedBytes.length === expectedBytes.length && timingSafeEqual(presentedBytes, expectedBytes);
}

function draftClaimsFromHeader(encoded: string): CollabAuthClaims | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return parsed as CollabAuthClaims;
  } catch {
    return undefined;
  }
}

/** Draft child: the parent already verified the session. This env is the only door. */
function resolveDraftIdentity(
  headers: Record<string, string | string[] | undefined> | undefined,
  expectedSecret: string,
): BffAuthOutcome {
  const presentedSecret = oneHeader(headers, DRAFT_IDENTITY_SECRET_HEADER);
  const encodedClaims = oneHeader(headers, DRAFT_IDENTITY_HEADER);
  if (!presentedSecret && !encodedClaims) return { reject: false, reason: 'missing-token' };
  const claims = encodedClaims ? draftClaimsFromHeader(encodedClaims) : undefined;
  // Say WHICH condition failed (rt197), never a value: one message for three causes hid that the caller was another app's.
  const condition = !presentedSecret
    ? 'missing-secret'
    : !draftSecretsMatch(presentedSecret, expectedSecret)
      ? 'secret-mismatch'
      : !claims
        ? 'bad-claims'
        : undefined;
  if (condition) {
    // `secret-mismatch` usually means the call was meant for ANOTHER child (a port shared by two apps, or a child replaced
    // meanwhile): who answered is the evidence. Draft, project, pid and age; never the secret.
    const who = `draft=${process.env.COLLAB_DRAFT ?? '?'} project=${process.env.COLLAB_PROJECT_ID ?? '?'} pid=${process.pid} up=${Math.round(process.uptime())}s`;
    console.error(`[resolveBffSession] draft identity rejected (${condition}) ${who}`);
    return { reject: true, reason: 'invalid-token' };
  }
  return { claims: claims as CollabAuthClaims, reject: false, reason: 'ok' };
}

/**
 * Resolve the session of one `/execBff` call. Never throws: an unverifiable token is an OUTCOME, not an
 * exception, because stage 1 has to keep serving while reporting who would have been rejected.
 */
export async function resolveBffSession(
  headers: Record<string, string | string[] | undefined> | undefined,
): Promise<BffAuthOutcome> {
  const draftSecret = process.env.COLLAB_DRAFT_IDENTITY_SECRET;
  if (draftSecret) return resolveDraftIdentity(headers, draftSecret);
  const token = tokenFromRequest(headers);
  if (!token) {
    const local = localTestSessionFromHeaders(headers);
    if (local.kind === 'reject') return { reject: true, reason: 'invalid-token' };
    if (local.kind === 'ok') return { claims: local.claims, reject: false, reason: 'ok', source: local.source };
    return { reject: isBffAuthEnforced(), reason: 'missing-token' };
  }
  try {
    const claims = await verifyAccessToken(token);
    const tokenOrg = activeOrganizationId(claims);
    if (!tokenOrg) throw new Error('organization selection required');
    const project = projectOrganization();
    if (project && tokenOrg !== project.id) {
      logSessionRefused(project, tokenOrg, claims.sub);
      throw new Error('organization is not the project one');
    }
    return { claims, reject: false, reason: 'ok' };
  } catch {
    const cookies = parseCookies(Array.isArray(headers?.cookie) ? headers.cookie[0] : headers?.cookie);
    if (cookies.cauth && cookies.crefresh) {
      const renewed = await resolveJwtSession(cookies.cauth, cookies.crefresh);
      if (renewed.newAccessToken) {
        try {
          return {
            claims: await verifyAccessToken(renewed.newAccessToken),
            newAccessToken: renewed.newAccessToken,
            reject: false,
            reason: 'ok',
          };
        } catch { /* refuse below */ }
      }
    }
    return { reject: isBffAuthEnforced(), reason: 'invalid-token' };
  }
}
