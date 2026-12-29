# MDM (`mls-102034/l1/mdm`) — master data of the organization

Shared master-data engine for every client project on the VM. Tables are **not** prefixed by project or
module: treat them as organization-wide state. This file is the functional map; read it before touching
the engine, generating code that calls `ctx.mdm`, or writing an l4 that declares `kind: mdm`.

Related: `defs/ontology.ts` (catalogs and table definitions, the source of truth for shapes),
`layer_3_usecases/mdmFacade.ts` (what modules call), `layer_2_controllers/router.ts` (routes),
`persistence.ts` (tables, indexes, write modes), `../sql/001_init.sql`, `../docs/appEnvAndAuth.md`
(identity and authorities). Agent-facing summary: `mls-102035/l2/agentNewSolution5/skills/mdm.md`.

## 1. What a record is

One record per real-world thing: a person, a company, a product, a service, a place, an asset, an animal,
a bank account, a document, a contact channel. `subtype` ∈ `MdmSubtype` (13 values, `defs/ontology.ts:25`).
Status: `Active | Inactive | Merged | Blocked`. A module never deletes a record: it inactivates it (see §9).

`details` has four layers; only the last one belongs to a module:

| layer | where | who owns it | examples |
|---|---|---|---|
| identification | index columns (`mdmId`, `subtype`, `name`, `status`, `docType`, `docId`, `countryCode`, `tags`) | platform | `docType: 'CPF'`, `docId` |
| base | typed keys of the subtype inside the document | platform | `contacts[]` (`{ type, value, label? }`, first is primary), `addresses[]`, `aliases[]`, `birthDate`, `legalName`, `sku`, `relationshipRefs` |
| `general` | document key `general` (`MdmGeneralNamespace`) | organization (schema in the solution registry, l4) | a field two modules promoted |
| module namespace | document key `<moduleId>` | that module | `mensalidadesAcademia: { plano, dueDay }` |

`general` is reserved: the engine keeps the key and does not filter it; field schema is not enforced here.
`docType/docId` is the **national/legal document** and is `UNIQUE (docType, docId)` among permanent
records (`MdmEntity`, `defs/ontology.ts:276`). Prospects may duplicate it until promotion.
The number is stored and compared exactly as the module sent it; cleaning and validating it is a
module rule.

## 2. Keys open, content closed (visibility)

`ctx.mdm` reads (`get`, `getMany`, `hydrateMany`, `listByType`) return identification + base + `general` +
the caller's `<ctx.moduleId>` namespace, plus `namespaces: string[]` naming every **other** module key
(names only, no content). No `moduleId`, or `moduleId === 'organization'`: the platform / super module sees
the full document, still with `namespaces`. Writes accept platform keys + `general` + `<ctx.moduleId>`
only; any other module key → `AppError('MDM_FOREIGN_NAMESPACE', 400)`. `namespaces` is computed on read
and stripped on write. The caller module comes from the BFF routine (`execBff` stamps `ctx.moduleId`).

## 3. Roles: how a module "has" a person, a product, a place

A module does not own master data. It declares a **role** over a subtype: the record gets the tag
`<moduleId>.<EntityId>` (also listed in `moduleTypes`) and the module writes its namespace. Reading
`moduleTypes` on a record answers "in which modules does this record exist, and as what".

Create-or-attach (`layer_3_usecases/mdmFacade.ts`):

```
ctx.mdm.entity.findByDocument(docType, docId)      // permanent record by legal document
ctx.mdm.entity.listByContact(value)               // owners of a phone or e-mail, by the contact index — see §7
ctx.mdm.entity.create({ details })                  // dedups by document; returns alreadyExists
ctx.mdm.entity.attachRole(mdmId, role, namespace?) // adds `<moduleId>.<role>` without duplicating; writes the caller namespace
ctx.mdm.entity.update / inactivate / reactivate / link / unlink
ctx.mdm.entity.delete   // physical; only for data recovery and tests, never in a module
```

`attachRole` refuses a tag for another module (`MDM_FOREIGN_NAMESPACE`). Writes use optimistic
concurrency: `update` takes `expectedVersion` and fails on a stale version.

## 4. Relationships between records

`MdmRelationship` (`defs/ontology.ts:372`): `{ id, fromId, toId, type, role?, metadata?, isBidirectional,
validFrom, validTo, status }`, typed by the catalog `RelationshipType` (26 types: `Family`, `GuardianOf`,
`CustomerOf`, `SupplierOf`, `Employs`, `MemberOf`, `Owns`, `LocatedAt`, `HasContact`, `Signed`…), versioned,
Postgres as source of truth, plus compact keys on the record (`relationshipRefs.family`, `.guardians`,
`.customers`…) for fast reads. Facade: `link`, `unlink`, `MdmCollection.relatedOfMany`, routes
`mdm.relationship.create|list|update`. Prospects have their own table and are migrated on promotion.

Use a relationship, not a module join entity, when the fact is about two master records ("this person is
responsible for that person", "this company supplies that product"). `GuardianOf` is `Person → Person | Animal`.

## 5. Contacts, contact people and the tag index

### 5.1 "Contact" has two meanings

| you want to store | it is | where |
|---|---|---|
| a phone, a WhatsApp, an e-mail | a way to reach a record | an item of `contacts` on that record: `{ type, value, label? }`, first is primary |
| the person you talk to at a company | another person | a `Person` record of its own, linked to the company |

The contact person has a name, and phones and e-mails of its own, so it never goes inside `contacts` of the company.
There is no link type named "contact person": use the one that says what the person is to the company. `role` is one of the
values the catalog lists for that type (`relationships` in `l4/ontology/mdm.defs.ts`): the engine stores any text, but the
check of a module ontology refuses a value outside the list. What the person answers for goes in `metadata`, which is free.

```ts
// Ana works for Acme and answers for purchases.
await ctx.mdm.entity.link({ fromId: acmeId, toId: anaId, type: 'Employs', role: 'employee', metadata: { role: 'purchasing contact' } });
// Not an employee: from the person to the company.
await ctx.mdm.entity.link({ fromId: anaId, toId: acmeId, type: 'AssignedTo', role: 'member', metadata: { role: 'purchasing contact' } });
```

The number of the switchboard goes in `contacts` of the company; the mobile of Ana goes in `contacts` of Ana.

**Legacy, only for modules that already use it:** a phone or e-mail as a `ContactChannel` record, linked by `HasContact`
and found by `findByContact` (full scan). A new module does not use any of the three.

### 5.2 `mdm_tag` is an index: from a value to a record

The data lives on the record; the tag only finds it. Whoever finds a record by a tag checks the value on the record,
because a tag can be older than the record. Table in `persistence.ts:438`, row type `MdmTagRecord` in `module.ts`.

| `tag` | `namespace` | `module` | who writes it |
|---|---|---|---|
| `ana@mail.com` | `login` | `organization` | the platform (`setLogin`); one person per e-mail |
| `agent-7` | `agent` | `organization` | the platform (`agentMember.ts`) |
| `drill-01` | `Product.sku` | `organization` | the module that looks products up by SKU |
| `12345678900` | `Person.docId` | `organization` | the module that looks people up by document |
| `+55 11 98812-4035` | `contact` | `mdm` | the platform, from `contacts`, whatever the type |

**`namespace` says which field the value comes from, and it is required.** The text `123456` alone means nothing: it can be
a SKU, a badge or a phone. For a field of a record, write `Subtype.field`, such as `Product.sku`; when the field is inside
the branch of the module, the path goes in it, such as `Product.lending.code`. The platform does not know the fields of a
module: the module writes and removes their tags, in the transaction that writes the record.

The ontology marks the value of a contact with `"indexedIn": "mdm_tag:Contact.{type}"`: one namespace per contact type, such
as `Contact.WHATSAPP`, written by the module. Until modules write them, the `contact` row above is the one that is read.

**What may repeat.** One record may have the same value in two namespaces: the same e-mail as `login` and as a contact. Two
records may have the same value in one namespace: two people with one phone. Refused: the same record, namespace, value and
module twice, and one login e-mail on two people.

**The value** is stored in lower case and without the spaces around it; inside, exactly as written: `11 99999-0000` and
`11999990000` are two tags. Up to 254 characters; a regular space is allowed, other whitespace is refused.

| usecase (`tagUsecases.ts`, routes `mdm.tag.*`) | `namespace` |
|---|---|
| `addTag`, `findTagsByTag` | required, or `VALIDATION_ERROR` 400 |
| `removeTag` | send it always; without it there is a temporary fallback for modules already generated |
| `findTagsByEntity` | not a parameter; it lists every tag of the record |

### 5.3 Which one finds what

| question | use |
|---|---|
| which records are customers of this module? | `tags[]` on the record: the role, `<moduleId>.<Entity>` (§3). It is not a row of `mdm_tag` |
| filter or sort by name, status or subtype | a column of the index table (`"indexed": true` in the ontology) |
| who has this WhatsApp, phone or e-mail? | `ctx.mdm.entity.listByContact(value)`; it checks the record and leaves merged records out |
| who signs in with this e-mail? | `ctx.mdm.identity.findByLogin(email)` (§11) |
| which record has this code of mine? | `findTagsByTag({ entityType: 'MdmEntity', tag, namespace: 'Product.sku', module: 'organization' })`, then check the record |

### 5.4 Login

A person who signs in has one row `{ entityType: 'MdmEntity', entityId: mdmId, namespace: 'login', tag: <login e-mail>,
module: 'organization' }` (decided 11/09/2026). The JWT carries the login e-mail and the authorities `<moduleId>:<actorId>`;
the MDM carries where the person exists (`moduleTypes`) and the data of each module (`details[<moduleId>]`). An e-mail in
`contacts` is not a login: the same address can be both, and changing one keeps the other.

### 5.5 DynamoDB

Only `addTag` sends the row to the backup. `login`, `agent`, `contact` and sample rows do not go, and `removeTag` does not
remove the copy. **Do not restore the `mdmTag` table from DynamoDB:** the restore empties the table first, so every login is
lost, and removed tags come back.

## 6. Prospects and promotion

`MdmProspect` (`defs/ontology.ts:337`): transient records (`New | InProgress | PendingMerge | Promoted |
Expired | Discarded`, `ttlExpiresAt`, `promotionSource`), own index table, duplicates allowed.
`ctx.mdm.prospect.create|get|update|listByType|promoteToEntity`; promotion dedups against permanent
records (`PendingMerge` when a candidate exists) and migrates relationships.

## 7. Lookups and their cost (measured 11/09/2026)

| lookup | how it runs today | cost |
|---|---|---|
| `get` / `getMany` / `hydrateMany` by `mdmId` | index + document store | O(1) per id |
| `listByType(subtype, …)` | index table filter | indexed |
| `findByDocument(docType, docId)` | `mdmEntityIndex.findMany()` then `.find` in JS (`MdmRecordStore.ts:34`) | **full scan** |
| `listByContact(value)` | `mdm_tag` namespace `contact`, then the value is checked on the record (`mdmFacade.ts:543`) | indexed |
| `findByContact(type, value)` | loads all `ContactChannel` records and their documents, compares in JS (`MdmRecordStore.ts:47`) | **full scan** |
| `findTagsByTag(entityType, tag, module, namespace)` | `mdm_tag` indexed columns | indexed |

Pending: column index for `(docType, docId)`. Do not build a per-request path on `findByDocument` or on
`findByContact`. A phone or e-mail of the record is `listByContact` (§5.3).

## 8. Other services on the record

Comments (`mdm.comment.*`), attachments (`mdm.attachment.*`, S3-backed), audit log (every write goes through
`runMonitoredWrite` + `AuditLogService`), status history (`mdm.statusHistory.*`), number sequences
(`mdm.numberSequence.next`), key-value (`mdm.kv.get|put`). All scoped by `module` on the row.

**Audit is a platform service.** The `audit` module (`../audit/`, routes `audit.home.load`, `audit.auditLog.load`,
`audit.auditLog.details`, `audit.statusHistory.load`) reads the MDM audit log and status history filtered by module.
A client module never creates its own audit, log or history entity for master records. Whether writes to module
tables are audited by the platform is a pending platform decision, not something a module solves with an entity.

## 9. Invariants

- **A module never deletes** a master record: `inactivate` / `reactivate`. `delete` is physical and exists only for data recovery and tests.
- **One document, one record** among permanent records; dedup on create; merge keeps `mergedInto`.
- **A module writes only its namespace** (and `general` when promoted); identity and base are the
  organization's. Never store a login, a document or a contact in a module namespace.
- **Actors are not records.** A receptionist is a profile with authorities; she becomes a `Person` record
  only when the business records something about her.
- **Versioned writes** (`version`, `expectedVersion`); Postgres index is the query surface, the document
  store (`MdmDocument`, three columns) holds all fields; write modes per table in `persistence.ts`
  (`sync` for indexes, `writeBehind` + outbox for hot-backup tables).
- `ctx.organization.countryCode` is the installation/org country (env `ORGANIZATION_COUNTRY_CODE` /
  `COUNTRY_CODE`, default `US`), never derived from UI language.

## 10. File map

| what | where |
|---|---|
| catalogs (`MdmSubtype`, `RelationshipType`, statuses) and table shapes | `defs/ontology.ts` |
| **platform catalog** (layers, visibility, identity/login, roles, services with use-for/not-for, lookup costs, invariants) — data the agents read | `l4/ontology/platform.defs.ts` |
| level-1 artifact types (`Ns4Level1EntityArtifact`, `MdmPlatformCatalogArtifact`) | `defs/level1Types.ts` |
| record types (`BaseMdmDetailRecord`, `PersonDetailRecord`, …, `MdmTagRecord`, params) | `module.ts` |
| tables, indexes, write modes | `persistence.ts`, `tableNames.ts`, `../sql/001_init.sql` |
| facade (`ctx.mdm`): `MdmEntity`, `MdmProspect`, `MdmCollection`, `MdmAttachment`, `MdmIdentity`, `createMdmFacade` | `layer_3_usecases/mdmFacade.ts` |
| lookups, persistence of records and relationships | `layer_3_usecases/internal/*` |
| tags, comments, attachments, kv, sequences, status history | `layer_3_usecases/*Usecases.ts` |
| HTTP routes (`mdm.entity.*`, `mdm.prospect.*`, `mdm.relationship.*`, `mdm.tag.*`, …) | `layer_2_controllers/router.ts` |
| Postgres / DynamoDB / memory runtimes, write-behind worker, restore | `layer_1_external/**` |
| the level-1 ontology the agents read, in one file | `l4/ontology/mdm.defs.ts` (grammar in `defs/ontologyTypes.ts`, proof in `defs/mdmOntology.test.ts`) |

## 11. Identity facade

`ctx.mdm.identity` is the platform login surface. A module never looks up a person by e-mail.

| method | effect |
|---|---|
| `findByLogin(email)` | indexed `mdm_tag` lookup, `namespace='login'`, module `organization` → `mdmId` or `null`. Cached (`identity:login:<email>` → `{mdmId, name}`). |
| `setLogin(mdmId, email)` | writes that login row; refuses `MDM_LOGIN_TAKEN` if the e-mail belongs to another person; replaces the previous login of the same person (one row). Invalidates the cache. |
| `invite({ mdmId, email, moduleId, actorId })` | `setLogin` then asks collab-auth (`POST /internal/orgs/:id/invites`, API key, org role `member`) and returns `{ token, expiresAt }`. No password: accept is OAuth with the same e-mail. |

`execBff` fills `sessionContext.person: { mdmId, email, name }` and `sessionContext.actorId = mdmId` when the verified e-mail has a login row. Without a row, `person` is absent and `actorId` stays as before. Telemetry `requestMeta.userId` remains the e-mail.

Cache implementation is chosen by capability: Redis when `REDIS_URL` is set (VM), in-memory otherwise (lima). TTL default 300 s (`IDENTITY_CACHE_TTL_SECONDS`).

Type exported for l1/l2: `PlatformSessionPerson` from `l1/server/layer_2_controllers/contracts.ts`.
