# Collections v1 implementation and acceptance plan

Started: 2026-12-01

Base: `12bd6ac4deb82fad8851db69aeab5947b4a19d68`

Branch: `feat/collections-v1-20261201`

Worktree: `/data-ssd1/github/wrenlore-worktrees/collections-v1`

The branch is pushed in reviewable checkpoints. It must not be merged to `master` before Leo completes acceptance testing and explicitly approves the merge.

## Implementation result

Status: release candidate implemented and verified on the feature branch. The product remains dark by default through `collections.enabled=false`; no live WrenLore deployment or `master` merge has been performed.

The built v1 follows the frozen contract:

- Collections and records are page-backed. A Collection owns schema, views and structured events; every record retains its normal page body, comments, attachments and history.
- Typed values use one row per record/property with explicit absent, set and cleared states plus cell-local compare-and-swap revisions.
- The virtual Title field writes the shared page title and a separate title revision in one transaction.
- Query authorization is applied before filtering, sorting, grouping, totals and cursors. Cursors bind the Collection, schema revision, view revision, sort contract and complete last-row tuple.
- Table is a semantic, windowed grid. Saved views own visible columns, 80–800 px widths, flat-AND filters, up to three sorts and one Select/Status group.
- Structured writes append immutable Collection events, audit activity and page-scoped invalidation. Agent writes share the same transactions and revision rules, preserve request-key idempotency and carry agent attribution.
- CSV interchange is deliberately lossy and always reports the loss. Canonical archives retain physical IDs, schema, views, values, explicit clears and revisions; preview validates typed storage and references before commit.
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

- Versioned saved views, visible columns and widths.
- Flat-AND filters, at most three sorts and one Select/Status group.
- Complete revision-bound cursor tuples.
- View compare-and-swap and deterministic format migrations.
- Permission-aware invalidation and immediate revocation replacement.

Acceptance: denied records cannot affect names, totals, empty state or pagination; renderers cannot issue storage queries; membership changes move rows correctly; stale cursors and concurrent view writes fail explicitly.

## Slice 4: history and interchange

- Structured history UI/API and restore-safe event reads.
- CSV preview/import/export with an explicit loss report.
- Canonical round-trip archive and schema-revision-gated import commit.
- Permission-aware search indexing and MCP parity for supported operations.

Acceptance: canonical export/import preserves IDs, schema, views, values, clears and revisions; UI/API/MCP/export use the same semantics; revocation removes search leakage; invalid source values remain in staging rather than live typed storage.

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

Fix every discovered blocker on the feature branch, rerun the affected layer plus regression gates and push the verified head. Handoff includes the branch/head, commands, observed results, known non-blocking limitations and exact test route. Merge remains a separate, explicit decision after Leo tests.

## Release-candidate evidence

Evidence was collected on Kobe against the isolated worktree and disposable PostgreSQL/Redis containers. The verified implementation checkpoint is `a2d6010`; the final documentation commit is expected to be newer while containing no product-code change.

| Gate | Observed result |
| --- | --- |
| Server regression | 42 suites passed, 2 opt-in suites skipped; 310 tests passed, 14 skipped |
| Production builds | Server Nest build passed; client TypeScript + Vite build passed on Node 22.23.4 |
| Migration | Full clean migration passed; Collections down migration passed; reapply passed; production-shaped document backfill and constraints passed |
| Real PostgreSQL vertical | CRUD, all six scalar types, clear semantics, authorization, stale cursors, archive/restore, CSV and canonical round trips passed |
| Concurrency | Independent-cell writes both committed; same-cell and same-view races produced one winner and one explicit conflict |
| Agent/MCP | Feature gating, revision/idempotency schemas, atomic rollback, shared-transaction writes and agent-attributed events passed |
| 10,000-record run | 10,004 total records; 100-row permission-aware query measured 224 ms; edit and invalidation passed |
| Browser behaviour | Clean setup, feature gate, create, saved width, typed edit, Enter/Escape, record page, history, CSV preview/commit, bounded 10k scroll and 390 px viewport passed in Chromium |
| Feature-off | Fresh database exposed no Collections creation surface until the owner enabled the setting; guarded server/MCP paths remained unavailable |

Retained commands:

```bash
pnpm --filter server build
pnpm --filter client build
pnpm --filter server test --runInBand
COLLECTION_INTEGRATION_DB=postgresql://... pnpm --filter server test --runInBand src/core/collection/collection.integration.spec.ts
COLLECTIONS_RC_URL=http://127.0.0.1:3051 \
COLLECTIONS_RC_DATABASE_URL=postgresql://... \
node scripts/collections-ui.cjs
```

The browser script wrote reviewed desktop and narrow-viewport screenshots. It also checked for browser exceptions and HTTP 5xx responses.

## Defects found and closed during validation

- Corrected the structured-search trigger to write the repository's real `pages.tsv` column.
- Corrected an authorization alias mismatch in full-Collection export.
- Prevented Escape from accidentally committing the stale pre-cancel Title or scalar value.
- Moved the Collection toolbar below the fixed page header; the original controls were visible but physically unclickable.
- Reworked the 10,000-row canvas into incremental windowed scrolling, preventing blank jumps and a burst of hundreds of sequential page requests.
- Put the header and rows in one two-axis scroller so narrow views keep aligned columns instead of clipping the body.
- Moved MCP record/value mutations into the request-key transaction and added agent attribution to structured events.
- Rejected malformed canonical typed values during staging and normalized canonical dates to stable `YYYY-MM-DD` values.

## Product boundary for Leo's acceptance pass

This release candidate intentionally contains no offline mode, mobile-specific product, sync engine or plugin system. CSV cannot preserve IDs, clears, revisions, views or page bodies; the UI says so before commit. Canonical restore preserves IDs and therefore refuses an import when those IDs already exist. Person values in a canonical archive must resolve to active users in the target workspace.

Leo's acceptance target is branch `feat/collections-v1-20261201` in `/data-ssd1/github/wrenlore-worktrees/collections-v1`. Acceptance should be performed from the pushed branch head. Any fixes from that pass stay on this branch. Merging `master` remains explicitly out of scope until Leo approves it.
