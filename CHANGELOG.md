# Changelog

## Unreleased

## 0.1.0 - 2026-12-14

First release.

### Added
- MCP server over stdio and the `solana-dx` command line, with the same nine tools in both.
- Anchor workspace: list programs, show IDLs (legacy pre-0.30 IDLs included), derive PDAs from typed seeds or from the IDL, including seeds read from another account through your local validator.
- Rent-exempt minimum from a size or an IDL account type, using the validator's value when it is running; zero-copy accounts are sized with their C layout.
- Decode accounts from your local validator with the workspace IDL (Borsh and zero-copy), or as SPL Token mints and token accounts.
- Explain transactions: decoded instructions and events (log events and `emit_cpi!`), the error with its IDL, Anchor or native meaning, Anchor account and Left/Right details, and compute units per instruction with a warning near the limit.
- Recent transactions of a program, successful or failed (`solana-dx recent`, `tx_recent`), and recent failures (`solana-dx failures`).
- `solana-dx validator` starts `solana-test-validator` in Docker (about 144 MB image) with your workspace programs loaded.
- `solana-dx ui` opens a local web UI on 127.0.0.1: workspace explorer with PDAs and rent, transaction debugger with errors and compute units, account lookup, recent transactions; English and Spanish, light and dark themes, works offline.
- Guided mode for the command line that prints the equivalent command, quoted for PowerShell on Windows.
- Decoded output is capped at a total size, with a visible marker where values were cut.
- A user guide: getting started, use cases with real outputs, tool reference, web UI tour and troubleshooting.
