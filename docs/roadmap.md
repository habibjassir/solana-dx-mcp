# Roadmap

| Increment | Scope | Milestone |
|---|---|---|
| 000 Foundations | Repository, docs, ADR-001, GitHub templates | [000](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22000+Foundations%22) |
| 001 Offline MVP | Workspace IDLs, PDAs, rent; MCP and CLI | [001](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22001+Offline+MVP%22) |
| 002 RPC decoding | Borsh decoder, accounts, failed transactions, compute units, Docker validator | [002](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22002+RPC+decoding%22) |
| 003 Local web UI | Delivered: browser UI on 127.0.0.1 (explorer, transaction debugger, account lookup) | [003](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22003+Local+web+UI%22) |
| 004 Complete decoding | Delivered: `emit_cpi!` events, PDA seeds from on-chain data, zero-copy accounts | [004](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22004+Complete+decoding%22) |
| 005 User guide | User guide: getting started, use cases with real outputs, tool reference, web UI tour, troubleshooting | [005](https://github.com/habibjassir/solana-dx-mcp/issues?q=milestone%3A%22005+User+guide%22) |

## Deferred

- **Browser end-to-end tests:** the UI DOM is only covered by manual review; the server and pure helpers have tests.
- **Recent successful transactions in the explorer:** only failures are listed.
- **Right-to-left locales:** not planned.

- **Streamable HTTP transport:** stdio covers local clients.
- **More PDA seed types from IDL args:** options, enums, non-u8 vectors and floats are rejected for now; rare in practice.
- **Cancelling a running tool call:** all current tools finish in milliseconds; needed once RPC calls arrive in 002.
- **PowerShell-safe quoting in the guided-mode command line:** values containing single quotes are quoted for POSIX shells only.
- **Program names differing only by `-` and `_`:** Anchor.toml `my-prog` and `target/idl/my_prog.json` are listed as two programs; merge them once real workspaces show the pattern.
- **Hard links and swaps during a read:** IDL files with more than one link are refused and the real path is checked right before reading; a file swapped in the instant between that check and the read is not covered.
- **Compute exhaustion in `tx_failures`:** the list shows the raw error; only `tx_explain` reads the logs that say the compute budget ran out.
- **Hand-made transaction fixtures:** two differ slightly from real output (overflow error location, event payload size); the recorded fixtures are the reference.
- **Remote RPC per tool call:** only loopback or the `SOLANA_DX_RPC_URL` endpoint are accepted, so a model cannot pick a remote host.
- **Total size budget for decoded output:** arrays, strings and the text are capped, but the structured result is bounded only by the account or transaction size (RPC responses are capped at 50 MiB).
