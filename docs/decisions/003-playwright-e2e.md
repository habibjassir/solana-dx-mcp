# ADR-003: Browser tests for the web UI with Playwright as a development dependency

Issue: [#29](https://github.com/habibjassir/solana-dx-mcp/issues/29)

## Context
The web UI is plain JavaScript served by the local server. Unit tests cover the API and the formatting helpers, but nothing exercises the rendered pages: routing, keyboard use, theme and language switches, narrow screens and the security headers seen by a real browser. Regressions there were only found by hand. The package must keep `@noble/*` as its only runtime dependencies.

## Options
| Option | Pros | Cons |
|---|---|---|
| **Playwright as a devDependency, run locally and in CI on PRs to `main`** | Real Chromium, accessible-name locators check the accessibility tree, one tool for local and CI runs | Larger dev install, Chromium download (about 150 MB) on first run |
| Playwright only in CI | Nothing extra on developer machines | Failures show up late, hard to debug locally |
| No end-to-end tests | No new dependency | UI behaviour keeps depending on manual checks |

## Decision
Add `@playwright/test` pinned exactly as a devDependency and a separate `npm run test:e2e`. It is not part of `npm run verify`, so the everyday check stays fast and offline. The specs start a fake JSON-RPC server that replays the recorded fixtures and the real UI server on a random port; no Docker or validator is needed. Only Chromium is installed (`npx playwright install chromium`). CI runs the job only on pull requests to `main` and on manual dispatch.

## Consequences
- Dev install grows and the first local run downloads Chromium; `.npmrc` keeps `ignore-scripts=true`, so the browser is installed explicitly.
- Runtime dependencies do not change and the published package is the same.
- CI minutes are spent only on pull requests to `main`, on Linux.
- Specs use roles and visible text, so renaming a label in the UI also means updating the spec.
