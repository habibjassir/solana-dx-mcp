# Troubleshooting

Each entry gives the symptom, the cause and the fix.

## Docker is not available

Symptom: `Error: Docker is not available. Install Docker Desktop (Windows, macOS) or Docker Engine (Linux), make sure it is running and that `docker` is on your PATH, then try again.`

Cause: Docker is not installed, not running, or not on your path.

Fix: start Docker Desktop, check that `docker version` works, and run `solana-dx validator` again.

## Port 8899 or 4848 is in use

Symptom for the web UI: `Error: port 4848 is already in use. Try --port 0 for a free port.`

Cause: another process, often a previous `solana-dx ui` or a validator, holds the port.

Fix: stop the other process, or choose another port. For the UI, `solana-dx ui --port 0`. For the validator, `solana-dx validator --port <n>` and set `SOLANA_DX_RPC_URL=http://127.0.0.1:<n>` for the tools. If a detached validator is still running, `docker stop solana-dx-validator`.

## No Anchor workspace found

Symptom: `No Anchor workspace found from <directory> or its parent directories.`

Cause: no `Anchor.toml` above the current directory and no workspace configured.

Fix: run the command from inside the workspace, pass `--workspace <path>`, or set `SOLANA_DX_WORKSPACE`. The validator command only prints `No Anchor workspace found: starting without workspace programs.` and continues, unless you gave a workspace explicitly.

## No IDL found

Symptom: `No IDL found for "<program>". Run `anchor build` to generate target/idl/<program>.json.`

Cause: the IDL has not been built.

Fix: run `anchor build` in the workspace.

## Cannot reach the RPC endpoint

Symptom: `Cannot reach the RPC endpoint at <url> (is solana-test-validator running? start one with `solana-dx validator`)`

Cause: nothing is listening at the RPC URL.

Fix: start the validator, wait for it to finish starting, and check that the port matches `SOLANA_DX_RPC_URL` (default 8899).

## Transaction not found

Symptom: `Transaction not found: <signature> at <url> (local validators keep a limited history; it may have been reset)`

Cause: the validator was restarted (its ledger resets on every start), the history is limited, or the signature belongs to another cluster.

Fix: resend the transaction on the current validator and use the new signature. Check that `SOLANA_DX_RPC_URL` points at the validator you used.

## Web UI says the session has expired

Symptom: the page cannot load data, or the API answers `Missing or invalid token.`

Cause: the token in the URL is valid only for the server run that printed it. Restarting `solana-dx ui` creates a new one.

Fix: open the new URL printed by the latest `solana-dx ui`. Do not reuse bookmarks.

## A program was not loaded into the validator

Symptom: the validator prints `Skipped <name>: ...` or `Loading no workspace programs.`

Cause and fix, by message:

- `target/deploy/<name>.so not found (run "anchor build")`: run `anchor build`. For `examples/counter`, the program is built in CI; see `examples/counter/README.md` to get `counter.so`.
- `no [programs.localnet] address in Anchor.toml`: add the program under `[programs.localnet]`.
- A path containing `,`, `=` or `:` cannot be mounted by Docker: move the workspace.

## A remote RPC URL is rejected for one call

Symptom: `rpcUrl only accepts local endpoints (127.0.0.1, localhost, ::1) or the URL set in SOLANA_DX_RPC_URL; configure remote endpoints with the SOLANA_DX_RPC_URL environment variable.`

Cause: a per-call endpoint must be local, so a caller cannot send requests to a host of its choice.

Fix: set `SOLANA_DX_RPC_URL` to the remote endpoint before starting the MCP server or CLI. Treat any API key in that URL as a secret.

## Apple Silicon

Symptom: the validator container fails to start or runs slowly.

Cause: there is no official Agave build for Linux ARM64, so the amd64 image must be emulated.

Fix: enable emulation in Docker Desktop, or run an Agave `solana-test-validator` installed natively and point `SOLANA_DX_RPC_URL` at it. The tools work against any local validator.
