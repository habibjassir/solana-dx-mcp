# solana-dx-mcp

A lightweight, local-first MCP server and CLI for Solana/Anchor development. It reads the Anchor workspace you are in and answers the everyday questions: what does this IDL look like, what is this PDA, how much rent does this account need, what is in this account, and why did this transaction fail.

- **Local first:** IDL, PDA and rent tools work offline; account and transaction tools read from your local validator (`http://127.0.0.1:8899` unless you set `SOLANA_DX_RPC_URL`).
- **Read-only:** never signs, sends transactions or reads keypair files.
- **Small:** two audited runtime dependencies (`@noble/curves`, `@noble/hashes`).
- **Cross-platform:** Windows, macOS and Linux with Node.js 22.18 or newer.

## Guide

Start with the [user guide](docs/guide/README.md): [getting started](docs/guide/getting-started.md), [use cases](docs/guide/use-cases.md) with real outputs, the [tool reference](docs/guide/tools.md), a [web UI tour](docs/guide/web-ui.md) and [troubleshooting](docs/guide/troubleshooting.md).

## Tools

| MCP tool | CLI | What it does |
|---|---|---|
| `anchor_list_programs` | `solana-dx programs` | Programs in the workspace, their addresses per cluster and IDL paths |
| `anchor_get_idl` | `solana-dx idl <program>` | IDL summary or full normalized IDL; narrow with `section` and `name` |
| `pda_derive` | `solana-dx pda derive <programId> --seeds type:value ...` | PDA and bump from typed seeds |
| `pda_from_idl` | `solana-dx pda idl <program> <instruction> <account>` | PDA of an instruction account, using the seeds declared in the IDL; seeds that depend on another account are read from the local validator |
| `rent_calculate` | `solana-dx rent <bytes>` or `--program --account` | Rent-exempt minimum: from the validator when one runs, otherwise estimated; zero-copy accounts are sized with their C layout |
| `account_decode` | `solana-dx account <address>` | Fetches an account and decodes it with the workspace IDL, or as an SPL Token mint or account; zero-copy accounts are supported |
| `tx_explain` | `solana-dx tx <signature>` | Decoded instructions, the error explained (IDL, Anchor or native), Anchor error details, events (including `emit_cpi!`) and compute units per instruction |
| `tx_failures` | `solana-dx failures <program>` | Recent failed transactions of a program, ready for `tx` |
| `tx_recent` | `solana-dx recent <program>` | Recent transactions of a program, filtered by status (`all`, `success`, `failed`) |

Legacy (pre-0.30) IDLs are normalized to the current format.

## Install

Requires Node.js 22.18 or newer. Install the release package from GitHub:

```sh
npm install -g https://github.com/habibjassir/solana-dx-mcp/releases/download/v0.1.0/solana-dx-mcp-0.1.0.tgz
```

This puts `solana-dx` (command line and web UI) and `solana-dx-mcp` (MCP server) on your path. To work from source instead, clone the repository and run `npm ci --ignore-scripts && npm run build && npm link`.

## Use with an MCP client

Claude Code, from your Anchor workspace:

```sh
claude mcp add solana-dx -- node /path/to/solana-dx-mcp/dist/index.js
```

Any MCP client that launches stdio servers works the same way: command `node`, argument `dist/index.js`. The server looks for `Anchor.toml` starting from its working directory; set `SOLANA_DX_WORKSPACE` to point it elsewhere.

## Local validator

`solana-test-validator` does not run natively on Windows, so the CLI starts it in Docker:

```sh
node dist/cli/main.js validator              # loads the programs in target/deploy, resets the ledger
node dist/cli/main.js validator --detach     # run in the background
```

- Image `ghcr.io/habibjassir/solana-dx-validator` (about 144 MB): only the official `solana-test-validator`, checksum-verified, on a distroless base.
- RPC `127.0.0.1:8899`, WebSocket `8900`, faucet `9900`, all bound to localhost.
- Programs are mounted as individual read-only `.so` files; keypairs never enter the container.
- The ledger lives in the container and is deleted when it stops. Uses about 500 MB of RAM.
- Agave 4.5 needs `io_uring`, so the container runs with Docker's default seccomp profile plus those three syscalls ([details](docker/validator/README.md)).
- Apple Silicon: there is no Linux ARM64 build of Agave; install Agave natively instead.

## Web UI

```sh
node dist/cli/main.js ui                     # prints a local URL with a one-time token and opens the browser
node dist/cli/main.js ui --port 4848 --workspace ./my-project --no-open
```

- Workspace explorer: programs with their PDAs derived automatically and rent per account.
- Transaction debugger: errors and compute units per instruction.
- Account lookup: decode an account from the validator.
- Binds to `127.0.0.1` only and uses the same read-only tools as the CLI and MCP server.
- Works offline: IBM Plex fonts (OFL) are bundled, nothing loads from a CDN.
- English and Spanish, light and dark themes.

See [docs/design.md](docs/design.md) for the design and security model.

## CLI

```sh
node dist/cli/main.js --help            # all commands
node dist/cli/main.js programs
node dist/cli/main.js pda derive counter --seeds str:counter --seeds pubkey:<authority>
node dist/cli/main.js pda idl counter increment counter --accounts authority=<pubkey>
node dist/cli/main.js rent 165 --json
node dist/cli/main.js account <address>
node dist/cli/main.js failures counter
node dist/cli/main.js tx <signature>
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
