/// <mls fileReference="_102034_/l1/mdm/layer_3_usecases/contactTags.ts" enhancement="_blank" />
import type { RequestContext } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import type { MdmActorType, MdmDetailRecord, MdmTagRecord } from '/_102034_/l1/mdm/module.js';
import { requestActorType } from '/_102034_/l1/mdm/layer_3_usecases/core/requestActor.js';

export const CONTACT_TAG_ENTITY_TYPE = 'MdmEntity';
export const CONTACT_TAG_MODULE = 'mdm';
export const CONTACT_TAG_NAMESPACE = 'contact';

export interface ContactTagWriter {
  newId: () => string;
  nowIso: () => string;
  actorId: string;
  actorType: MdmActorType;
}

export function contactTagKey(value: string): string {
  return value.trim().toLowerCase();
}

export function contactTagWriter(ctx: RequestContext): ContactTagWriter {
  return {
    newId: () => ctx.idGenerator.newId(),
    nowIso: () => ctx.clock.nowIso(),
    actorId: ctx.requestMeta?.userId ?? 'system',
    actorType: requestActorType(ctx),
  };
}

function contactKeys(detail: MdmDetailRecord): string[] {
  if (detail.status === 'Merged') return [];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const item of detail.contacts ?? []) {
    if (!item || typeof item !== 'object') continue;
    const type = (item as { type?: unknown }).type;
    const value = (item as { value?: unknown }).value;
    if (typeof type !== 'string' || type.length === 0) continue;
    if (typeof value !== 'string' || value.length === 0) continue;
    const key = contactTagKey(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

export async function syncContactTags(
  runtime: RequestContext['data'],
  writer: ContactTagWriter,
  detail: MdmDetailRecord,
): Promise<void> {
  const wanted = new Set(contactKeys(detail));
  const rows = (await runtime.mdmTag.findMany({
    where: {
      entityType: CONTACT_TAG_ENTITY_TYPE,
      entityId: detail.mdmId,
    },
  })).filter(row => row.module === CONTACT_TAG_MODULE && row.namespace === CONTACT_TAG_NAMESPACE);

  for (const row of rows) {
    if (wanted.delete(row.tag)) continue;
    await runtime.mdmTag.delete({
      where: {
        entityType: row.entityType,
        entityId: row.entityId,
        tag: row.tag,
        module: row.module,
      },
    });
  }

  for (const tag of wanted) {
    const record: MdmTagRecord = {
      id: writer.newId(),
      entityType: CONTACT_TAG_ENTITY_TYPE,
      entityId: detail.mdmId,
      tag,
      namespace: CONTACT_TAG_NAMESPACE,
      module: CONTACT_TAG_MODULE,
      createdBy: writer.actorId,
      createdByType: writer.actorType,
      createdAt: writer.nowIso(),
    };
    await runtime.mdmTag.insert({ record });
  }
}
