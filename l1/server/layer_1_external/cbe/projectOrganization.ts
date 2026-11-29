/// <mls fileReference="_102034_/l1/server/layer_1_external/cbe/projectOrganization.ts" enhancement="_blank" />
import { readProjectFile } from '/_102034_/l1/server/layer_1_external/cbe/cbeLogin.js';

export interface ProjectOrganization {
  id: string;
  name: string;
}

/**
 * The organization this app belongs to: the one in the project file (one organization per VM).
 * Null when the machine has no valid project file (Mac, development): the session organization is then not enforced.
 */
export function projectOrganizationOf(projectId: number): ProjectOrganization | null {
  if (!Number.isInteger(projectId) || projectId <= 0) return null;
  const org = readProjectFile(projectId)?.org;
  const id = typeof org?.orgId === 'string' ? org.orgId.trim() : '';
  return id === '' ? null : { id, name: org?.name ?? '' };
}

export function projectOrganization(): ProjectOrganization | null {
  return projectOrganizationOf(Number(process.env.COLLAB_PROJECT_ID));
}

let warnedNotEnforced = false;

/** Once per process: without a project file the login keeps accepting the organization the token carries. */
export function warnSessionOrganizationNotEnforced(): void {
  if (warnedNotEnforced) return;
  warnedNotEnforced = true;
  console.warn('[cbe:auth] no project file: session organization not enforced');
}

export function resetProjectOrganizationWarningForTest(): void {
  warnedNotEnforced = false;
}

/** The refusal line: no e-mail, only the organizations and the token subject. */
export function logSessionRefused(project: ProjectOrganization, tokenOrg: string | null, sub: string | undefined): void {
  console.info(`[cbe:auth] session refused org=${project.id} token_org=${tokenOrg ?? 'none'} user=${sub ?? 'unknown'}`);
}
