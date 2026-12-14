# Changelog

Before 1.0, WrenLore starts a new release line (such as `0.2.x` to `0.3.x`) for a substantial new product capability. Improvements to existing features, security updates and fixes increment the last number.

## v0.2.1 - 2026-12-14

### Self-service spaces

- Owners and admins can enable **Settings → General → Allow members to create spaces**. Members can then create a private space for each project or team, regardless of how they sign in. The creator gets Full access to that space and can share it with people or groups. General stays unchanged.
- Members with permission can also let an agent create spaces. Opt in on a new read/write connection scoped to **All spaces I can access**. The MCP `create_space` tool returns the new space’s URL and ID.
- The General page aligns both switches with the controls on the Security page, including on narrow screens.

### Group access

- The member picker keeps **User** or **Group** visible after selection, alongside the email address or group size. The member list uses the same distinction when names match.
- Fixed search results that could hide groups and a stale selection that could survive closing the picker. Added authenticated checks that group members retain access after a direct grant is removed.

### Collections

- Archiving a property now checks saved views for new-record defaults, including hidden fields. The dialog identifies the dependency. Clear the default in view settings, then archive the field from the Property menu without unhiding it.
- Coordinated concurrent view saves, property changes and cell edits to protect saved views and avoid conflicting lock orders. Clients can supply an expected schema revision to detect stale saves.

### Security and upgrades

- Updated 12 dependencies to address 26 Dependabot alerts. See the [dependency maintenance notes](docs/security/dependencies-2026-12-14.md) for versions and compatibility details.
- Back up PostgreSQL and file storage before upgrading. From v0.2.0, startup adds `api_keys.can_create_spaces` with a default of false. Existing tokens keep their permissions. Member space creation defaults to off. Disabling it later preserves existing spaces and access.

## v0.2.0 - 2026-12-01

### Collections
- Add page-backed Collections with typed Text, Number, Select, Status, Date and single-Person properties, structured revision checks and a focused Table surface.
- Add direct column resizing and reordering, three-state header sorting, filtered and grouped views, per-column and per-group summaries, locale-formatted numbers and virtualized rendering for large result sets.
- Add previewed CSV import with an explicit loss report, round-trippable canonical archives, structured history and permission-filtered search projection.

### Agent and access contracts
- Expose Collection inspection, permission-aware queries and revision-safe structured writes through scoped MCP connections. UI, API, MCP and export use the same authorized result contract.
- Apply authorization before filtering, sorting, grouping, pagination and aggregation. A saved view is a presentation rule, never a permission boundary.
- Keep ordinary WrenLore pages as the record identity while storing typed scalar values and their revisions outside collaborative document content.

### Public demo and validation
- Include the opt-in public demo mode introduced after v0.1.13. It shows shared demo credentials, disables recovery/social-login distractions and rejects uploads without changing normal deployments.
- The release candidate passed 311 server tests, production client/server builds, migration rollback/reapply, a real PostgreSQL vertical at 10,004 records, and desktop, narrow-screen and touch Chromium acceptance at 10,003 records.

### Upgrade notes
- Startup applies additive Collection tables and indexes. Existing pages, files and deployment volumes remain in place; back up first and do not remove volumes.
- Collections starts disabled on existing workspaces. A workspace owner can enable it under **Settings → General**, then create a Collection from the space sidebar.
- Table is the deliberate first layout. Relations, formulas, rollups, forms, automations, extra layouts and offline sync are not part of this release.
- WrenLore remains Docmost-derived AGPL-3.0 software. Collections is original WrenLore work under the documented clean-cut provenance policy.

## v0.1.13 - 2026-11-25

### Frictionless self-hosting
- Add the guarded one-command Docker installer with generated secrets, isolated Compose projects, collision detection and safe reruns that preserve secrets while applying explicit version, port and URL changes (#168).
- Add an agent-assisted installation guide plus verified backup, upgrade and clean-restore operations with ShellCheck and CI coverage (#175, #176).
- Put a direct **New page** action on the empty first-run home screen so a newly created workspace no longer leaves the user hunting through a space before they can write their first page.

### Release distribution
- Publish the same release tags to public GHCR and Docker Hub, automatically triggered by stable `vX.Y.Z` tags with a manual recovery route (#169–#174).
- Build and verify both `linux/amd64` and `linux/arm64` manifests in both registries, including a native Apple Silicon runtime proof (#178).

### Validation and upgrade notes
- Installer regression coverage includes fresh installs, project collisions, rerun configuration changes and secret preservation. The deployment lifecycle was exercised through a real upgrade, backup, volume removal and clean restore.
- The release pipeline verifies both architectures in both registries after publication. Native ARM64 and public-image installs reached healthy PostgreSQL, Redis and WrenLore services.
- Existing deployments can update with the installer or Docker Compose while preserving the database and storage volumes. Back up first; do not remove volumes. See [operations](docs/OPERATIONS.md).
- WrenLore remains Docmost-derived AGPL-3.0 software. These additions retain the documented clean-cut provenance policy.

## v0.1.12 - 2026-11-23

### GitHub and Google social login
- Add GitHub OAuth and Google OpenID Connect login, with independent client credentials, enablement and new-user signup controls in **Settings > Security**. Both providers start disabled (#165).
- Identify linked accounts by stable provider IDs. Existing members connect identities under **Account settings > Connected accounts** after recent authentication; matching email addresses never silently link accounts.
- Trust provider-verified email for permitted new-user registration without sending a second verification email. Preserve workspace signup, invitation and email-domain restrictions, account status checks, MFA and enforced enterprise SAML.
- Protect authorization attempts with single-use browser-bound state and PKCE S256. Validate Google identity-token signatures and claims; encrypt client secrets at rest and redact them from responses and audit records.
- Record provider configuration, account-link and authentication events with the correct human actor. Disabling a provider also rejects callbacks from attempts already in progress.

### Documentation and discovery
- Add [provider setup and authentication notes](docs/SOCIAL_LOGIN_SETUP.md), including callback URLs, account linking, MFA and regression commands.
- Publish self-hosted connection metadata in the official MCP Registry and surface it in the product README and MCP setup guide (#162, #164).
- Refresh the README with the product overview and screenshots (#163).

### Validation
- GitHub login passed live user acceptance testing on the deployed build. Google has automated coverage with mocked provider endpoints and signed test tokens; a live Google account round-trip remains unverified.
- The reviewed implementation passed 298 server tests, 13 PostgreSQL/Redis integration tests, production builds, Chromium social-login/MFA checks, and Chromium/WebKit history regressions. PR checks for social authentication, MCP, page history and DCO passed.
- The additive migration applied successfully to the existing deployment, with its content and storage preserved. HTTPS login, application health and the collaboration WebSocket passed deployment smoke checks.

### Upgrade notes
- Rebuild/recreate the application using the existing configuration, database and storage volumes. Startup adds two unique indexes for workspace social providers and external identities; do not reset the database or remove volumes.
- Register each provider's exact HTTPS callback URL, configure its client credentials, and enable it explicitly. **Allow new sign-ups** is separate and defaults to off. Existing users connect their identity before using social login.
- WrenLore remains Docmost-derived AGPL-3.0 software. These additions retain the documented clean-cut provenance policy.

## v0.1.11 - 2026-11-21

### Page history
- Persist pending snapshots with page edits, so restarts or failures in notification/indexing queues cannot silently discard history work. Failed snapshots remain queued and retry automatically (#159).
- Capture title-only and icon edits, retain icon/cover metadata in agent snapshots, and order versions by capture time, including versions created by agents (#159).
- Keep history controls visible on short and narrow screens. Refresh the open version list, explain pending/retrying snapshots, and identify title, metadata and formatting-only changes (#159).
- Fix change navigation inside tables and other positioned content (#159).
- Fix the page-loading crash caused by editing placeholders when viewing snapshots containing empty paragraphs (#160, fixes #158).
- Add a [page-history user guide](docs/user-guide/page-history.md) covering snapshot timing, local timestamps, navigation and restoration.

### Agent connections and interface
- Make Copy token and Copy config work on HTTP deployments where supported clipboard fallback is available. Report copying failures without falsely showing success (#154, fixes #148).
- Attribute manual agent-token management to the human actor; reserve **User, via Agent** for actions performed through an agent token (#157, fixes #149).
- Align Agent connections, AI settings and audit-log typography, spacing and reusable components with the rest of WrenLore (#156, fixes #150).

### Validation
- Client type checks, production builds, 228 server tests, 35 editor tests, history persistence/concurrency regressions and MCP integration checks passed during the included changes.
- Chromium and WebKit checks cover clipboard success/failure, small-screen controls, history refresh, formatting notices, change navigation and the full-editor rendering regression.
- The history-loading regression reproduces the failure before the fix and passes afterwards with synthetic content. The two reported pages also rendered successfully with the fix in local verification and user acceptance testing.
- Included fixes were deployed and accepted on the maintainer's instance with the existing database and storage preserved.

### Upgrade notes and known follow-ups
- Rebuild/recreate the application while reusing the existing database and storage volumes. Startup applies an additive migration for pending history work and two indexes; do not reset the database or remove its volumes.
- Browser edits still group into snapshots, usually within five minutes on established pages and one minute on newly created pages. This release does not reconstruct historical versions that were never captured. See the [history operations notes](docs/page-history.md).
- Audit-log coverage remains incomplete (#151), including browser title/content edits. The draft audit expansion (#155) is not included; correcting actor attribution does not close the coverage gaps.
- WrenLore remains Docmost-derived AGPL-3.0 software. These fixes retain the documented clean-cut provenance policy.

## v0.1.10 - 2026-11-21

### MCP agent connections
- Add a Streamable HTTP MCP endpoint at `/mcp`, with user-owned tokens and **User, via Agent** attribution (#147).
- Support browsing spaces/pages, search, reading, page creation and direct content editing, comments and history. Tokens can be read-only or read/write, with optional selected-space restrictions; the user's live permissions remain authoritative.
- Apply edits to the active collaborative document with revision conflict detection, persistence acknowledgement and idempotent retries. Preserve untouched rich content and human title changes.
- Add workspace enablement, account-level token creation/revocation, expiry, and once-only token display. OpenCode and OpenClaw connection examples are in [MCP setup](docs/MCP.md).

### Security and dependencies
- Resolve the 11 Dependabot alerts recorded for follow-redirects, Glob, fast-xml-parser, @hono/node-server, Hono and Minimatch. The updated lockfile reports zero known vulnerabilities in the complete pnpm audit (#152).
- Align every GitHub workflow on reviewed, immutable action revisions, incorporating the changes proposed in #105, #106 and #110.
- Keep the standalone NestJS 12 adapter update (#103) separate: it requires a coordinated upgrade of core/common. See [dependency maintenance](docs/security/dependencies-2026-11-21.md).

### Validation
- Frozen installation and production builds passed on Node 24 with pnpm 10.4.0.
- All 221 server tests, 31 editor tests and 4 document/queue tests passed with the updated dependencies.
- The MCP integration suite passed with separate HTTP and live-document processes sharing disposable PostgreSQL/Redis, including permission changes, concurrent edits, failed-save recovery and retries.
- MCP V1 was verified with real OpenCode and OpenClaw agents; token management was checked in Chromium and WebKit. OpenClaw integration also passed user acceptance testing.

### Upgrade notes and known follow-ups
- Back up the database and storage, then rebuild/recreate the application container. Startup applies an additive migration for hashed agent tokens, durable operation records, and comment/history attribution.
- Enable **Settings → AI settings → MCP agent connections**, then create a token under **Account → Agent connections**. The feature is disabled by default on existing workspaces until enabled by an administrator.
- Service accounts, moves, deletion, sharing and permission changes are not part of MCP V1. General browser API routes do not accept these scoped agent tokens.
- The token Copy button issue (#148), manual token-creation attribution (#149), visual consistency (#150), and broader audit-log coverage/access review (#151) remain open. Manual selection and keyboard copying work around #148. This release does not claim a complete audit-coverage review.
- Existing dependency peer warnings remain; the point-in-time zero-vulnerability audit is not a guarantee against future advisories.
- WrenLore remains Docmost-derived AGPL-3.0 software. These additions retain the documented clean-cut provenance policy.

## v0.1.9 - 2026-11-21

### Ask AI
- Read public HTTP(S) URLs explicitly supplied in an Ask AI prompt and summarize the retrieved content, including GitHub repository and source-file pages (#144).
- Show source-fetch progress and pass bounded source excerpts to the configured model. Retrieval validates and pins public DNS addresses, rechecks redirects, and applies time and size limits.
- Preserve generated content when using Insert below or Replace in collaborative documents, including formatted links, code blocks, and tables (#144).
- Follow streamed preview text automatically, pause when the reader scrolls up, resume at the bottom, and reset following for a new generation (#145).

### Dependencies
- Includes the dependency remediation merged in #139–#143, including Fastify, follow-redirects, Hono, the MCP SDK, DOMPurify, Undici, Nodemailer, Zod, Happy DOM, and Vite updates.

### Validation
- The feature changes passed the client production build and a full Docker production image build.
- WebKit and Chromium passed paced-stream checks for follow, pause, resume, completion, and retry, plus Insert below and Replace with server persistence and fresh-browser reloads.
- GitHub AI runtime/URL retrieval regressions and commit sign-off checks passed for the feature PRs.
- The merged application was deployed and returned HTTP 200 health; browser checks also passed against that deployment.

### Upgrade notes
- Rebuild and recreate the application container, preserving the existing deployment configuration. No new database migrations are included.
- URL retrieval requires Ask AI and a configured AI provider. It reads explicitly supplied public URLs; it does not add web search or access authenticated/private pages. See [Ask AI URL sources](docs/AI_URL_SOURCES.md) for limits and supported content.
- WrenLore remains Docmost-derived AGPL-3.0 software. These AI changes are WrenLore-native work under the repository's clean-cut provenance policy.

## v0.1.8 - 2026-10-21

### Security
- Removed Docker build commands that disabled npm TLS certificate verification.
- Install current vendor CA certificates before the first npm download and use system-only OpenSSL trust for default Node HTTPS in build and runtime stages.
- Added exact-fingerprint protection against affected eMudhra trust anchors, including the AAA cross-sign path, with active bundle/link verification.
- Added offline tests for untrusted-certificate rejection, explicit custom-CA support, and hostname verification; added an opt-in live incident/control verifier and CI coverage.

### Runtime and dependencies
- Includes the previously merged Node 24 LTS container baseline from PR #131.
- Includes the dependency updates merged since v0.1.7, including Fastify, Undici, Hono, the MCP SDK, Handlebars, brace-expansion, smol-toml, KaTeX, Nx and i18next-http-backend.

### Validation
- 31 editor regression tests and 168 server tests across 29 suites passed.
- Offline TLS checks passed in both the common build stage and the final non-root image.
- Both Node HTTPS clients rejected all 12 incident endpoints and accepted four ordinary HTTPS controls in both image stages.
- Clean production image build passed with certificate verification enabled.
- Disposable PostgreSQL/Redis application proof completed 44 migrations, served frontend/API health, and started the collaboration process; disposable resources were removed.

### Deployment notes and limits
- Rebuild and recreate application containers to adopt the new trust policy; this release does not update running deployments automatically.
- Preserve `--use-openssl-ca` when overriding `NODE_OPTIONS`. Explicit custom CA bundles need independent review; see `docs/security/tls-trust.md`.
- The incident-specific fingerprint policy is temporary and should be reviewed against vendor guidance before removal. Live endpoint timeouts are not successful rejection evidence.
- This release does not claim complete dependency-advisory remediation. No application schema migrations or customer-data changes were added by the TLS patch.

## v0.1.7 - 2026-10-05

### Fixed
- Prevented collaborative editor initialization from overwriting populated page content with a stale empty view, including after browser refresh, from PR #100.
- Wait for local and remote synchronization before binding collaboration; reject providers from a previous page; defer and guard initial ID writes; skip no-op dispatches and clean up timers/listeners.
- Corrected copied attachment filenames containing query/hash components or encoded path names from PR #96.
- Corrected shared-page SEO titles while retaining workspace, space, inherited-share, requested-share, and restricted-page boundaries from PR #96.

### Added
- Optional authored accessibility descriptions for images, uploaded videos, Draw.io, and Excalidraw, including toolbar editing and JSON/HTML persistence, from PR #96.
- Synthetic editor regression tests and a SHA-pinned, read-only GitHub Actions workflow for collaborative initialization.

### Dependencies
- Merged the two Nodemailer update PRs #97 and #98 to 10.0.9.
- Updated `@nestjs/platform-fastify` to 11.2.4 from PR #99, DOMPurify to 3.4.16 from PR #101, and Axios to 1.20.0 from PR #102.
- Aligned the root Axios override with the requested update and reconciled two stale `hasown` snapshot references in the lockfile.
- Kept Docker on `node:22-slim`. Node-major bump PRs #5 and #78 remain intentionally unmerged.

### Validation
- Verified frozen installation under Node 22.19.0 with pnpm 10.4.0.
- Verified 31/31 editor regression tests, including 10 real-editor/Yjs timing cases.
- Verified the media filename/accessibility regression script.
- Verified all 29 server test suites: 168/168 tests passed.
- Verified client, server, and editor-extension production builds.
- Verified clean whitespace diffs and passing PR checks before merging.

### Known limitations and release notes
- Production dependency audit reports 14 high, 13 moderate, and 3 low advisories, with 0 critical advisories. This release does not claim complete remediation of all dependency advisories.
- Dependency installation reports peer warnings for React/React Router and class-validator/mapped-types; builds and automated tests pass. Vite bundle-size/dynamic-import and ts-jest warnings remain.
- Media accessibility UI and shared-page SEO changes still warrant normal browser/manual smoke testing after deployment; automated regression coverage is included.
- No database migrations, deployment changes, live-data changes, or private import artifacts are included.

## v0.1.6 - 2026-09-14

### Fixed
- Preserved SAML request correlation through the callback flow by caching pending requests and honoring the intended post-login redirect from PR #92.
- Fixed the production SAML callback response lifecycle so successful callbacks return the redirect response instead of leaving the browser on a blank page from PR #93.

### Security
- Consolidated the Dependabot remediation from PR #94, reducing 13 open GitHub Dependabot alerts to 0.
- Raised the principal secured dependency floors to Tiptap 3.30.5, Hono 4.13.5, js-yaml 3.15.2/4.3.2, Nodemailer 9.1.1, smol-toml 1.7.1, and `@ai-sdk/provider-utils` 4.0.33.

### Validation
- Verified frozen install with `pnpm install --frozen-lockfile` under Node 22.22.2.
- Verified `pnpm audit` reports no known vulnerabilities.
- Verified the server test command passes: 27 test suites, 156 tests.
- Verified package-level editor, server, and client builds pass.
- Verified clean diff checks with `git diff --check`.
- Verified the release diff is limited to package version metadata and changelog notes.

### Release notes
- No deployment changes.
- No live-data changes.

## v0.1.5 - 2026-09-04

### Security
- Reduced 44 GitHub Dependabot alerts to 0 open alerts through PR #88.
- Removed vulnerable transitive `image-size` from the resolved dependency graph because no fixed package release was available for its reported advisories.
- Consolidated dependency and security updates from the remediation pass, including the regenerated Tiptap patch.

### Validation
- Verified frozen install with `corepack pnpm install --frozen-lockfile` under Node 22.22.2.
- Verified `pnpm audit --prod` reports no known vulnerabilities.
- Verified the full `pnpm audit` reports no known vulnerabilities.
- Verified the repository test command passes: 26 test suites, 152 tests.
- Verified the full build passes under Node 22.22.2.

### Release notes
- No deployment changes.
- No live-data changes.

## v0.1.3 - 2026-07-16

### Security
- Cleared the current GitHub Security & quality backlog for WrenLore after the July 2026 SAML/deployment work.
- Reduced GitHub Dependabot open alerts from 52 alert records to 0 open alerts on master.
- Kept the Docker/Node base-image major-version PR separate; PR #5 (node:22-slim -> node:26-slim) remains intentionally deferred for dedicated runtime validation.

### Dependency updates and pins
- Merged Dependabot updates for @nestjs/platform-fastify, DOMPurify, Nodemailer, Vite, ws, and actions/checkout.
- Added transitive security pins for @babel/core, @opentelemetry/core, esbuild, form-data, hono, js-yaml, linkify-it, markdown-it, protobufjs, react-router, shell-quote, tmp, undici, and ws.
- Closed duplicate Nodemailer PR #61 as superseded after PR #59 landed the manifest and lockfile update.

### Validation
- Verified GitHub Dependabot reports 0 open alerts after the cleanup.
- Verified frozen install under Node 22.22.2.
- Verified git diff whitespace checks.
- Verified server build and client production build under Node 22.
- Verified server Jest passes: 26 test suites, 144 tests.
- Noted that pnpm audit could not be used because npm returned HTTP 410 for the old audit endpoint; GitHub Dependabot was the source of truth.

### Known notes
- Existing client Vite chunk-size warnings remain.
- Existing ts-jest warnings about compiled editor-ext JavaScript remain.

## v0.1.2 - 2026-05-15

### Security
- Completed a full Dependabot and package-audit cleanup pass for the WrenLore fork.
- Brought the repository from a large inherited vulnerability backlog to a clean package-audit baseline.
- Cleared all open GitHub Dependabot alerts for the repository at the time of release.
- Reduced `pnpm audit` to 0 advisories on `master`.
- Addressed the critical inherited alerts first, then worked down through high, moderate, and low advisories.

### Critical advisories addressed
- Patched the `handlebars` advisory chain by pinning the vulnerable transitive dependency to `4.7.9`.
  - This covered multiple Handlebars advisories, including prototype/property-access validation bypasses and JavaScript-injection paths in template/precompiler handling.
  - In this tree the vulnerable path was pulled in through server-side test/build tooling rather than direct application code, but it still appeared in the repository security surface and was fixed.
- Patched the `protobufjs` advisory chain by pinning `protobufjs` to `7.5.6` and related protobuf helper packages where needed.
  - This covered code-generation, prototype-pollution, unsafe option path, and denial-of-service advisories reported through client telemetry/transitive OpenTelemetry dependency paths.

### High and moderate advisories addressed
- Updated or pinned vulnerable HTTP, parsing, templating, XML, YAML, URL, routing, and build-tool dependencies, including:
  - `@babel/plugin-transform-modules-systemjs`
  - `@fastify/static`
  - `@hono/node-server`
  - `@nestjs/core`
  - `@protobufjs/utf8`
  - `@xmldom/xmldom`
  - `axios`
  - `brace-expansion`
  - `dompurify`
  - `fast-uri`
  - `fast-xml-parser`
  - `fastify`
  - `follow-redirects`
  - `handlebars`
  - `happy-dom`
  - `hono`
  - `i18next-http-backend`
  - `ip-address`
  - `kysely`
  - `langsmith`
  - `lodash`
  - `lodash-es`
  - `mermaid`
  - `nodemailer`
  - `path-to-regexp`
  - `picomatch`
  - `postcss`
  - `protobufjs`
  - `serialize-javascript`
  - `uuid`
  - `vite`
  - `yaml`
- Merged safe Dependabot PRs where the update was straightforward and build-compatible.
- Used explicit `pnpm` overrides where Dependabot proposed unnecessary or risky major-version jumps, or where the vulnerable package was only present transitively.
- Avoided taking the `uuid` 14 major-version jump because pinning `uuid` to `11.1.1` cleared the advisory without widening the blast radius.
- Avoided blindly merging the Docker `node 22-slim` to `26-slim` PR because base-image major jumps need separate runtime validation.

### Dependency updates and pins
- Updated `nodemailer` from `7.0.12` to `8.0.5` to clear SMTP command-injection advisories.
- Updated `i18next-http-backend` from `2.7.3` to `3.0.5` to clear the path-traversal / URL-injection advisory.
- Pinned `uuid` to `11.1.1` to clear the BullMQ/transitive UUID advisory without taking a larger major upgrade.
- Pinned `lodash` and `lodash-es` to `4.18.1` to clear the remaining code-injection and prototype-pollution advisories reported through transitive dependency paths.
- Refreshed the lockfile after the security pins so the resolved dependency graph matches the clean audit state.

### Repository hygiene
- Added the security reporting baseline in `SECURITY.md`.
- Added and enforced DCO checks for repository contributions.
- Adjusted DCO handling so Dependabot sign-offs are parsed correctly rather than blocking safe automated security PRs.
- Closed superseded Dependabot PRs after equivalent or safer fixes had landed.

### Validation
- Verified `pnpm audit` reports 0 advisories on `master`.
- Verified GitHub Dependabot alerts report 0 open alerts at release time.
- Verified the server build passes.
- Verified the client TypeScript check passes.
- Verified the client Vite production build passes under Node `22.22.2`.
- Leo rebuilt WrenLore after the cleanup and confirmed the product still builds cleanly and works.

### Known notes
- The client build still reports existing Vite warnings about Excalidraw being both statically and dynamically imported.
- The client build still reports existing large chunk warnings.
- These are build-optimisation warnings, not release blockers for this security patch.
- This release describes the security posture of the WrenLore fork at release time. It is not intended as a public comparison with, or criticism of, any upstream project.


## v0.1.1 - 2026-05-15

### Added
- Native MFA v1 for local username/password users.
- Instance-wide setting to require MFA for local password users.
- TOTP setup, MFA login challenge, and recovery-code login.
- Recovery-code copy support during setup.

### Improved
- Page Access now shows readable user labels instead of raw IDs.
- Page creator is shown clearly as Creator with edit access.
- Users with edit access can manage page permissions.
- Restricted page visibility now works correctly with explicit view/edit permissions.
- Workspace Settings now displays the current WrenLore version.

### Fixed
- Stale MFA enrollments no longer cause login dead-ends or raw 500 errors.
- Users without page access cannot see restricted pages.
- Non-General spaces remain membership/group gated, while General remains broadly available via Everyone.
