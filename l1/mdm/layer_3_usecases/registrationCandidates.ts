/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/registrationCandidates.ts" enhancement="_blank" />
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import type { RegistrationCandidateRef } from '/_102034_/l1/mdm/layer_3_usecases/registrationContracts.js';

export function normalizeRegistrationEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Every Person whose contact tag matches this email.
 * The contact type is ignored. A legacy ContactChannel is not a candidate.
 * The list is deduped and ordered. Nothing here creates or links a login.
 */
export async function findRegistrationCandidates(
  ctx: RequestContext,
  email: string,
): Promise<RegistrationCandidateRef[]> {
  const normalized = normalizeRegistrationEmail(email);
  if (!normalized) {
    return [];
  }
  const owners = await ctx.mdm.entity.listByContact(normalized);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const owner of owners) {
    if (owner.details.subtype !== 'Person' || seen.has(owner.mdmId)) {
      continue;
    }
    seen.add(owner.mdmId);
    candidates.push(owner.mdmId);
  }
  candidates.sort();
  return candidates.map((mdmId) => ({ mdmId }));
}
