# counter (example Anchor program)

A small [Anchor](https://www.anchor-lang.com/) 1.0.2 program used only to produce
**real** transaction fixtures for `solana-dx-mcp` tests: Anchor errors, CPI logs,
events, compute-unit usage and account data. It is not deployed to any public
cluster.

Program id: `Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS` (fixed by `declare_id!`
and `Anchor.toml`). The program is loaded at that address on a local validator,
so no deploy keypair exists or is needed.

## Instructions

Each feature is exercised once:

| Instruction | What it exercises |
| --- | --- |
| `initialize(name: String)` | `init` of the PDA `["counter", authority]`, space from `InitSpace` (`name` up to 32 bytes) |
| `increment(amount: u64)` | `has_one` check, custom error `Overflow` (6000) on overflow, event `CounterIncremented { counter, count }` |
| `set_limit(limit: u8)` | custom error `LimitTooHigh` (6001) when `limit > 100`; stores an `Option<u8>` |
| `burn_compute(iterations: u32)` | compute units: `200` succeeds well within 200k CU, `1_000_000` exceeds the budget |
| `transfer_lamports(amount: u64)` | CPI to the System Program from the authority to the counter PDA |
| `increment_cpi_event(amount: u64)` | like `increment`, but emits `CounterIncremented` with `emit_cpi!` (self-CPI signed by the `["__event_authority"]` PDA; needs the `event-cpi` feature of `anchor-lang`) |
| `create_note(text: String)` | `init` of the PDA `["note", counter.authority]`, seeded by a field of another account (`text` up to 32 bytes) |
| `init_gauges()` | `init` of two zero-copy accounts through `AccountLoader::load_init`: `["gauge", authority]` and `["packed", authority]` |

Accounts:

- `Counter`: `authority: Pubkey`, `count: u64`, `bump: u8`, `limit: Option<u8>`,
  `name: String`.
- `Note`: `counter: Pubkey`, `text: String`.
- `Gauge` (`zero_copy(unsafe)`, `repr(C)` with implicit padding): `kind: u8`,
  `big: u128`, `flags: u16`, `total: u64`, `owner: Pubkey`, `samples: [u32; 5]`,
  `last: i64`. On SBF `u128` is 8-byte aligned, so the struct is 104 bytes
  (account space 112).
- `PackedGauge` (`zero_copy(unsafe)`, `repr(C, packed)`): `kind: u8`,
  `total: u64`, `owner: Pubkey`. 41 bytes (account space 49).

## How it is built

Only in GitHub Actions, by [`.github/workflows/example-program.yml`](../../.github/workflows/example-program.yml).
The workflow runs `anchor build --ignore-keys` inside the official
`solanafoundation/anchor:v1.0.2` image, pinned by digest, and uploads the
`counter-program` artifact with:

- `target/deploy/counter.so`
- `target/idl/counter.json`
- `target/types/counter.ts`
- `Cargo.lock` (the dependency versions the build resolved)

The job log and summary print the SHA-256 and size of `counter.so`. Program
keypairs are never kept or uploaded. `--ignore-keys` skips Anchor's check that
compares `declare_id!` with `target/deploy/counter-keypair.json`, since that file
is intentionally absent.

Nothing is compiled locally: no Rust toolchain or Anchor image is needed on a
developer machine to work on `solana-dx-mcp`.

## How fixtures are recorded (later step)

A separate step downloads the `counter-program` artifact, starts a local
validator with the program preloaded at the fixed address
(`--bpf-program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS counter.so`), sends
one transaction per case above (successes and expected failures), and saves the
RPC responses (`getTransaction`, `getAccountInfo`) together with the IDL as test
fixtures. Recorded fixtures are committed; the `.so` file is not.
