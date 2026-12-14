# Vision

`solana-dx-mcp` is a small, local-first tool for developers building Solana programs with Anchor. It answers the questions that come up while coding and testing against `solana-test-validator`:

- What does this program's IDL look like, and what are its accounts and instructions?
- What is the address and bump of this PDA?
- How much rent does this account need?
- Why did this transaction fail, and how many compute units did it use?

It is offered as an MCP server (for AI coding assistants) and as a CLI (for humans), both on top of the same core.

## Principles

- **Local first.** Works offline where possible; talks only to the RPC URL you configure.
- **Lightweight.** Minimal runtime dependencies, fast startup, no background services.
- **Cross-platform.** Windows, macOS and Linux with Node.js 22+.
- **Read-only.** Never signs, sends transactions or reads keypair files.

## Non-goals

- Wallet management, deployments or sending transactions.
- Mainnet indexing or remote analytics.
