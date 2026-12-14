# Architecture

```
   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
   │ MCP (stdio)  │   │     CLI      │   │    Web UI    │   adapters
   └──────┬───────┘   └──────┬───────┘   └──────┬───────┘
          └──────────────────┼──────────────────┘
                    ┌─────▼─────┐
                    │   tools   │   input validation, formatting
                    └─────┬─────┘
        ┌─────────────────┼─────────────────┐
  ┌─────▼─────┐     ┌─────▼─────┐     ┌─────▼─────┐
  │  anchor   │     │  solana   │     │    rpc    │   core
  │ toml, idl │     │ base58,   │     │ read-only │
  │ workspace │     │ pda, rent │     │ JSON-RPC  │
  │ borsh,    │     │ logs, tx, │     │  client   │
  │ errors    │     │ spl-token │     │           │
  └───────────┘     └───────────┘     └───────────┘
```

| Path | Responsibility |
|---|---|
| `src/mcp/` | JSON-RPC 2.0 and MCP lifecycle over stdio. stdout carries protocol messages only; logs go to stderr. |
| `src/cli/` | Argument parsing, human and `--json` output, guided mode. |
| `src/tools/` | One definition per capability, shared by MCP and CLI. |
| `src/anchor/` | `Anchor.toml` subset parser, workspace discovery, IDL loading and normalization, account sizing, IDL-driven Borsh decoding, Anchor framework errors. |
| `src/solana/` | base58, public keys, PDA derivation, rent, program logs and compute units, transaction errors and explanation, SPL Token layouts, known program errors. |
| `src/rpc/` | Read-only JSON-RPC client: timeouts, response size limit, `SOLANA_DX_RPC_URL` (default the local validator). |
| `src/cli/validator.ts` | `solana-dx validator`: starts the Docker validator (CLI only; the MCP server never starts processes). |
| `src/ui/` | Local HTTP server for the web UI: one-time token, Host and Origin checks, CSP, fixed static file map. Started only by `solana-dx ui` ([design](design.md)). |
| `ui/` | Static front end: plain ES modules, no build step, bundled fonts. |
| `docker/validator/` | Validator image and seccomp profile ([ADR-002](decisions/002-validator-image.md)). |
| `examples/counter/` | Anchor program built only in CI, used to record real fixtures. |

## Dependencies

Runtime: `@noble/curves` and `@noble/hashes` (audited, used for ed25519 and SHA-256). Everything else is in-house. Versions are pinned exactly and installed with `npm ci --ignore-scripts`. See [ADR-001](decisions/001-mcp-and-dependencies.md).

## Where things run

| What | Where | When | Cost |
|---|---|---|---|
| `npm run verify` (audit, privacy scan, typecheck, tests, build) | Local | Before every PR | — |
| Tests on Ubuntu, Windows, macOS | GitHub Actions | PRs to `main`, pushes to `main` | Free (public repo) |
| Dependency audit | GitHub Actions | Weekly | Free (public repo) |
| Test-vector generation with `@solana/kit` | Local Docker | When vectors change | — |
| Validator image build, smoke test and GHCR publish | GitHub Actions | Manual run; build-only on pushes to `develop`/`main` touching `docker/validator/` | Free (public repo) |
| Example Anchor program build | GitHub Actions | PRs touching `examples/counter/`, manual run | Free (public repo), about 3 min |
| Fixture recording against the validator | Local Docker | When the example program or Agave changes | — |
