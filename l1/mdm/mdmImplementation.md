<!-- mls fileReference="_102034_/l1/mdm/mdmImplementation.md" enhancement="_blank" -->
<!-- MDM IMPLEMENTATION MAP — how master data is really stored, indexed, related, extended by modules and exposed. Written 15/09/2026
     from a line-by-line inventory of this folder; reviewed 29/12/2026 against `mls-102034@39d5b55` plus the catalog of rt412 s6 (line numbers checked by script), with the write path of a person and a contact run
     in memory. Keep it factual: every claim has file:line. Update when persistence.ts, module.ts, mdmFacade.ts, mdmSupport.ts or DataRecordService.ts change. Functional overview (4 layers, roles, login) stays in README.md; this file is the "how it is built". -->

# MDM — implementation map (`l1/mdm`)

Search keywords: mdm implementation, mdm tables, mdm_documents, details jsonb, module namespace, Record<string, object>, index columns,
version, relationshipRefs, compact keys, ContactChannel, HasContact, person with a contact, phone, e-mail, listByContact, contact tag, all 16 tables, what each write records, attachments, tags, login row, prospects, promotion, merge, searchVector.

## 0. The 16 tables, by purpose

All are declared in `persistence.ts`. A master-data record is **one** record: a person, a phone and a company are each a row of
`mdm_documents`; what ties them together is a row of `mdm_relationship`.

| purpose | table | what a row is | written by |
|---|---|---|---|
| record | `mdm_documents` (`:196`) | the whole record, `details` JSONB | every create/update; also when a link changes (§4) |
| record | `mdm_documents_entities_index` (`:7`) | searchable copy of the identification of a permanent record | together with the document |
| record | `mdm_documents_prospects_index` (`:48`) | the same for a prospect | together with the document |
| links | `mdm_relationship` (`:85`) | one link between two permanent records | `link`, `unlink` |
| links | `mdm_prospect_relationship` (`:128`) | one link where an end is a prospect | route `mdm.relationship.create` |
| labels | `mdm_tag` (`:438`) | a label of any record; the **login** of a person is a row here (§6) | `mdm.tag.*`, `setLogin`, `agentMember.ts` |
| services | `mdm_comment` (`:485`), `mdm_attachment` (`:528`), `mdm_number_sequence` (`:572`), `mdm_kv` (`:169`) | see §6 | their use cases |
| history | `mdm_audit_log` (`:281`) | who did what to which record, **without the changed values** (the diff goes only to the Dynamo copy) | every write, except `mdm_kv` |
| history | `mdm_status_history` (`:396`) | a status transition | prospect promotion and merge only |
| operation | `mdm_monitoring_write` (`:320`) | one line per write attempt: duration, success, error code | every write, right after its transaction |
| operation | `mdm_error_log` (`:355`) | a write that failed | a failed write |
| Dynamo copy | `mdm_outbox` (`:227`) | a job for the copy to DynamoDB; the worker deletes it when done | every write, except `mdm_kv`; `writeMode` is `writeBehind` (`module.ts`, `moduleConfig`) |
| Dynamo copy | `mdm_replication_failures` (`:259`) | declared, never written | nobody |

## 1. The record: two tables, one document

| table | columns | role |
|---|---|---|
| `mdm_documents` (`persistence.ts:197-222`) | `mdmId TEXT` PK · `version INTEGER` · `details JSONB` | **the record**. One row per master-data record. `unlogged`, mirrored to DynamoDB by write-behind (§6). No index besides the PK. |
| `mdm_documents_entities_index` (`persistence.ts:8-43`) | `mdmId` PK · `subtype` · `name` · `status` · `docType?` · `docId?` · `countryCode` · `tags TEXT[]` · `searchVector TEXT` · `mergedInto?` · `dynamoPk` · `createdAt` · `updatedAt` | **the index** of permanent records: the identification fields copied out of the document so they can be filtered, ordered and searched. 9 btree indexes: subtype, name, status, docType, docId, countryCode, dynamoPk, createdAt, updatedAt (`:33-43`). **No unique index** — not even `(docType, docId)`. |
| `mdm_documents_prospects_index` (`persistence.ts:49-80`) | same identification columns + `promotionSource` · `promotedTo?` · `ttlExpiresAt?` (no `searchVector`) | index of **prospects** (leads, imports, anonymous captures). Same document table, same `mdmId` before and after promotion. |

`version` starts at 1 on create and is `before.version + 1` on every update (`layer_3_usecases/core/DataRecordService.ts:406,481`);
`refreshRelationshipRefs` also bumps it (`layer_3_usecases/mdmSupport.ts:296`), so **linking a contact changes the version of both records**. An
update with an old `expectedVersion` fails with `CONCURRENCY_CONFLICT`: read the record again after a link.

**Design rule (old, easy to lose):** a field is a column of the index **only if it needs an index** (filter, sort, uniqueness, search).
Everything else lives inside `details`. Nothing inside the JSONB is indexed today (no GIN, no expression index), so "search by birth month"
or "by city" does not exist until a field is promoted to the index or an index is added.

## 2. Inside `details` — the document

`details` is the whole record; the index columns are **repeated** inside it. Its TypeScript shape is `BaseMdmDetailRecord` (`module.ts:139-162`)
plus one interface per subtype (`module.ts:164-310`; 4 of the 13 subtypes have no dedicated interface and fall into `GenericMdmDetailRecord`
`:271-298`). Four layers, by owner:

| layer | keys | owner | where |
|---|---|---|---|
| identification | `mdmId, subtype, name, status, docType, docId, countryCode, tags[]`, `moduleTypes?`, `mergedInto?` | platform | document **and** index columns |
| base (every subtype) | `aliases[]`, `addresses: AddressValue[]`, `contacts: Array<ContactValue \| ContactSummaryValue>`, `relationshipRefs: CompactRelationshipRefs`, `createdAt`, `updatedAt` | platform | document |
| subtype | Person: `birthDate, gender, nationality, occupation, photoUrl, privacyConsent, notes`; Company: `legalName, tradeName, companyKind, …`; ContactChannel: `contactType, value, isVerified, …` (full list: `l1/mdm/defs/ontology.ts` `*Detail.fields`) | platform | document |
| `general` | `Record<string, unknown>` (`module.ts:82,147`; key `MDM_GENERAL_NAMESPACE = 'general'` `:84`) | **organization** — fields promoted when more than one module needs them; schema lives in the project's solution registry | document |
| **module namespaces** | `[moduleNamespace: string]: unknown` (`module.ts:161`) — **one key per `moduleId`**, i.e. `Record<moduleId, object>` | **the module** — only that module writes it; other modules see the key name, never the content | document |

### 2.1 Module namespaces — `details[moduleId]` (the `Record<string, object>` extension point)

- **Write.** `MdmEntity.attachRole` builds `patch[moduleId] = namespace` (`mdmFacade.ts:576-616`, `:609`). Every create/update goes through
  `prepareMdmWriteDetails` (`:329-337`) → `assertWritableMdmNamespaces` (`:306-327`): a caller with a `moduleId` may write platform keys,
  `general` and **its own key only**; any other module key → `AppError('MDM_FOREIGN_NAMESPACE', 400)` (`:320-325`). A caller with no
  `moduleId` or `moduleId === 'organization'` is unrestricted (`:273-275`, `module.ts:85`).
- **Read.** `projectDetailsForModule` (`mdmFacade.ts:277-304`): platform keys (`MDM_PLATFORM_DETAIL_KEYS`, in `defs/platformDetailKeys.ts`, the single list) and
  `general` always pass; the caller's own namespace passes with content; other modules' keys are returned **by name only** in the computed
  `namespaces: string[]` (`module.ts:160`, stripped before write `mdmFacade.ts:333-334`). `integration.ts:85` (`toMdmLookupResult`) builds a
  shorter view for other modules.
- **Shape.** Nothing validates the namespace content (§7). The module's own ontology is the only description of what goes there.
- **Identity, document and contact never go into a namespace** (`l4/ontology/platform.defs.ts`, `neverInModule`); the role tag
  `<moduleId>.<EntityId>` goes into `tags[]` (index column) via `attachRole`.

### 2.2 Value types embedded in the document

Declared as data in `defs/ontology.ts` and as interfaces in `module.ts` — names differ, nothing links them (drift risk):

| data (`defs/ontology.ts`) | interface (`module.ts`) | embedded where |
|---|---|---|
| `Address` `:93` (type enum Residential/Commercial/Billing/Delivery/Other, line1..3, city, stateOrProvince, postalCode, countryCode, formatted, `geolocation {lat,lng}`, isPrimary) | `AddressValue` `:18-31` | `addresses[]` of Person, Company, AssetProperty (and, by template, every subtype) |
| `PrivacyConsent` `:157` | `PrivacyConsentValue` `:33-39` | `Person.privacyConsent` |
| `Contact` `:182` = `{ type, value, label? }` — the contact itself; the first item is the primary | `ContactValue` `:41-47`; legacy `ContactSummaryValue` `:50-56` is `{ mdmId, title }` | `contacts[]` (see §4.1) |
| `CompactRelationshipRefs` `:206` (22 keys in data) | `CompactRelationshipRefs` `module.ts:87-137` (**48** keys) | `relationshipRefs` (derived, §4) |

## 3. Subtypes (13) and the level-1 catalog

`MdmSubtype` (`defs/ontology.ts:25`): Person, Company, Product, Service, Location, AssetGeneric, AssetVehicle, AssetProperty, AssetEquipment,
Animal, BankAccount, Document, ContactChannel. Fields per subtype: `defs/ontology.ts` `*Detail` constants (string-typed data).

The emitted catalog is **gone** (ns5_43 T6). `l4/organization/ontology/*.defs.ts` (13 subtypes + `index` + `platform`), the emitter
`scripts/emitLevel1Defs.ts` with its drift test, the regex parser `defs/level1FromEngine.ts` and the catalog data `defs/platform.ts` were all
deleted. The solution agents now read `l4/ontology/mdm.defs.ts` directly: `level1Catalog.ts` (mls-102035) derives the shape the NS4 readers
expect from it, and the platform catalog moved verbatim to `l4/ontology/platform.defs.ts`. What is lost with the emitter is the byte-for-byte
drift test between `defs/ontology.ts` / `module.ts` and the catalog; what remains is the subtype-set proof in `defs/mdmOntology.test.ts:48-49`
(`MdmSubtype` ↔ `MdmSubtypeName`, both directions, by the compiler) plus `level1Catalog.test.ts` on the agent side.

The catalog itself now lives in **one file**, `l4/ontology/mdm.defs.ts` (ns5_38, commit `c584e6d`): a single JSON literal with `record`, the four
branches of `groups`, `types`, the 13 `subtypes` as a delta, the 26 `relationships`, and `capabilities` and `rules` as one sentence each. The grammar
is `defs/ontologyTypes.ts`; the reader is `l2/mdm/resolveMdmEntity.ts`, a pure function that assembles the per-entity view (columns, the `details`
tree, links, capabilities and rules) for the screen and for the generator — at l2 because a hosted Studio application does not expose l1.

## 4. Relationships and compact keys

- Tables `mdm_relationship` / `mdm_prospect_relationship` (`persistence.ts:86-156`): `id, fromId, toId, type, role?, metadata JSONB,
  isBidirectional, validFrom DATE, validTo DATE?, status (Active | Inactive | PendingConfirmation), createdAt, updatedAt`. Indexes on fromId,
  toId, type, status. **`role`** is free text — this is where kinship or function goes (parent, spouse, guardian, emergency).
- Catalog: 26 types in `defs/ontology.ts:616` (`RelationshipCatalog`: type, from subtypes, to subtypes, bidirectional). `HasContact`
  accepts any subtype → `ContactChannel`. Only `Family` is bidirectional (`mdmSupport.ts:33`). The catalog is **not enforced**: `link` checks that both
  records exist, not their subtypes, and does not refuse a second identical link (§4.1).
- `link` (`mdmFacade.ts:713-726`) requires both ends to be permanent entities; `unlink` (`:728-742`) sets `status: 'Inactive'`, never deletes.
- **Compact keys**: `mapRelationshipKeys` (`mdmSupport.ts:124-184`) maps each type × side to a key of `relationshipRefs` (48 distinct keys:
  `PartnersWith`/`Family` use one key for both sides; `CustomerOf`/`SupplierOf` share `{customers, suppliers}`). `buildCompactRelationshipRefs`
  (`:186-218`) fills them from **Active** relationships; `refreshRelationshipRefs` (`:250-317`) rewrites the document only when changed. Never
  write `relationshipRefs` by hand; never copy the key list — derive it from the catalog.
- **Contacts**: a phone or e-mail is an item of `base.contacts` on the record (`ContactValue`, `module.ts:41-47`). The same write
  keeps a tag in `mdm_tag` (`contactTags.ts:48`). `ContactChannel` and `HasContact` stay for modules that already link them; a new module
  writes `base.contacts`. See §4.1.

### 4.1 A person with a contact, in one write

```ts
const person = await ctx.mdm.entity.create({
  details: {
    subtype: 'Person', name, docType, docId, countryCode, privacyConsent, tags: [],
    contacts: [{ type: 'EMAIL', value: 'Ana@Mail.com ', label: 'work' }],
  },
});
```

The person is one document. `contacts` is stored as sent (`readIncomingContacts`, `mdmSupport.ts:384`): no trim and no case change.
The first item is the primary. The same transaction writes one `mdm_tag` row per distinct key
(`entityPersistence.ts:144-146`, `syncContactTags` in `contactTags.ts:48`): `entityType: 'MdmEntity'`, `module: 'mdm'`,
`namespace: 'contact'`, `tag` = trim and lower case (`contactTagKey`, `contactTags.ts:17`). `Ana@Mail.com ` and `ana@mail.com` share one tag.
`11 99999-0000` and `11999990000` do not. A `Merged` record gets no tag. An item without `type` and `value` is not tagged.

`ctx.mdm.entity.listByContact(value)` (`mdmFacade.ts:543`) reads that tag and returns the owners, ordered by `mdmId`. It checks the value
on the record before returning, so a leftover tag returns nobody. It does not return `Merged`. An empty value returns `[]`. It does not
return the contact itself.

A create that finds the same legal document returns the existing person and writes nothing, including the contacts that were sent
(`createEntity`, `entityPersistence.ts:168-173`, `alreadyExists: true`).

Replacing the list is one `update` of `contacts`. `contacts: null` stores `[]`. Omitting `contacts` keeps the stored list
(`mdmSupport.ts:595-598`). The tag rows of namespace `contact` are rewritten only when the list changes (`entityPersistence.ts:377`).

**Legacy.** `ContactChannel` plus `HasContact` still works, and so does a stored item `{ mdmId, title }` (`ContactSummaryValue`,
`module.ts:50-56`). That item is kept as sent, is not tagged, and `listByContact` does not find it. A new module writes `base.contacts`.

- **An e-mail contact is not a login.** The login is a row of `mdm_tag` with `namespace: 'login'` and `module: 'organization'` (§6). The same
  address can be both. Removing the contact keeps the login, and changing the login keeps the contact.
- **Consent:** a person of BR or the EU without valid `privacyConsent` is stored `Inactive`, with no error.

## 5. Lookups and search

| lookup | implementation | cost |
|---|---|---|
| `get`/`getMany`/`hydrateMany` by `mdmId` | index + document store | O(1) |
| `listByType({ type, subtype?, tags?, status?, name?, page, pageSize, sort })` (`layer_3_usecases/mdmFacade.ts:155-167` input) | the query filters `subtype` and `status` only; `type` (role), `tags`, `name` and the page are filtered in JS, after loading every match | **scan of the subtype** |
| `findByDocument(docType, docId)` (`mdmFacade.ts:527`) | `mdmEntityIndex.findMany()` then `.find` in JS (`internal/MdmRecordStore.ts:34`); type and number compared exactly as sent | **full scan** |
| `listByContact(value)` (`mdmFacade.ts:543`) | `mdm_tag` namespace `contact`, then the value is checked on the record (§4.1); returns the owners | indexed |
| `findByContact(type, value)` (`mdmFacade.ts:535`) | loads all `ContactChannel` records (`MdmRecordStore.ts:47`); returns the channel, not its owner | **full scan** |
| `findByLogin(email)` | `mdm_tag` row `namespace='login'`, indexed (§6.1) | indexed |
| `searchVector` | `name + docId + aliases + tags + moduleTypes`, lowercased (`mdmSupport.ts:764`); `TEXT`, literal comparison | no fuzzy/semantic search |
| removed on purpose | `mdm.search.run` / `searchHandler.ts` (`layer_2_controllers/routerPublicSurface.test.ts`) | — |

## 6. Cross-cutting services (anchored by `entityType` + `entityId` [+ `module`])

| service | table | usecases | routes (`layer_2_controllers/router.ts`) | notes |
|---|---|---|---|---|
| tags (+ **login row**) | `mdm_tag` (`persistence.ts:438-482`): UNIQUE `(entityType, entityId, namespace, tag, module)`; partial UNIQUE `(namespace, tag, module) WHERE namespace='login'`; tag up to 254 chars, regular space allowed | `tagUsecases.ts`, `identityUsecases.ts` | `mdm.tag.add/remove/findByEntity/findByTag` | login = `{ entityType:'MdmEntity', entityId: mdmId, namespace:'login', tag: email, module:'organization' }` (`identityUsecases.ts:165-175`); one login per person: `setLogin` (`:127`) replaces the previous one, and `MDM_LOGIN_TAKEN` 409 when it is of another person; the login row is **not** sent to the outbox, unlike the other tags (`tagUsecases.ts`); `invite` (`:289`) calls collab-auth; `sessionContext.person` resolved in `l1/server/layer_2_controllers/execBff.ts:521` |
| comments | `mdm_comment` | `commentUsecases.ts` (≤4000 chars, 1 reply level, 15-min edit) | `mdm.comment.*` | |
| attachments | `mdm_attachment` (`storageKey`, `storageProvider s3|local`, `category`, `deletedAt`, `details JSONB`) | `attachmentUsecases.ts` (attach/detach/find), `attachmentUpload.ts` (bytes → S3 or local disk, presigned GET) | `mdm.attachment.attach/detach/findByEntity`; upload/read HTTP in `l1/server/layer_1_external/storage/attachmentHttp.ts` | **no `module` column**; no upload widget in the base frontend yet; no generated module uses it yet |
| status history | `mdm_status_history` | read `statusHistoryUsecases.ts`; write `core/DataRecordService.ts:273-315` | `mdm.statusHistory.findByEntity/findLatest` | `inactivate`/`reactivate` (`mdmFacade.ts:618-647`) do **not** write it |
| number sequences | `mdm_number_sequence` (UNIQUE `sequenceKey`) | `numberSequenceUsecases.ts` (`SELECT … FOR UPDATE`) | `mdm.numberSequence.next`; in a module, `ctx.mdm.sequence.next({ entityType, scope? })` (`mdmFacade.ts:1068`) | the facade builds the key `{module}.{entityType}.{scope}` from the caller module |
| kv | `mdm_kv` | `kvUsecases.ts` | `mdm.kv.get/put` | no data def |
| audit | `mdm_audit_log` | write-only `core/DataRecordService.ts:159-202` | none | `diff` only in the Dynamo copy |
| outbox / Dynamo mirror | `mdm_outbox` → `layer_1_external/queue/WriteBehindWorker.ts` → Dynamo; `RestoreFromDynamoUsecase.ts` back | | | the worker runs every 5 s, only with `WRITE_BEHIND_ENABLED` (`l1/server/.../startServer.ts:1216`); with it off the rows stay in the outbox; a job is tried up to 100 times; `mdm_replication_failures` declared, never written; `mdm_error_log`, `mdm_monitoring_write` write-only |

## 7. What is validated on write — and what is not

Validated (`validateDetail`, `mdmSupport.ts:642`): `subtype` is one of the 13; `name` non-empty; `legalName` for Company; `bankRoutingNumber`
for US checking or savings accounts; `contactType` and `value` present for ContactChannel. When `contacts` is in the request, each new item
needs a non-empty `type` and a `value` of at most 254 characters (`readIncomingContacts`, `mdmSupport.ts:384`). `countryCode` must be two letters and defaults to `US`
(`mdmSupport.ts:325`). Everything else is `Object.assign(detail, rawInput)` (`mdmSupport.ts:517`): `addresses`, `privacyConsent`, `general`, module
namespaces, `docType` and `status` enter **unchecked**. On create, an absent `name` becomes the string `"undefined"` (`:456`) and passes.
The document number is stored as sent; an empty text means no document (`:457`, `:588`).
Person in BR/EU without valid consent is forced `Inactive` (`normalizeStatus`, `:618`). Validation by schema is the job of the ontology
rewrite: derive a JSON Schema from `l4/ontology/mdm.defs.ts` and apply it here — until then, modules must validate before calling `ctx.mdm`.
The ontology already says so: rule `rule-document-shape-validated` is listed with `platform: missing`.

## 8. Prospects, promotion, merge, delete

- `prospect.create` → index of prospects, status `New` (`mdmFacade.ts:748-760`); statuses `New | InProgress | PendingMerge | Promoted | Expired | Discarded`.
- `promoteToEntity` (`entityPersistence.ts:419-565`): dedup by `(docType, docId)` for Person/Company and `(contactType, value)` for ContactChannel;
  duplicate → `PendingMerge` + queue `mdm.pending-merge`; no duplicate → moves the index row, migrates relationships, **same `mdmId`**.
- `mergeEntity` (`entityPersistence.ts:567-632`: loser `status: 'Merged'`, `mergedInto`) exists but is **not exported by the facade nor routed**.
- `delete` (`mdmFacade.ts:649-711`) is physical; blocked by active relationships (`MDM_DELETE_BLOCKED_BY_RELATIONSHIPS` 409). Only for data recovery and tests; a module uses `inactivate`.

## 9. Source of truth today — three copies, no binding

`defs/ontology.ts` (data, string types) · `module.ts` (interfaces, checked by tsc against runtime code) · `persistence.ts` (DDL). The fourth
copy, the emitted `l4/organization/ontology/*.defs.ts`, was deleted in ns5_43 T6 (see §3). Known mismatches: `Address`/`AddressValue`, `PrivacyConsent`/`PrivacyConsentValue`,
`CompactRelationshipRefs` 22 vs 48 keys, `UNIQUE(docType, docId)` promised (`defs/ontology.ts:288`) but
absent, `searchVector: tsvector` vs `TEXT`, table `mdm_relationship_documents` cited but non-existent, JSON service defs in PascalCase vs
camelCase columns. The single source is now `l4/ontology/mdm.defs.ts` (`defs/ontologyTypes.ts` for the grammar), which lists every one of these
divergences in `knownDivergences` instead of hiding them; interfaces, index DDL and validation are still to be derived from it.

## 10. Reading a record from a module (what a generated backend gets)

`ctx.mdm.entity.get({ mdmId })` → `{ mdmId, version, index: {…identification columns…}, details: {…document projected for this module…}, related(key) }`. Inside `details`:
platform keys, `general`, your own `details[<moduleId>]` with content, `namespaces: [other module ids]`. Write back with
`ctx.mdm.entity.update({ mdmId, expectedVersion, patch: { <your keys> } })`, which replaces each top key it receives; write your namespace with `attachRole(mdmId, '<module>.<Entity>', namespace)`.
Do not read `details.<field>` and `details.<module>.<field>` "whichever exists" — the ontology says which layer a field lives in.

## 11. The minute tick (what a generated backend may export)

A module may export `onTick(ctx, now)` from its persistence file. The platform collects it the same
way it collects `viewDefinitions` (`l1/server/layer_1_external/persistence/registry.ts:650`,
`loadModuleTickHandlers`) and calls it **once a minute**, in series, with one `try/catch` per module —
one module failing does not stop the others, and a tick is skipped while the previous one still runs
(`l1/server/layer_1_external/transport/http/startServer.ts:1167`, `ModuleTickLoop`). The loop runs in
`postgres` mode when `env.tickEnabled`, and is off in the `memory` preview.

Nothing is central: no alert table, no queue, no external cron. What the module does each minute, and
where it records that it did it, is the module's own `tdm` table. `evaluateSchedule(schedule, now,
lastRun)` (`l1/server/layer_2_application/schedule/evaluateSchedule.ts`) is a pure helper that reads
the prose schedule a `workflows.defs.ts` carries ("todo dia", "every month", "a cada N minutos") and
returns the occurrence due at or before `now`, or `null` when the prose is not a schedule.
