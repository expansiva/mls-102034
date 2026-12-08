# Module events of the organization catalogue

The platform publishes three events. The ids come from `l4/ontology/platform.defs.ts` (`events` whose `on` starts with `MdmEntity.`):

| ref | when |
| --- | --- |
| `organization.mdmCreated` | `MdmEntity.create`, except when the result is `alreadyExists` |
| `organization.mdmUpdated` | `MdmEntity.update`. `attachRole` ends in `update`, so it publishes this too. `reactivate` publishes this as well: the catalogue has no event of its own for that half |
| `organization.mdmInactivated` | `MdmEntity.inactivate` |

The payload is `{ mdmId, version, status, tags }`, read from the write result. It has no `details`: a module namespace must not reach another module. The consumer reads the entity through the facade, with its own visibility. `actor` and `requestId` come from the request context, the same way a module event carries them.

Only the platform publishes these. `publishModuleEvent` with `module: 'organization'` answers `forbidden`.

A write made while an organization event is being delivered (technical actor `module:organization`) does not publish. The log line is `[events] organization echo suppressed ref=… mdmId=…`. A failed write publishes nothing: the queue insert runs in the same transaction as the write. A prospect write does not publish.

A module receives one with `inbound.from: 'organization'` and a route marked `consumes: 'organization.<eventId>'`. An inbound event that is not in the catalogue is left out, with the usual `nobody publishes` warning.
