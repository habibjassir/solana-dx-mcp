# Overview

## What it is

solana-dx is a read-only helper for developers who build programs with Anchor. It reads your Anchor workspace and a Solana RPC endpoint, and explains what it finds: why a transaction failed, what an instruction did, how an account is laid out, and which address a set of seeds produces.

It is for Anchor developers who debug on a local validator, and for the AI assistants they work with. The same nine tools are available from an MCP client, from the `solana-dx` command line and from the [web UI](web-ui.md).

## What it does

| Tool | Purpose | Needs the validator |
| --- | --- | --- |
| `anchor_list_programs` | List workspace programs, their addresses per cluster and whether an IDL is built | No |
| `anchor_get_idl` | Show an IDL as a summary, one section or one entry | No |
| `pda_derive` | Derive a PDA from a program and typed seeds | No |
| `pda_from_idl` | Derive an instruction account's PDA from the seeds in the IDL | Only for seeds that read a field of another account |
| `rent_calculate` | Rent-exempt minimum from a data length or an IDL account | No, it falls back to an offline estimate |
| `account_decode` | Fetch and decode an account | Yes |
| `tx_explain` | Explain a transaction: error, decoded instructions, compute units, events, logs | Yes |
| `tx_recent` | List recent transactions of a program, all, successful or failed | Yes |
| `tx_failures` | List recent failed transactions of a program | Yes |

"Needs the validator" means a JSON-RPC endpoint. By default that is `http://127.0.0.1:8899`.

## What it never does

- It never signs or sends transactions.
- It never reads keypair files.
- It does not contact remote RPC endpoints unless you set `SOLANA_DX_RPC_URL` yourself.

## Requirements

- Node.js 22.18 or later.
- Docker Desktop (or Docker Engine on Linux) to run the local validator with `solana-dx validator`.
- An Anchor workspace. Tools that read IDLs need `anchor build` to have produced `target/idl/<program>.json`.

## Platform notes

- Windows: the validator runs in Docker Desktop. Commands in this guide work in PowerShell as well as in a POSIX shell.
- Apple Silicon: there is no Linux ARM64 build of Agave, so the validator image does not run natively. See [troubleshooting](troubleshooting.md#apple-silicon).

## Known limits

- Zero-copy accounts that contain enums are not valid and are not decoded.
- Events emitted with `emit_cpi!` in a nested call are shown as unverified when the RPC node does not return `stackHeight`.
- A local validator keeps limited history and resets its ledger on every start, so older transactions disappear.

Next: [getting started](getting-started.md).
