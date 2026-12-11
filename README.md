# solana-dx-mcp

A lightweight, local-first MCP server and CLI for Solana/Anchor development. It reads the Anchor workspace you are in and answers the everyday questions: what does this IDL look like, what is this PDA, how much rent does this account need.

- **Offline:** everything in this version works without a network connection.
- **Read-only:** never signs, sends transactions or reads keypair files.
- **Small:** two audited runtime dependencies (`@noble/curves`, `@noble/hashes`).
- **Cross-platform:** Windows, macOS and Linux with Node.js 22.18 or newer.

## Tools

| MCP tool | CLI | What it does |
|---|---|---|
| `anchor_list_programs` | `solana-dx programs` | Programs in the workspace, their addresses per cluster and IDL paths |
| `anchor_get_idl` | `solana-dx idl <program>` | IDL summary or full normalized IDL; narrow with `section` and `name` |
| `pda_derive` | `solana-dx pda derive <programId> --seeds type:value ...` | PDA and bump from typed seeds |
| `pda_from_idl` | `solana-dx pda idl <program> <instruction> <account>` | PDA of an instruction account, using the seeds declared in the IDL |
| `rent_calculate` | `solana-dx rent <bytes>` or `--program --account` | Rent-exempt minimum (estimated with default rent parameters) |

Legacy (pre-0.30) IDLs are normalized to the current format.

## Install

From source until the first release:

```sh
git clone https://github.com/habibjassir/solana-dx-mcp.git
cd solana-dx-mcp
npm ci --ignore-scripts
npm run build
```

## Use with an MCP client

Claude Code, from your Anchor workspace:

```sh
claude mcp add solana-dx -- node /path/to/solana-dx-mcp/dist/index.js
```

Any MCP client that launches stdio servers works the same way: command `node`, argument `dist/index.js`. The server looks for `Anchor.toml` starting from its working directory; set `SOLANA_DX_WORKSPACE` to point it elsewhere.

## CLI

```sh
node dist/cli/main.js --help            # all commands
node dist/cli/main.js programs
node dist/cli/main.js pda derive counter --seeds str:counter --seeds pubkey:<authority>
node dist/cli/main.js pda idl counter increment counter --accounts authority=<pubkey>
node dist/cli/main.js rent 165 --json
node dist/cli/main.js                   # guided mode in an interactive terminal
```

Seed types: `string` (`str`), `pubkey`, `bool`, `u8`–`u128`, `i8`–`i128`, `bytes_hex` (`hex`), `bytes_base58` (`b58`). Integers are little-endian.

Guided mode walks you through a tool step by step and prints the equivalent command at the end.

## Development

```sh
npm run verify   # audit, privacy scan, typecheck, tests, build
```

Docs live in [`docs/`](docs): [vision](docs/vision.md), [requirements](docs/requirements.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [decisions](docs/decisions).

## License

MIT
