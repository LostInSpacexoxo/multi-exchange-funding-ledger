# Funding ledger v0.1.0

## Goal
Ship a Node 20+ ESM library and CLI estimating funding from local positions and keyless public data on all ten requested venues.

## Decisions
- Use each published SDK's public methods with default attribution. Keep network access out of parsing, estimation, offline fixtures and help.
- Use base size times an explicit price or public reference price, or direct quote notional. Positive cash flow denotes income. Use decimal arithmetic and UTC settlement times, include entry and exclude exit.
- Preserve observed rates and report uncovered intervals. Separate current indicative rates from historical payments and group totals by currency.
- Provide reproducible fixtures, a gated network suite and an installable npm tarball.

## Acceptance and tests
- Exercise parsing, time bounds, direction, missing data, rolling and grouped totals, table/CSV/JSON and offline CLI.
- Intercept actual SDK requests for all ten venues and compare attribution against SDK defaults. Check the live guard offline. Leave real public calls to explicit opt-in runs outside this task.
- Run lint, strict typecheck, build, offline tests and package inspection with clean CLI and import smoke tests.
