# Changelog

## Unreleased

### Added
- A user guide: getting started, use cases with real outputs, tool reference, web UI tour and troubleshooting.
- MCP server over stdio with five offline tools: list Anchor programs, show an IDL, derive a PDA from typed seeds, derive a PDA from the IDL seeds, and calculate the rent-exempt minimum.
- `solana-dx` CLI with the same tools, `--json` output and a guided mode that prints the equivalent command.
- Support for legacy (pre-0.30) Anchor IDLs.
- Decode accounts from your local validator with the workspace IDL, or as SPL Token mints and token accounts.
- Explain transactions: decoded instructions and events, the error with its IDL, Anchor or native meaning, Anchor account and Left/Right details, and compute units per instruction with a warning near the limit.
- List a program's recent failed transactions.
- `solana-dx validator` starts `solana-test-validator` in Docker (about 144 MB image) with your workspace programs loaded.
- `solana-dx ui` opens a local web UI: browse your workspace programs with their PDAs and rent, debug transactions with errors and compute units per instruction, and look up accounts. It listens on 127.0.0.1 only, works offline, and comes in English and Spanish with light and dark themes.
- Rent uses the validator's value when it is running.
- `tx_explain` and the transaction view decode `emit_cpi!` events from inner instructions, marked "via CPI".
- `pda_from_idl` reads seeds that come from another account's data through your local validator.
- Zero-copy accounts are decoded and sized with their C layout, in `account_decode`, `rent_calculate` and the web UI.
- Recent transactions of a program, successful or failed, in the CLI (`solana-dx recent`), as the `tx_recent` MCP tool and in the web UI, with an All, Successful and Failed filter.
- End-to-end browser tests for the web UI.

### Changed
- Decoded account and transaction output is capped at a total size, and a visible marker shows where values were cut.

### Fixed
- Guided mode prints commands that paste correctly in PowerShell.
- The `tx` help text no longer says `emit_cpi!` events are not decoded.
