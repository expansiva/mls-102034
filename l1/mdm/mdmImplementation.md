<!-- mls fileReference="_102034_/l1/mdm/mdmImplementation.md" enhancement="_blank" -->
<!-- MDM IMPLEMENTATION MAP — how master data is really stored, indexed, related, extended by modules and exposed. Written 15/09/2026
     from a line-by-line inventory of this folder; reviewed 29/12/2026 against `mls-102034@71257da`, with the write path of a person and a contact run
     in memory. Keep it factual: every claim has file:line. Update when persistence.ts, module.ts, mdmFacade.ts, mdmSupport.ts or DataRecordService.ts change. Functional overview (4 layers, roles, login) stays in README.md; this file is the "how it is built". -->

# MDM — implementation map (`l1/mdm`)

Search keywords: mdm implementation, mdm tables, mdm_documents, details jsonb, module namespace, Record<string, object>, index columns,
version, relationshipRefs, compact keys, ContactChannel, HasContact, person with a contact, phone, e-mail, all 16 tables, what each write records, attachments, tags, login row, prospects, promotion, merge, searchVector.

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
`refreshRelationshipRefs` also bumps it (`layer_3_usecases/mdmSupport.ts:295`), so **linking a contact changes the version of both records**. An
update with an old `expectedVersion` fails with `CONCURRENCY_CONFLICT`: read the record again after a link.

**Design rule (old, easy to lose):** a field is a column of the index **only if it needs an index** (filter, sort, uniqueness, search).
Everything else lives inside `details`. Nothing inside the JSONB is indexed today (no GIN, no expression index), so "search by birth month"
or "by city" does not exist until a field is promoted to the index or an index is added.

## 2. Inside `details` — the document

`details` is the whole record; the index columns are **repeated** inside it. Its TypeScript shape is `BaseMdmDetailRecord` (`module.ts:128-151`)
plus one interface per subtype (`module.ts:153-299`; 4 of the 13 subtypes have no dedicated interface and fall into `GenericMdmDetailRecord`
`:260-287`). Four layers, by owner:

| layer | keys | owner | where |
|---|---|---|---|
| identification | `mdmId, subtype, name, status, docType, docId, countryCode, tags[]`, `moduleTypes?`, `mergedInto?` | platform | document **and** index columns |
| base (every subtype) | `aliases[]`, `addresses: AddressValue[]`, `contacts: ContactSummaryValue[]`, `relationshipRefs: CompactRelationshipRefs`, `createdAt`, `updatedAt` | platform | document |
| subtype | Person: `birthDate, gender, nationality, occupation, photoUrl, privacyConsent, notes`; Company: `legalName, tradeName, companyKind, …`; ContactChannel: `contactType, value, isVerified, …` (full list: `l1/mdm/defs/ontology.ts` `*Detail.fields`) | platform | document |
| `general` | `Record<string, unknown>` (`module.ts:71,147`; key `MDM_GENERAL_NAMESPACE = 'general'` `:73`) | **organization** — fields promoted when more than one module needs them; schema lives in the project's solution registry | document |
| **module namespaces** | `[moduleNamespace: string]: unknown` (`module.ts:150`) — **one key per `moduleId`**, i.e. `Record<moduleId, object>` | **the module** — only that module writes it; other modules see the key name, never the content | document |

### 2.1 Module namespaces — `details[moduleId]` (the `Record<string, object>` extension point)

- **Write.** `MdmEntity.attachRole` builds `patch[moduleId] = namespace` (`mdmFacade.ts:539-579`, `:572`). Every create/update goes through
  `prepareMdmWriteDetails` (`:321-329`) → `assertWritableMdmNamespaces` (`:298-319`): a caller with a `moduleId` may write platform keys,
  `general` and **its own key only**; any other module key → `AppError('MDM_FOREIGN_NAMESPACE', 400)` (`:312-317`). A caller with no
  `moduleId` or `moduleId === 'organization'` is unrestricted (`:265-267`, `module.ts:74`).
- **Read.** `projectDetailsForModule` (`mdmFacade.ts:269-296`): platform keys (`MDM_PLATFORM_DETAIL_KEYS`, in `defs/platformDetailKeys.ts`, the single list) and
  `general` always pass; the caller's own namespace passes with content; other modules' keys are returned **by name only** in the computed
  `namespaces: string[]` (`module.ts:149`, stripped before write `mdmFacade.ts:325-326`). `integration.ts:85` (`toMdmLookupResult`) builds a
  shorter view for other modules.
- **Shape.** Nothing validates the namespace content (§7). The module's own ontology is the only description of what goes there.
- **Identity, document and contact never go into a namespace** (`l4/ontology/platform.defs.ts`, `neverInModule`); the role tag
  `<moduleId>.<EntityId>` goes into `tags[]` (index column) via `attachRole`.

### 2.2 Value types embedded in the document

Declared as data in `defs/ontology.ts` and as interfaces in `module.ts` — names differ, nothing links them (drift risk):

| data (`defs/ontology.ts`) | interface (`module.ts`) | embedded where |
|---|---|---|
| `Address` `:104` (type enum Residential/Commercial/Billing/Delivery/Other, line1..3, city, stateOrProvince, postalCode, countryCode, formatted, `geolocation {lat,lng}`, isPrimary) | `AddressValue` `:19-32` | `addresses[]` of Person, Company, AssetProperty (and, by template, every subtype) |
| `PrivacyConsent` `:168` | `PrivacyConsentValue` `:34-40` | `Person.privacyConsent` |
| `ContactSummary` `:194` = `{ mdmId, title }` — **a reference, not contact data** | `ContactSummaryValue` `:42-45` | `contacts[]` (see §4: the phone lives in a `ContactChannel` record) |
| `CompactRelationshipRefs` `:213` (22 keys in data) | `CompactRelationshipRefs` `module.ts:76-126` (**48** keys) | `relationshipRefs` (derived, §4) |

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
- Catalog: 26 types in `defs/ontology.ts:623` (`RelationshipCatalog`: type, from subtypes, to subtypes, bidirectional). `HasContact`
  accepts any subtype → `ContactChannel`. Only `Family` is bidirectional (`mdmSupport.ts:32`). The catalog is **not enforced**: `link` checks that both
  records exist, not their subtypes, and does not refuse a second identical link (§4.1).
- `link` (`mdmFacade.ts:675-688`) requires both ends to be permanent entities; `unlink` (`:690-704`) sets `status: 'Inactive'`, never deletes.
- **Compact keys**: `mapRelationshipKeys` (`mdmSupport.ts:123-183`) maps each type × side to a key of `relationshipRefs` (48 distinct keys:
  `PartnersWith`/`Family` use one key for both sides; `CustomerOf`/`SupplierOf` share `{customers, suppliers}`). `buildCompactRelationshipRefs`
  (`:185-217`) fills them from **Active** relationships; `refreshRelationshipRefs` (`:249-316`) rewrites the document only when changed. Never
  write `relationshipRefs` by hand; never copy the key list — derive it from the catalog.
- **Contacts**: a phone/e-mail is a `ContactChannel` record (`contactType`, `value`, `isVerified`) linked by `HasContact`; the owner's document
  carries only `relationshipRefs.contacts` (mdmIds) and the legacy `contacts: ContactSummaryValue[]` (written raw from input,
  `mdmSupport.ts:466,498` — **`link` never fills it**; a duplicate of the compact key, candidate for removal). See §4.1.

### 4.1 A person with a contact, step by step

There is no single call that registers a person **with** a phone or an e-mail. It takes three, on `ctx.mdm.entity`:

```ts
const person = await ctx.mdm.entity.create({ details: { subtype: 'Person', name, docType, docId, countryCode, privacyConsent, tags: [] } });
await ctx.mdm.entity.attachRole(person.mdmId, 'Customer', { /* fields of the module */ });
const channel = await ctx.mdm.entity.create({ details: { subtype: 'ContactChannel', name: 'Ana e-mail', contactType: 'Email', value, countryCode, tags: [] } });
await ctx.mdm.entity.link({ fromId: person.mdmId, toId: channel.mdmId, type: 'HasContact', metadata: { isPrimary: true } });
```

What each call writes (counted in memory on 29/12/2026; a repeated person or channel writes nothing):

| call | documents | index | links | audit | monitoring | outbox |
|---|---|---|---|---|---|---|
| create the person | 1 new, version 1 | 1 new | | 1 | 1 | 2 |
| `attachRole` | person, version 2 | person | | 1 | 1 | 2 |
| create the channel | 1 new, version 1 | 1 new | | 1 | 1 | 2 |
| `link` | person, version 3; channel, version 2 | both | 1 new | 1 (the link) | 1 | 4 |

Result: **two records and one link**. The person has `relationshipRefs.contacts: [channelId]`, the channel has
`relationshipRefs.contactOwners: [personId]`, and the address itself is only in the channel (`contactType`, `value`). To show the
phones of a list of people: `getMany(people)`, then one `getMany` with all their `related('contacts')`.

- **Not atomic by itself.** Each call opens its own transaction. If the link fails, the person and the channel stay. To do all or nothing, run
  the calls inside `ctx.data.runInTransaction`, with a facade made for that runtime (`createMdmFacade({ ...ctx, data })`); the inner
  transactions join it (`MdmDataRuntimePostgres.ts`, `runInTransaction`). The memory runtime does not roll back.
- **A contact belongs to the organization, not to the person.** The channel is unique by `(contactType, value)`
  (`entityPersistence.ts:116-122`): creating the same e-mail again returns the existing channel with `alreadyExists: true`, and the new
  `name` is ignored. Two people with the same phone share **one** channel, with two owners. Changing its `value` changes it for both.
- **To replace the phone of one person:** `unlink` the old link, then create (or reuse) the other channel and link it. `unlink` needs the
  `relationshipId`: `ctx.mdm.collection.relatedOfMany({ mdmIds, type: 'HasContact' })` gives it.
- **What is cleaned:** `value` is stored trimmed and in lower case (`normalizeContactValue`, `mdmSupport.ts:390`); a phone keeps its
  punctuation, so `+55 11 99999-0000` and `+5511999990000` are two channels. `contactType` is stored as sent.
- **`findByContact` compares as sent** (`MdmRecordStore.ts:47`): `Ana@Mail.com` does not find `ana@mail.com`. Send the value already
  trimmed and in lower case, and `contactType` with the same letter case. It returns the **channel**; the people are `found.related('contactOwners')`.
- **Not refused today** (each one was accepted in the run): a `contactType` outside the list (`Fax`); a `HasContact` to a record that is
  not a channel; the same link twice (two rows, one id in `relationshipRefs`; `unlink` of one leaves the contact there); a channel without
  `name`, stored as the text `"undefined"`; `contacts` and `relationshipRefs` sent by hand, stored with no link behind them.
- **Country:** a channel without `countryCode` is stored as `US` (`normalizeCountryCode`, `mdmSupport.ts:324`), whatever the country of the person.
- **Consent:** a person of BR or the EU without valid `privacyConsent` is stored `Inactive`, with no error.
- **An e-mail contact is not a login.** The login is a row of `mdm_tag` made by `ctx.mdm.identity.setLogin` (§6). Neither creates the other.
- **Visibility:** the link and the channel are of the organization; every module that reads the person sees `relationshipRefs.contacts`.

## 5. Lookups and search

| lookup | implementation | cost |
|---|---|---|
| `get`/`getMany`/`hydrateMany` by `mdmId` | index + document store | O(1) |
| `listByType({ type, subtype?, tags?, status?, name?, page, pageSize, sort })` (`layer_3_usecases/mdmFacade.ts:147-159` input) | the query filters `subtype` and `status` only; `type` (role), `tags`, `name` and the page are filtered in JS, after loading every match | **scan of the subtype** |
| `findByDocument(docType, docId)` (`mdmFacade.ts:519`) | `mdmEntityIndex.findMany()` then `.find` in JS (`internal/MdmRecordStore.ts:34`); type and number compared exactly as sent | **full scan** |
| `findByContact(type, value)` (`mdmFacade.ts:527`) | loads all `ContactChannel` records (`MdmRecordStore.ts:47`); returns the channel, not its owner; compared exactly as sent (§4.1) | **full scan** |
| `findByLogin(email)` | `mdm_tag` row `namespace='login'`, indexed (§6.1) | indexed |
| `searchVector` | `name + docId + aliases + tags + moduleTypes`, lowercased (`mdmSupport.ts:719`); `TEXT`, literal comparison | no fuzzy/semantic search |
| removed on purpose | `mdm.search.run` / `searchHandler.ts` (`layer_2_controllers/routerPublicSurface.test.ts`) | — |

## 6. Cross-cutting services (anchored by `entityType` + `entityId` [+ `module`])

| service | table | usecases | routes (`layer_2_controllers/router.ts`) | notes |
|---|---|---|---|---|
| tags (+ **login row**) | `mdm_tag` (`persistence.ts:438-482`): UNIQUE `(entityType, entityId, tag, module)`; partial UNIQUE `(namespace, tag, module) WHERE namespace='login'` | `tagUsecases.ts`, `identityUsecases.ts` | `mdm.tag.add/remove/findByEntity/findByTag` | login = `{ entityType:'MdmEntity', entityId: mdmId, namespace:'login', tag: email, module:'organization' }` (`identityUsecases.ts:165-175`); one login per person: `setLogin` (`:127`) replaces the previous one, and `MDM_LOGIN_TAKEN` 409 when it is of another person; the login row is **not** sent to the outbox, unlike the other tags (`tagUsecases.ts`); `invite` (`:289`) calls collab-auth; `sessionContext.person` resolved in `l1/server/layer_2_controllers/execBff.ts:521` |
| comments | `mdm_comment` | `commentUsecases.ts` (≤4000 chars, 1 reply level, 15-min edit) | `mdm.comment.*` | |
| attachments | `mdm_attachment` (`storageKey`, `storageProvider s3|local`, `category`, `deletedAt`, `details JSONB`) | `attachmentUsecases.ts` (attach/detach/find), `attachmentUpload.ts` (bytes → S3 or local disk, presigned GET) | `mdm.attachment.attach/detach/findByEntity`; upload/read HTTP in `l1/server/layer_1_external/storage/attachmentHttp.ts` | **no `module` column**; no upload widget in the base frontend yet; no generated module uses it yet |
| status history | `mdm_status_history` | read `statusHistoryUsecases.ts`; write `core/DataRecordService.ts:273-315` | `mdm.statusHistory.findByEntity/findLatest` | `inactivate`/`reactivate` (`mdmFacade.ts:581-610`) do **not** write it |
| number sequences | `mdm_number_sequence` (UNIQUE `sequenceKey`) | `numberSequenceUsecases.ts` (`SELECT … FOR UPDATE`) | `mdm.numberSequence.next`; in a module, `ctx.mdm.sequence.next({ entityType, scope? })` (`mdmFacade.ts:1030`) | the facade builds the key `{module}.{entityType}.{scope}` from the caller module |
| kv | `mdm_kv` | `kvUsecases.ts` | `mdm.kv.get/put` | no data def |
| audit | `mdm_audit_log` | write-only `core/DataRecordService.ts:159-202` | none | `diff` only in the Dynamo copy |
| outbox / Dynamo mirror | `mdm_outbox` → `layer_1_external/queue/WriteBehindWorker.ts` → Dynamo; `RestoreFromDynamoUsecase.ts` back | | | the worker runs every 5 s, only with `WRITE_BEHIND_ENABLED` (`l1/server/.../startServer.ts:1216`); with it off the rows stay in the outbox; a job is tried up to 100 times; `mdm_replication_failures` declared, never written; `mdm_error_log`, `mdm_monitoring_write` write-only |

## 7. What is validated on write — and what is not

Validated (`validateDetail`, `mdmSupport.ts:597`): `subtype` is one of the 13; `name` non-empty; `legalName` for Company; `bankRoutingNumber`
for US checking or savings accounts; `contactType` and `value` present for ContactChannel. `countryCode` must be two letters and defaults to `US`
(`:324`). Everything else is `Object.assign(detail, rawInput)` (`:479`): `addresses`, `contacts`, `privacyConsent`, `general`, module
namespaces, `docType` and `status` enter **unchecked**. On create, an absent `name` becomes the string `"undefined"` (`:418`) and passes.
The document number is stored as sent; an empty text means no document (`:419`, `:548`).
Person in BR/EU without valid consent is forced `Inactive` (`normalizeStatus`, `:573`). Validation by schema is the job of the ontology
rewrite: derive a JSON Schema from `l4/ontology/mdm.defs.ts` and apply it here — until then, modules must validate before calling `ctx.mdm`.
The ontology already says so: rule `rule-document-shape-validated` is listed with `platform: missing`.

## 8. Prospects, promotion, merge, delete

- `prospect.create` → index of prospects, status `New` (`mdmFacade.ts:710-722`); statuses `New | InProgress | PendingMerge | Promoted | Expired | Discarded`.
- `promoteToEntity` (`entityPersistence.ts:404-547`): dedup by `(docType, docId)` for Person/Company and `(contactType, value)` for ContactChannel;
  duplicate → `PendingMerge` + queue `mdm.pending-merge`; no duplicate → moves the index row, migrates relationships, **same `mdmId`**.
- `mergeEntity` (`entityPersistence.ts:549-613`: loser `status: 'Merged'`, `mergedInto`) exists but is **not exported by the facade nor routed**.
- `delete` (`mdmFacade.ts:612-673`) is physical; blocked by active relationships (`MDM_DELETE_BLOCKED_BY_RELATIONSHIPS` 409).

## 9. Source of truth today — three copies, no binding

`defs/ontology.ts` (data, string types) · `module.ts` (interfaces, checked by tsc against runtime code) · `persistence.ts` (DDL). The fourth
copy, the emitted `l4/organization/ontology/*.defs.ts`, was deleted in ns5_43 T6 (see §3). Known mismatches: `Address`/`AddressValue`, `PrivacyConsent`/`PrivacyConsentValue`,
`ContactSummary`/`ContactSummaryValue`, `CompactRelationshipRefs` 22 vs 48 keys, `UNIQUE(docType, docId)` promised (`defs/ontology.ts:291-295`) but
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
