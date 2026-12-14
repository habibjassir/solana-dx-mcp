# ADR-001: Hand-rolled MCP over stdio, minimal runtime dependencies

Issue: [#1](https://github.com/habibjassir/solana-dx-mcp/issues/1) · PR: [#14](https://github.com/habibjassir/solana-dx-mcp/pull/14)

## Context
The server must stay lightweight and safe to install. The Solana npm ecosystem has suffered supply-chain attacks (`@solana/web3.js` 1.95.6–1.95.7, December 2024). We only need MCP over stdio.

## Options
| Option | Pros | Cons |
|---|---|---|
| Official MCP SDK + Solana libraries | Spec tracked upstream | Large dependency tree for a small surface |
| No dependencies at all | Smallest footprint | Hand-written cryptography is the riskiest code to get wrong |
| **In-house MCP and Borsh; audited crypto only** | Small tree, crypto from audited code | We track the MCP spec ourselves |

## Decision
Implement JSON-RPC/MCP over stdio, the Anchor.toml subset parser and Borsh in-house. Use `@noble/curves` and `@noble/hashes` for ed25519 and SHA-256. Pin versions, commit the lockfile, install with `--ignore-scripts`. Any new runtime dependency needs an ADR.

## Consequences
- Supported MCP protocol versions are listed in code and covered by conformance tests; check the spec before each release.
- PDA derivation is checked against vectors generated with `@solana/kit` in Docker, never installed in the repo.
