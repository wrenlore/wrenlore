# Collections v1 architecture decision

Status: accepted for implementation on `feat/collections-v1-20261201`

## Product boundary

Collections adds structured, typed records to WrenLore without creating a second document system. A Collection and every record remain ordinary WrenLore pages. The first release is intentionally bounded to a saved Table view, page-backed records, scalar fields, permission-first queries, explicit conflicts and portable exports.

The first release does not include mobile-specific work, offline operation, client sync, plugins, linked views, relations, formulas, rollups, automations, forms, multi-value fields or non-table layouts.

## Identity and page lifecycle

- `pages.kind` is `document`, `collection` or `collection_record`; existing rows are `document`.
- A Collection is always created as a new page. Existing pages are not converted in place.
- Record identity is the existing page ID. A record belongs to exactly one source Collection in v1.
- A record page is created beneath the Collection page, inherits its workspace/space context and remains directly readable as a page.
- Collection-record pages are omitted from ordinary sidebar children, while direct reads, history, comments, attachments and permission traversal continue to work.
- Generic moves that would change a Collection or record workspace/space are refused. Collection archive/detach uses explicit lifecycle operations.

## Structured storage

Structured state is PostgreSQL state, separate from ProseMirror/Yjs:

- `collections` anchors schema revision and lifecycle to a Collection page.
- `collection_records` owns source membership, position and the shared title revision.
- `collection_properties` owns immutable field IDs and types.
- `collection_property_options` owns stable Select/Status choices.
- `collection_values` stores one typed scalar cell with its own revision.
- `collection_views` stores a versioned, validated saved Table definition.
- `collection_events` is append-only structured history and attribution.

Title is a reserved virtual field backed by `pages.title`; it is never a property row. All title-writing paths call one transaction that updates the page title and increments the membership title revision.

## Scalar contract

Supported fields are Text, Number, Select, Status, Date and one Person. Property IDs and types are immutable. Visible names may change without rewriting references.

Each cell is one of:

1. absent: never written, implicit revision `0`;
2. set: exactly one matching typed column is populated;
3. cleared: a retained row with `is_set=false`, no typed payload and a positive revision.

Writes use compare-and-swap. A stale expected revision returns an explicit `409` containing the authoritative cell and attempted value. Set, change and clear each advance the revision monotonically. A clear must never recreate revision `0`.

Numbers cross the API as decimal strings. Dates are calendar-date strings (`YYYY-MM-DD`). Empty Text, cleared Text and never-written Text remain distinct. Person is a single current workspace user.

## Views and renderer boundary

Every Collection starts with one saved Table view. A view has a stable ID, revision and explicit definition format version. Field references are tagged:

- `{ "kind": "title" }`
- `{ "kind": "property", "propertyId": "..." }`

Definitions support ordered visible columns, widths, flat-AND filters, at most three sorts, one Select/Status group and bounded page size. Unknown newer versions fail visibly. Supported older versions have deterministic migrations. Unknown namespaced extension data round-trips but receives no core semantics.

Renderers receive an immutable, permission-filtered query result. They cannot query Collection storage or broaden results independently.

## Permission-first query pipeline

The eligible-page relation is applied before value filters, sorting, grouping, counts, cursors and limits. Collection edit access never overrides a more restrictive record-page decision. Revocation replaces the active result snapshot and invalidates record, count and search state.

Cursors bind the Collection, schema revision, view revision and sort definition. They serialize the complete tuple for every sort (null bucket plus normalized typed value) and the record page ID tie-breaker. Stale cursors fail cleanly.

## Interaction contract

The table uses server windows and DOM virtualization together. The v1 query engine has an explicit capacity boundary of 25,000 authorized active records and 1,000,000 populated cells per Collection query; it rejects larger materializations instead of allowing unbounded server memory growth. It exposes semantic grid, row, column-header, row-index, column-index and selected state. Focus, selection and edit mode are coherent but distinct. Keyboard commit/cancel/navigation, touch editing, scroll gestures and viewport-safe popovers are acceptance requirements. Personal focus, selection, scroll and collapsed groups remain local transient state.

## Events, history and portability

Committed mutations append a Collection event with actor, agent, before/after state and revisions. Realtime messages publish only after commit to authorized subscribers; no generic global broadcast is allowed.

Canonical export contains pages, schema, stable IDs, values including clears/revisions, saved definitions and a format manifest. CSV is a deliberately lossy interoperability view. Import stages raw source and type classification, previews losses and refuses commit when the observed schema revision has changed.

## Feature gate and deferrals

`collections.enabled` defaults to false. When false, no Collection navigation or routes appear and no Collection writes occur. Existing editor, page, search, import/export and MCP behaviour is unchanged.

Deferred capabilities require a new architecture decision; they must not be smuggled into this schema through arrays, arbitrary JSON values, formulas in the browser or renderer-owned queries.
