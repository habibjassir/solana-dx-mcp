# Getting started

This page takes you from installation to your first explained transaction. Commands are written for a POSIX shell and also work in PowerShell.

## Install

Requires Node.js 22.18 or newer. Install the release package from GitHub:

```sh
npm install -g https://github.com/habibjassir/solana-dx-mcp/releases/download/v0.1.0/solana-dx-mcp-0.1.0.tgz
```

This puts two commands on your path: `solana-dx` (command line and web UI) and `solana-dx-mcp` (MCP server).

To work from source instead (needed for the example program walkthrough below):

```sh
git clone https://github.com/habibjassir/solana-dx-mcp.git
cd solana-dx-mcp
npm ci --ignore-scripts
npm run build
npm link
```

From source, if you prefer not to link, run `node <repo>/dist/cli/main.js` instead of `solana-dx` and `node <repo>/dist/index.js` instead of `solana-dx-mcp`, where `<repo>` is the clone.

## Connect Claude Code

Run this from your Anchor workspace:

```sh
claude mcp add solana-dx -- solana-dx-mcp
```

By default `claude mcp add` registers the server for the current project directory.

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

This runs `solana-test-validator` in a container and preloads every workspace program that has a `target/deploy/<name>.so` file and a `[programs.localnet]` address in `Anchor.toml`. Run `anchor build` first. Programs built later need a validator restart, which resets the ledger. It never reads keypairs.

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

`programs` lists workspace programs and whether each has an IDL. `failures` lists recent failed transactions of a program, by workspace name or address. `tx` explains one transaction. Add `--json` to any command for machine-readable output. With your own program you need your own transactions, sent by your tests or a client.

### Try it with the example program

To see an explained failure without a program of your own, use `examples/counter` (see [use cases](use-cases.md) for sample output). This path needs a checkout of this repository, Docker, and the [GitHub CLI](https://cli.github.com/) signed in (`gh auth login`). Run every command from the repository root. The program is built only in GitHub Actions (see [how it is built](../../examples/counter/README.md#how-it-is-built)).

1. Download the program from the latest successful CI run. Artifacts expire 30 days after the run, so if the list is empty, run the `Example program` workflow again from the Actions tab.

   ```sh
   gh run list -R habibjassir/solana-dx-mcp --workflow example-program.yml --status success --limit 1
   mkdir -p examples/counter/target/artifact examples/counter/target/deploy examples/counter/target/idl
   gh run download <run-id> -R habibjassir/solana-dx-mcp -n counter-program -D examples/counter/target/artifact
   cp examples/counter/target/artifact/target/deploy/counter.so examples/counter/target/deploy/
   cp examples/counter/target/artifact/target/idl/counter.json examples/counter/target/idl/
   ```

   Replace `<run-id>` with the number in the `gh run list` output (the column before the duration). On PowerShell, use `New-Item -ItemType Directory -Force` for the folders and `Copy-Item` for the two copies.
2. Start the validator with the program loaded, and wait until it answers:

   ```sh
   solana-dx validator --workspace examples/counter --detach --name solana-dx-example
   until curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://127.0.0.1:8899 | grep -q ok; do sleep 1; done
   ```

3. Send sample successful and failing transactions. A throwaway Node container shares the validator's network, installs `@solana/kit` inside itself, and writes the raw results to `examples/counter/target/samples` (the IDL goes in on stdin, and nothing is installed on your machine):

   ```sh
   mkdir -p examples/counter/target/samples
   MSYS_NO_PATHCONV=1 docker run --rm -i --network container:solana-dx-example \
     -v "$(pwd)/scripts/record-fixtures:/rec:ro" \
     -v "$(pwd)/examples/counter/target/samples:/out" \
     node:22-alpine sh -c 'cd /tmp && npm init -y >/dev/null && npm i --silent @solana/kit && cp /rec/record.mjs . && RPC_URL="http://$(hostname -i):8899" OUT_DIR=/out node record.mjs' \
     < examples/counter/target/idl/counter.json
   ```

   `MSYS_NO_PATHCONV=1` stops Git Bash on Windows from rewriting the paths and does nothing elsewhere. On PowerShell, run the same command as:

   ```powershell
   New-Item -ItemType Directory -Force examples/counter/target/samples | Out-Null
   Get-Content -Raw examples/counter/target/idl/counter.json | docker run --rm -i --network container:solana-dx-example `
     -v "${PWD}/scripts/record-fixtures:/rec:ro" `
     -v "${PWD}/examples/counter/target/samples:/out" `
     node:22-alpine sh -c 'cd /tmp && npm init -y >/dev/null && npm i --silent @solana/kit && cp /rec/record.mjs . && RPC_URL="http://$(hostname -i):8899" OUT_DIR=/out node record.mjs'
   ```

4. Look at the failures, then explain one. Copy a signature from the `failures` output (or from `signatures` in any file in `examples/counter/target/samples`):

   ```sh
   solana-dx failures counter --workspace examples/counter
   solana-dx tx <signature> --workspace examples/counter
   ```

5. Clean up:

   ```sh
   docker rm -f solana-dx-example
   ```

   This stops and removes the container, so the name can be reused. `docker stop solana-dx-example` only stops it.

## Configuration

| Variable | Meaning | Default |
| --- | --- | --- |
| `SOLANA_DX_WORKSPACE` | Path to the Anchor workspace | The nearest `Anchor.toml` above the working directory |
| `SOLANA_DX_RPC_URL` | JSON-RPC endpoint (`http:` or `https:`, no credentials in the URL) | `http://127.0.0.1:8899` |

The RPC endpoint is local by default. A per-call `--rpc-url` (or `rpcUrl` in an MCP call) only accepts loopback addresses or the exact value of `SOLANA_DX_RPC_URL`.
