# Getting started

This page takes you from a clone of the repository to your first explained transaction. Commands are written for a POSIX shell and also work in PowerShell.

## Install

Until the package is published, build it from the repository:

```sh
git clone https://github.com/habibjassir/solana-dx-mcp.git
cd solana-dx-mcp
npm ci --ignore-scripts
npm run build
npm link
```

`npm link` puts two commands on your path: `solana-dx` (command line and web UI) and `solana-dx-mcp` (MCP server). If you prefer not to link, run `node <repo>/dist/cli/main.js` instead of `solana-dx` and `node <repo>/dist/index.js` instead of `solana-dx-mcp`, where `<repo>` is the clone.

## Connect Claude Code

Run this from your Anchor workspace:

```sh
claude mcp add solana-dx -- solana-dx-mcp
```

To register it from another directory, set the workspace:

```sh
claude mcp add solana-dx --env SOLANA_DX_WORKSPACE=<workspace> -- solana-dx-mcp
```

## Connect other MCP clients

Any client that starts stdio servers can use this configuration. Field names vary slightly by client.

```json
{
  "mcpServers": {
    "solana-dx": {
      "command": "solana-dx-mcp",
      "args": [],
      "env": { "SOLANA_DX_WORKSPACE": "<workspace>" }
    }
  }
}
```

If the command is not on the client's path, use `"command": "node"` and `"args": ["<repo>/dist/index.js"]`.

## Start the validator

Docker must be running. From your Anchor workspace:

```sh
solana-dx validator
```

This runs `solana-test-validator` in a container and preloads every workspace program that has a `target/deploy/<name>.so` file and a `[programs.localnet]` address in `Anchor.toml`. Run `anchor build` first. It never reads keypairs.

- RPC is on `http://127.0.0.1:8899`, WebSocket on port 8900 and the faucet on 9900, all bound to `127.0.0.1`.
- The ledger resets on every start.
- `--port <n>` changes the RPC port (the WebSocket uses `<n>+1`). `--workspace <path>` picks another workspace. `--no-programs` loads none.
- `--detach` runs it in the background. Stop it with `docker stop solana-dx-validator`, or the name you gave with `--name`. Without `--detach`, press Ctrl+C.
- Arguments after `--` go to `solana-test-validator`.

If you use a port other than 8899, set `SOLANA_DX_RPC_URL` to match (see below).

## Open the web UI

```sh
solana-dx ui
```

This serves the UI on `http://127.0.0.1:4848` and opens your browser. The URL carries a one-time token, so use the URL the command prints. `--port <n>` changes the port (0 picks a free one), `--no-open` only prints the URL, and `--workspace <path>` selects the workspace. Press Ctrl+C to stop. See [web UI](web-ui.md).

## A first check

With the validator running and a few transactions sent to your program:

```sh
solana-dx programs
solana-dx failures <program>
solana-dx tx <signature>
```

`programs` lists workspace programs and whether each has an IDL. `failures` lists recent failed transactions of a program, by workspace name or address. `tx` explains one transaction. Add `--json` to any command for machine-readable output. To try this without your own program, see `examples/counter` and [use cases](use-cases.md).

## Configuration

| Variable | Meaning | Default |
| --- | --- | --- |
| `SOLANA_DX_WORKSPACE` | Path to the Anchor workspace | The nearest `Anchor.toml` above the working directory |
| `SOLANA_DX_RPC_URL` | JSON-RPC endpoint (`http:` or `https:`, no credentials in the URL) | `http://127.0.0.1:8899` |

The RPC endpoint is local by default. A per-call `--rpc-url` (or `rpcUrl` in an MCP call) only accepts loopback addresses or the exact value of `SOLANA_DX_RPC_URL`.
