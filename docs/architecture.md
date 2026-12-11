# Architecture

```
          ┌──────────────┐   ┌──────────────┐
          │ MCP (stdio)  │   │     CLI      │   adapters
          └──────┬───────┘   └──────┬───────┘
                 └────────┬─────────┘
                    ┌─────▼─────┐
                    │   tools   │   input validation, formatting
                    └─────┬─────┘
        ┌─────────────────┼─────────────────┐
  ┌─────▼─────┐     ┌─────▼─────┐     ┌─────▼─────┐
  │  anchor   │     │  solana   │     │   (rpc)   │   pure core
  │ toml, idl │     │ base58,   │     │ increment │
  │ workspace │     │ pda, rent │     │    002    │
  └───────────┘     └───────────┘     └───────────┘
```

| Path | Responsibility |
|---|---|
| `src/mcp/` | JSON-RPC 2.0 and MCP lifecycle over stdio. stdout carries protocol messages only; logs go to stderr. |
| `src/cli/` | Argument parsing, human and `--json` output, guided mode. |
| `src/tools/` | One definition per capability, shared by MCP and CLI. |
| `src/anchor/` | `Anchor.toml` subset parser, workspace discovery, IDL loading and normalization, account sizing. |
| `src/solana/` | base58, public keys, PDA derivation, rent. |

## Dependencies

Runtime: `@noble/curves` and `@noble/hashes` (audited, used for ed25519 and SHA-256). Everything else is in-house. Versions are pinned exactly and installed with `npm ci --ignore-scripts`. See [ADR-001](decisions/001-mcp-and-dependencies.md).

## Where things run

| What | Where | When | Cost |
|---|---|---|---|
| `npm run verify` (audit, privacy scan, typecheck, tests, build) | Local | Before every PR | — |
| Tests on Ubuntu, Windows, macOS | GitHub Actions | PRs to `main`, pushes to `main` | Free (public repo) |
| Dependency audit | GitHub Actions | Weekly | Free (public repo) |
| Test-vector generation with `@solana/kit` | Local Docker | When vectors change | — |
