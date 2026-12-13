# Changelog

## Unreleased

### Added
- MCP server over stdio with five offline tools: list Anchor programs, show an IDL, derive a PDA from typed seeds, derive a PDA from the IDL seeds, and calculate the rent-exempt minimum.
- `solana-dx` CLI with the same tools, `--json` output and a guided mode that prints the equivalent command.
- Support for legacy (pre-0.30) Anchor IDLs.
- Decode accounts from your local validator with the workspace IDL, or as SPL Token mints and token accounts.
- Explain transactions: decoded instructions and events, the error with its IDL, Anchor or native meaning, Anchor account and Left/Right details, and compute units per instruction with a warning near the limit.
- List a program's recent failed transactions.
- `solana-dx validator` starts `solana-test-validator` in Docker (about 144 MB image) with your workspace programs loaded.
- Rent uses the validator's value when it is running.
