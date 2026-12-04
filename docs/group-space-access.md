# Group space-access regression

## Defects and Fix

The search suggestion cache was keyed only by search text. Mentions request
users and pages, links request pages, and the space-member picker requests
users and groups. Their empty-query preloads and identical typed queries shared
one cache entry despite requesting different entities. Space and result-limit
changes also reused that entry. A previously cached mention response could hide
the group and leave only a same-named user selectable. Mount refetching is
disabled in the application's QueryClient, so waiting for staleness alone does
not reliably recover the missing options.

The cache now includes all API request parameters. The client-only `preload`
flag is excluded because it changes execution timing, not response contents.

The add-space-members modal also retained selected IDs when closed, while its
uncontrolled picker reset on unmount. Reopening showed an empty selection but
could submit the previous user or group. The picker is now controlled, IDs are
cleared on close and successful submission, and empty or pending submissions
are blocked.

These are reproducible frontend defects; they do not establish the original
click sequence of a historical incident. A stored user grant and a group with
the same name remain different principals. The permission queries correctly
inherit access from a stored group grant. The fix does not infer or rewrite
existing grants from display names, relax authorization, or alter memberships.

## Verification

Both browser cases fail before the corresponding fixes: the group option is
missing after a mention preload, and cancel/reopen permits a hidden selection.
The browser regression uses the real React Query hook, Mantine picker, modal,
and submission service with synthetic HTTP responses. User and group fixtures
deliberately share a display name but have distinct UUIDs.

```bash
pnpm exec playwright install chromium
node scripts/group-access-ui.cjs
GROUP_UI_PROBE=links node scripts/group-access-ui.cjs
GROUP_UI_QUERY=Operations node scripts/group-access-ui.cjs
GROUP_UI_PROBE=links GROUP_UI_QUERY=Operations node scripts/group-access-ui.cjs
GROUP_UI_CASE=stale node scripts/group-access-ui.cjs
```

The PostgreSQL regression uses the real repositories and space-ability factory.
It verifies typed listing, access for all four group members, retention of
group access after a direct grant is removed, and revocation when group
membership or the group grant is removed. A same-named user grant alone gives
the group no access.

Run only against a disposable local database whose name ends in `_group_test`:

```bash
DATABASE_URL=postgresql://postgres:disposable-test-only@127.0.0.1:5432/wrenlore_group_test \
  pnpm exec tsx --tsconfig apps/server/tsconfig.json --test scripts/group-access-db.test.ts
```

The test creates and removes its own randomized schema. It refuses remote hosts
and database names without the test suffix. CI runs both database and browser
regressions in `group-access-regressions.yml`.

## Authenticated Space-Access Gate

The repository-level check alone does not establish that a group-only user can
open a space through the application. `scripts/group-access-http.cjs` boots the
compiled production server with its actual Fastify adapter, `/api` prefix,
migrations, authentication guards, cookies, services, PostgreSQL, and Redis.
It uses real synthetic-user logins and verifies `/api/users/me` returns each
expected fixture UUID. It does not mock authorization or issue its own tokens.

The test saves a group admin grant through `/api/spaces/members/add` and checks
that it was persisted as a group grant. All four members have no direct grants.
It asserts space-list visibility and HTTP 200/admin membership from
`/api/spaces/info` using both the UUID and the overview slug. It also checks a
new group member gains access immediately, removing a direct grant preserves
inherited access, and removing group membership or the grant revokes access.
Denied requests must return HTTP 404 with `Space permissions not found`.

All 16 authenticated access checks also pass against the unpatched v0.1.11
source. This rules out a blanket failure to enforce a correctly stored group
grant in that reproduction. It does not establish why a specific browser's
intended group assignment was not persisted or prove an incident resolved.

Run with fresh disposable local Postgres/pgvector and Redis, after building the
server and editor package. Never point either service at customer data:

```bash
WRENLORE_GROUP_TEST=disposable \
DATABASE_URL=postgresql://postgres:disposable-test-only@127.0.0.1:5432/wrenlore_group_test \
REDIS_URL=redis://127.0.0.1:6379 node scripts/group-access-http.cjs
```

Set `WRENLORE_GROUP_APP_ROOT` to a separate compiled checkout to check an older
version. The runner requires an empty database for initial workspace setup;
its fixtures remain in that disposable database after the server exits.

## Deployment

Rebuild and deploy the frontend containing both changes. The defects are also
present in v0.1.11, and the two client changes can be backported without a
database migration. Refresh clients after deployment. Existing direct-access
workarounds should stay in place until the intended group grant is explicitly
confirmed and group-only access has been verified in an affected browser.
