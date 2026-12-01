# Collections v1 implementation and acceptance plan

Started: 2026-12-01

Base: `12bd6ac4deb82fad8851db69aeab5947b4a19d68`

The implementation was developed in reviewable checkpoints against disposable PostgreSQL and Redis services. Public release requires the same build, migration, permission, concurrency, interchange and browser gates recorded below.

## Implementation result

Status: release candidate implemented and verified. The product remains dark by default through a workspace-scoped `collections.enabled` setting; enabling it is an explicit workspace-owner decision.

The built v1 follows the frozen contract:

- Collections and records are page-backed. A Collection owns schema, views and structured events; every record retains its normal page body, comments, attachments and history.
- Typed values use one row per record/property with explicit absent, set and cleared states plus cell-local compare-and-swap revisions.
- The virtual Title field writes the shared page title and a separate title revision in one transaction.
- Query authorization is applied before filtering, sorting, grouping, totals and cursors. Cursors bind the Collection, schema revision, view revision, sort contract and complete last-row tuple.
- Table is a semantic, windowed grid. Saved views own visible columns, their order, 80–800 px widths, flat-AND filters, up to three sorts, one Select/Status group and one optional summary per field.
- Columns resize and reorder directly. Header clicks cycle ascending, descending and unsorted; right-click opens the summary menu. A new property is added to the active view atomically with the schema change.
- Summaries follow the validated field-type contract: Empty, Filled and Unique for every field; Sum, Average, Minimum, Maximum, Median, Range and Standard deviation for Number; Earliest, Latest and Range for Date. They are calculated after authorization and filtering over the full result, never merely the visible page.
- Structured writes append immutable Collection events, audit activity and page-scoped invalidation. Agent writes share the same transactions and revision rules, preserve request-key idempotency and carry agent attribution.
- CSV interchange is deliberately lossy and always reports the loss. Canonical archives retain physical IDs, Collection and record page bodies, schema, views, values, explicit clears and revisions; preview validates typed storage and references before commit.
- Structured record text is folded into the existing permission-aware page search projection. Records remain normal editable pages rather than a second document model.

## Slice 0: contracts and migration skeleton

- Freeze the architecture contract in the repository.
- Add `pages.kind`, Collections tables, constraints and typed indexes.
- Regenerate Kysely types.
- Add validated API/view/query/result types.
- Add empty server/client feature boundaries and `collections.enabled=false`.
- Add deterministic 5-record and 10,000-record fixture generation.

Acceptance: migration up/down on clean and production-shaped schemas; all old pages read as documents; malformed typed rows, clears and field references are rejected; unsupported view versions fail visibly; the disabled product is unchanged.

## Slice 1: complete server vertical

- Create/read/archive a Collection transactionally.
- Create a page-backed record without orphan rows.
- Add/rename/archive fields and manage options.
- Set/clear all scalar types using expected revisions.
- Update the virtual Title through its shared transaction.
- Query only authorized records through a stable cursor.
- Append structured history, audit and post-commit invalidation events.

Acceptance: permission exclusion happens before result/count/cursor; stale writes return useful conflicts; set-clear-set is monotonic; independent cells do not conflict; normal page operations still work for records.

## Slice 2: useful Table product surface

- Collection route, default Table and record property header.
- Virtualized semantic grid and typed editors.
- Add-record flow, record opening and schema/option configuration.
- Optimistic pending state followed by authoritative reconciliation.
- Inline conflict resolution and explicit empty/unavailable/error states.

Acceptance: keyboard-only and touch operation; accessible grid semantics; no unreachable narrow-viewport popovers; decimals/dates round-trip; comments, attachments, history and page body remain intact; 10,000 rows keep a bounded DOM window.

## Slice 3: saved queries and realtime

- Versioned saved views, visible columns, direct column reorder and drag resizing.
- Three-state header sorting, flat-AND filters, at most three sorts and one Select/Status group.
- Per-view, permission-safe full-result column summaries.
- Complete revision-bound cursor tuples.
- View compare-and-swap and deterministic format migrations.
- Permission-aware invalidation and immediate revocation replacement.

Acceptance: denied records cannot affect names, totals, empty state or pagination; renderers cannot issue storage queries; membership changes move rows correctly; stale cursors and concurrent view writes fail explicitly.

## Slice 4: history and interchange

- Structured history UI/API and restore-safe event reads.
- CSV preview/import/export with an explicit loss report.
- Canonical round-trip archive and schema-revision-gated import commit.
- Permission-aware search indexing and MCP parity for supported operations.

Acceptance: canonical export/import preserves IDs, Collection and record page bodies, schema, views, values, clears and revisions; UI/API/MCP/export use the same semantics; revocation removes search leakage; invalid source values remain in staging rather than live typed storage.

## Slice 5: release-candidate validation

Run and retain evidence for:

- existing server/client regression suites and production builds;
- migration up/down and database-constraint probes;
- authorization, revocation and no-broader-count/cursor tests;
- scalar and view concurrency conflicts;
- keyboard, touch, assistive-technology and narrow-viewport interaction;
- deterministic 10,000-record query/scroll/edit/invalidation exercises;
- canonical round-trip and CSV loss reporting;
- feature-off behaviour and clean first run.

Fix every discovered blocker, rerun the affected layer plus regression gates and record the verified head. Release evidence includes the commands, observed results and known non-blocking limitations.

## Release-candidate evidence

Evidence was collected in an isolated worktree against disposable PostgreSQL and Redis services. Hosted checks must run again on the exact pull-request head before merge.

| Gate                     | Observed result                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server regression        | 44 suites passed, 2 opt-in suites skipped; 326 tests passed, 14 skipped                                                                                                                                                                                                                                             |
| Production builds        | Server Nest build passed; client TypeScript + Vite build passed on Node 22.23.4                                                                                                                                                                                                                                     |
| Migration                | Full clean migration passed; Collections down migration passed; reapply passed; production-shaped document backfill and constraints passed                                                                                                                                                                          |
| Real PostgreSQL vertical | CRUD, all six scalar types, clear semantics, authorization, full-result summaries, stale cursors, archive/restore, CSV and canonical round trips passed                                                                                                                                                             |
| Concurrency              | Independent-cell writes both committed; same-cell and same-view races produced one winner and one explicit conflict                                                                                                                                                                                                 |
| Agent/MCP                | Feature gating, revision/idempotency schemas, atomic rollback, shared-transaction writes and agent-attributed events passed                                                                                                                                                                                         |
| 10,000-record run        | 10,004 total records; 100-row permission-aware query with a full-result summary measured 255 ms; edit and invalidation passed                                                                                                                                                                                       |
| Browser behaviour        | Clean setup, feature gate, property auto-visibility, drag resize/reorder, three-state header sorting, full-result Sum, typed edit, Enter/Escape, revision-safe record-page title edit, permission-filtered history, CSV preview/commit, bounded 10k scroll, 390 px viewport and touch tap/scroll passed in Chromium |
| Feature-off              | Fresh database exposed no Collections creation surface until the owner enabled the setting; guarded server/MCP paths remained unavailable; existing Collection navigation disappeared while disabled and returned after re-enabling                                                                                 |

Retained commands:

```bash
pnpm --filter server build
pnpm --filter client build
pnpm --filter server test --runInBand
COLLECTION_INTEGRATION_DB=postgresql://... pnpm --filter server test --runInBand src/core/collection/collection.integration.spec.ts
COLLECTIONS_RC_URL=http://127.0.0.1:3051 \
COLLECTIONS_RC_DATABASE_URL=postgresql://... \
COLLECTIONS_RC_EMAIL=collections@example.test \
COLLECTIONS_RC_PASSWORD=... \
node scripts/collections-ui.cjs
```

The browser script wrote reviewed desktop and narrow-viewport screenshots. It also checked for browser exceptions and HTTP 5xx responses.

## Acceptance-feedback refinement

The first hands-on acceptance pass confirmed the object model but exposed unnecessary view-dialog work. The follow-up therefore removed numeric width and sort editors from that dialog, made widths and ordering direct mouse operations, moved sort cycling to the header, made property creation immediately visible in the active view, and added Obsidian-style summaries. Filters, visible-column selection and grouping remain in View because they are genuine view configuration. Rows remain records rather than spreadsheet rows: there is deliberately no Excel-style drag fill, manual row-height drag or row reordering.

The browser acceptance script now exercises the complete interaction contract, including persistence across authoritative view refreshes. The 10,002-record desktop and narrow screenshots were reviewed; the summary bar remains aligned with horizontal scrolling and the table retains a bounded DOM window.

The second hands-on acceptance pass found two final interaction defects. The summary menu target also reacted to ordinary header clicks, and clear-value controls stayed visible after editing. The header target is now context-menu-only while the footer remains clickable; clear controls appear only on cell hover or keyboard/cell focus and Escape hides them by leaving edit focus. The complete desktop/narrow/touch browser pack passed again with zero browser exceptions or HTTP 5xx responses. A separate human-style pass then created and persisted a grouped view, edited and reloaded a record page body, restored an individually archived record from Trash, and archived/restored the whole Collection with its active record subtree. A two-client browser pass additionally proved realtime Collection create/archive tree synchronization, local archive removal, hidden generic structured-page move/trash actions, and live record-title cache refresh without reload. Canonical UI import was then proven to add its Collection to both open clients without a reload, and a websocket-isolated title-conflict pass proved that recovery fetches the authoritative record revision before the next write. A focused generic-record Trash pass proved that restoring a record refreshes Trash without inserting or broadcasting that record into the page tree. The final feature-boundary pass proved that Collection record titles and bodies become read-only while Collections is disabled, including the collaboration authentication path, and become editable again after re-enabling. The same live-browser pass proved that both soft and permanent generic deletion reject an ordinary document subtree containing an active or already archived Collection.

## Defects found and closed during validation

- Isolated ordinary header sorting from the right-click summary menu.
- Made clear-value controls contextual to hover/focus instead of permanently visible.
- Replaced pixel-number width inputs with direct 80–800 px drag resizing.
- Replaced the View sort editor with three-state header sorting and added draggable column reordering.
- Made property creation update the active view atomically, removing the follow-up visibility step.
- Added per-view, permission-first summaries over the complete filtered result rather than the current page.
- Corrected the structured-search trigger to write the repository's real `pages.tsv` column.
- Corrected an authorization alias mismatch in full-Collection export.
- Prevented Escape from accidentally committing the stale pre-cancel Title or scalar value.
- Moved the Collection toolbar below the fixed page header; the original controls were visible but physically unclickable.
- Reworked the 10,000-row canvas into incremental windowed scrolling, preventing blank jumps and a burst of hundreds of sequential page requests.
- Put the header and rows in one two-axis scroller so narrow views keep aligned columns instead of clipping the body.
- Moved MCP record/value mutations into the request-key transaction and added agent attribution to structured events.
- Rejected malformed canonical typed values during staging and normalized canonical dates to stable `YYYY-MM-DD` values.
- Hid Collection MCP tools during discovery as well as execution while the workspace feature is disabled.
- Scoped Collection enablement to the authenticated workspace, preventing one workspace owner from changing another workspace's feature state.
- Filtered structured history through the same record-page authorization predicate used by Collection queries.
- Routed generic trash restores for Collection pages and records through atomic structured lifecycle updates and events.
- Added compare-and-swap protection to record-page header title edits so they cannot overwrite a newer Table title.
- Serialized record archive and restore state checks so concurrent lifecycle requests produce one commit and one explicit rejection.
- Included page kind in sidebar projections so Collection nodes retain their Collection-specific actions.
- Rejected value and title writes against archived records inside the same record-then-page lock order used by archive and restore.
- Preserved the Collection page body and text projection in canonical archive round trips.
- Removed the obsolete global feature-setting seed and made migration rollback clear workspace-scoped Collection settings.
- Archived and restored the active Collection page subtree atomically while preserving records that were already individually archived.
- Rejected canonical Person references to deleted or deactivated workspace users.
- Preserved the required semantic group when Status options are updated.
- Kept a dirty title edit bound to its original compare-and-swap revision so a background refetch cannot authorize an overwrite; conflicts reconcile to the latest server title.
- Calculated Number summaries with exact decimals and returned a string when a JSON number could not preserve the result.
- Restored the Collection page and every record archived in the same operation through the generic Trash restore path while preserving independently archived records.
- Treated null view creation defaults as empty cells instead of invalid writes.
- Rejected canonical records without a page or slug and validated Collection/record text projections before staging.
- Invalidated Collection metadata by its page-keyed cache prefix and refreshed structured events after every write.
- Blocked cross-space move and duplication of any document subtree containing structured Collection pages, preserving the page-backed ownership invariant.
- Rejected generic page edits to archived Collection records instead of allowing an alternate write path around the structured lifecycle guard.
- Hid Collection and record nodes from the workspace tree while Collections is disabled, including workspaces that already contain them.
- Rejected Status-only semantic groups on Select options during canonical import staging.
- Rejected property creation that would push an auto-visible Table view beyond its 100-column contract, with the whole transaction rolled back.
- Invalidated both ID- and slug-keyed record page caches when a structured title event arrives.
- Broadcast Collection creation and archive tree events, while updating the initiating client's sidebar immediately.
- Hid generic page move and trash actions on structured Collection and record pages where those operations are intentionally rejected.
- Emitted structured invalidation after direct Collection restore.
- Validated canonical Collection and record page bodies as ProseMirror JSON before staging an import.
- Added canonical UI imports to the initiating and connected clients' sidebars immediately.
- Recovered record-title conflicts from the authoritative Collection record revision, independent of realtime delivery.
- Revalidated canonical Person references inside the commit transaction so deactivation between preview and commit cannot admit an inactive user.
- Made zero-property Collections with records queryable and canonically exportable without generating empty SQL IN clauses.
- Kept permanently deleted record events out of Collection-level history after the page foreign key is cleared.
- Validated view creation defaults against owned live properties, scalar types and live option/Person references inside the update transaction.
- Restored the complete recursively nested Collection subtree through the generic Trash path rather than only direct children.
- Preserved page kind when a restored Collection is reinserted into the local tree, retaining its Collection-specific action boundary.
- Included individually archived records and their lifecycle state in canonical archives and restored that state on import.
- Rechecked the expected schema revision after locking an archived Collection, rejecting stale restore races.
- Keyed Collection feature-status caching by workspace so workspace switching cannot reuse another workspace's enablement state.
- Applied the workspace Collection feature gate to generic structured-page edits as well as dedicated Collection routes.
- Kept restored Collection records out of local and broadcast page trees while still refreshing Trash state.
- Bounded v1 query materialization to 25,000 authorized active records and 1,000,000 populated cells, with an explicit capacity error above either limit.
- Required a joined live record page as well as a non-null record reference before exposing record-scoped history.
- Neutralized spreadsheet-formula prefixes during CSV export and disclosed the protective apostrophe in the loss report.
- Rejected canonical archives without an active view and preserved archived view lifecycle state on import.
- Normalized exact decimal representations before calculating Number Unique summaries.
- Forced Collection collaboration connections read-only while the workspace feature is disabled and applied the record revision gate to both title and body editors.
- Rejected generic soft and permanent deletion of any ordinary document subtree containing active or archived structured pages.

The final migration gate also re-proved a clean latest migration, Collections rollback and Collections reapply on a fresh PostgreSQL database; the reviewed table-drop ordering was already dependency-safe and required no code change.

## Release boundary

This release candidate intentionally contains no offline mode, mobile-specific product, sync engine or plugin system. CSV cannot preserve IDs, clears, revisions, views or page bodies; the UI says so before commit. Canonical restore preserves IDs and therefore refuses an import when those IDs already exist. Person values in a canonical archive must resolve to active users in the target workspace.

Acceptance must run from the exact published candidate head. Fixes require a new verified head and a repeat of the affected gates before release.
