# Collections v1 implementation and acceptance plan

Started: 2026-12-01

Base: `12bd6ac4deb82fad8851db69aeab5947b4a19d68`

Branch: `feat/collections-v1-20261201`

Worktree: `/data-ssd1/github/wrenlore-worktrees/collections-v1`

The branch is pushed in reviewable checkpoints. It must not be merged to `master` before Leo completes acceptance testing and explicitly approves the merge.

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
