# Dependency maintenance, 14 December 2026

At commit `6749671`, Dependabot reported 26 open alerts across 12 packages.
The client manifest and lockfile both reported the same i18next advisory.
Each resolved version below was checked against every corresponding GitHub
affected range. Both the full and production-only pnpm audits returned zero
findings with the updated lockfile.

| Package | Previous | Resolved |
| --- | --- | --- |
| cross-spawn | 7.0.5 | 7.1.1 |
| css-what | 6.1.0 | 8.1.0 |
| dompurify | 3.4.17 | 3.5.0 |
| engine.io | 6.6.10 | 6.6.13 |
| fast-xml-parser | 5.12.0 | 5.12.1 |
| glob | 14.0.2 | 14.0.6 |
| i18next | 23.16.8 | 26.7.2 |
| minimatch | 11.0.1 | 11.0.10 |
| protobufjs | 7.6.5 | 7.6.6 |
| react-router | 8.3.0 | 8.5.1 |
| terser | 5.47.1 | 5.51.3 |
| ws | 8.21.0 | 8.23.0 |

## Compatibility

- Root overrides control several direct and transitive versions. Update the
  manifests and regenerate the lockfile together. An intermediate resolution
  of minimatch 11.0.8 still matched [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w).
- The css-what override moves the Cheerio selector path to an ESM package.
  Jest now transforms this package through the existing ts-jest configuration
  under both pnpm and flat dependency paths. Application code and the real
  parser stay in use. Revisit this override when the selector dependencies
  accept the patched version directly.
- React Router requests newer React and React DOM peers than the current
  React 18 client, including newer optional type packages. Keep framework
  migration separate and repeat the browser checks when changing React.

## Verification

With Node 24 and pnpm 10.4.0, run `pnpm install --frozen-lockfile`,
`pnpm audit` and `pnpm audit --prod`. Audit results reflect the advisory
database at the time of the check.

Local verification covered both application builds, 326 server unit tests,
10 Collections and 13 social-auth integration tests, editor and MCP tests,
group access, page history and browser flows. Chromium loaded the client
translation backend and switched the Account label between German and English.
Disposable PostgreSQL and Redis instances isolated the integration tests.
Rebuild and deploy the application to update an existing installation.
