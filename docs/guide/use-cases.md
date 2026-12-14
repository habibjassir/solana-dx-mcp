# Use cases

Task-oriented recipes. Every output below was captured from the example program in
`examples/counter` running on a local validator (Agave 4.5.0, Anchor 1.0.2). Long signatures are
shortened to `first4…last4`; the addresses are throwaway keys from that local run, so yours will
differ. Outputs are real but trimmed: timestamps and some note lines are omitted, and your addresses
and numbers will differ. Commands are run from inside the Anchor workspace, so `--workspace` is omitted. Each recipe
ends with the question you could ask Claude when the MCP server is connected, and the tool that
answers it. See [tools.md](tools.md) for every tool and its options.

The recipes assume the validator is running with the program loaded (see
[getting-started.md](getting-started.md)) and that you have a transaction signature or an account
address to look at.

- [Why did my transaction fail?](#why-did-my-transaction-fail)
- [A custom error from my program](#a-custom-error-from-my-program)
- [My instruction runs out of compute units](#my-instruction-runs-out-of-compute-units)
- [What is the address of this PDA?](#what-is-the-address-of-this-pda)
- [How much rent does my account need?](#how-much-rent-does-my-account-need)
- [What is stored in this account?](#what-is-stored-in-this-account)
- [Events](#events)

## Why did my transaction fail?

Start from the program, not from a signature. `recent` scans the program's recent signatures and
lists them newest first. With `--status failed` it keeps only the failed ones. Each entry shows the
status, slot, signature and, for a failed transaction, the error.

```sh
solana-dx recent counter --status failed
```

`failures` is an alternative that always lists failed transactions only:

```sh
solana-dx failures counter
```

Its output looks like this:

```text
Failed transactions for counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) (5 of 13 scanned, newest first):
  54pM…JfjF
    slot 58: Instruction 0 failed: Program failed to complete
  51An…owns
    slot 55: Instruction 0 failed: custom program error 3012 (0xbc4)
  4Wuo…qtf7
    slot 54: Instruction 0 failed: custom program error 2006 (0x7d6)
  ...
```

The list only shows the raw error. Pass a signature to `tx` for the explanation. Here is the
`2006` one (the full signature is printed by `failures`):

```sh
solana-dx tx <signature>
```

```text
Transaction 4Wuo…qtf7
Status: FAILED  slot 54, version legacy, fee 5000 lamports

Error:
  Instruction 0 failed: custom program error 2006 (0x7d6)
  Instruction #0 in counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS)
  Code 2006 (0x7d6) ConstraintSeeds [anchor]
  Message: A seeds constraint was violated
  Account: counter
  Left:  2Xc4oQ5aetAL1xSc2pxgo9Xxe3zHzaC7YgbA77STmxFr
  Right: 2gk837ajWJ85yvh5pDunZWM6Pqhb8Y7po8wPYMzbjV91

Instructions (1):
  #0 counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) increment: failed
      arg amount = 1
      [ws] authority G65XHLuCXDinVi8BDpDCUsbfqkcSGoufSZF1F4QbnwuF
      [w-] counter 2Xc4oQ5aetAL1xSc2pxgo9Xxe3zHzaC7YgbA77STmxFr
      compute units: 5443 of 200000 (3%)
Total compute units: 5443

Logs (9 lines):
  Program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS invoke [1]
  Program log: Instruction: Increment
  Program log: AnchorError caused by account: counter. Error Code: ConstraintSeeds. ...
  ...
```

What to look at:

- The `Error` block names the instruction, the program, the error code and its source (`[anchor]`
  for Anchor's built-in errors, `[idl]` for errors defined by your program, see the next recipe),
  the message, and the account that caused it (`Account: counter`).
- The instruction list shows the decoded arguments and named accounts with their flags
  (`s` signer, `w` writable). The signer here (`G65X…`) is not the authority the counter was
  created for, so the counter address is not the PDA that `authority` implies. A seeds constraint
  compares the address you passed with the one derived from the seeds.
- To confirm which address the program expects, derive it yourself with
  [`pda idl`](#what-is-the-address-of-this-pda).
- `Left` and `Right` are the two sides Anchor compared, read from the program log. For a seeds
  constraint, `Left` is the address you passed (the counter account) and `Right` is the address
  derived from the seeds. They differ, which is the failure. These lines appear only when Anchor
  could compute the expected address. With some keys the seeds check fails before that point, and
  the logs carry no `Left` or `Right` (and fewer compute units are used).

Ask Claude: "List the failed transactions of the counter program and explain the latest one." The
tools are `tx_failures` (the list) and `tx_explain` (one signature).

## A custom error from my program

Errors your program defines with `#[error_code]` are mapped through the IDL, so you get the name
and your own message instead of a bare number. Overflow case:

```sh
solana-dx tx <signature>
```

```text
Error:
  Instruction 0 failed: custom program error 6000 (0x1770)
  Instruction #0 in counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS)
  Code 6000 (0x1770) Overflow [idl]
  Message: Counter overflow

Instructions (1):
  #0 counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) increment: failed
      arg amount = 18446744073709551615
```

The argument shows the cause: `amount` was the largest `u64`, so adding it overflowed the counter.
Another case, `set_limit(101)`, also reports where in the source the error was thrown:

```text
  Code 6001 (0x1771) LimitTooHigh [idl]
  Message: Limit must be 100 or less
  Thrown in: programs/counter/src/lib.rs:47
...
      arg limit = 101
```

If the code shows `[anchor]` or a native program name instead of `[idl]`, the error did not come
from your `#[error_code]` enum. If the IDL in `target/idl` is stale, rebuild it so new error codes
resolve.

Ask Claude: "Why did transaction `<signature>` fail?" The tool is `tx_explain`. To see the IDL
errors of a program, ask for its IDL (`anchor_get_idl`, or `solana-dx idl counter`).

## My instruction runs out of compute units

A transaction that spends its whole budget fails with `ProgramFailedToComplete`. `tx` translates it
and shows the usage per instruction:

```sh
solana-dx tx <signature>
```

```text
Transaction 54pM…JfjF
Status: FAILED  slot 58, version legacy, fee 5000 lamports

Error:
  Instruction 0 failed: Program failed to complete
  Instruction #0 in counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS)
  ComputeBudgetExceeded
  Message: The instruction ran out of compute units (200000 of 200000 compute units). Raise the limit with a Compute Budget SetComputeUnitLimit instruction or reduce the work per instruction.

Instructions (1):
  #0 counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) burn_compute: failed
      arg iterations = 1000000
      [ws] authority DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ
      compute units: 200000 of 200000 (100%)  WARNING: at or above 90% of the limit
Total compute units: 200000

Logs (4 lines):
  ...
  Program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS failed: exceeded CUs meter at BPF instruction
```

The `WARNING` appears on any instruction at or above 90% of its limit, successful or not, so you
can catch an instruction that is about to fail before it does. The default limit is 200,000 per
instruction. You have two options: do less work per call (here,
fewer `iterations`), or ask for more units by adding a Compute Budget `SetComputeUnitLimit`
instruction to the transaction.

A transaction that does set the limit looks like this (`burn_compute(200)` with a 50,000 limit):

```text
Instructions (2):
  #0 Compute Budget Program (ComputeBudget111111111111111111111111111111) SetComputeUnitLimit: success
      arg units = 50000
  #1 counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) burn_compute: success
      arg iterations = 200
      [ws] authority DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ
      compute units: 3025 of 49850 (6%)
Total compute units: 3175
```

The percentage is now measured against the limit you set. The `49850` is the 50,000 you asked for
minus the 150 units the Compute Budget instruction itself used. Set the limit close to what the
program really needs, with some margin.

Ask Claude: "Did transaction `<signature>` run out of compute units, and how close was it?" The
tool is `tx_explain`.

## What is the address of this PDA?

Two tools, depending on what you know.

`pda derive` works from seeds you give it, offline. Seeds are typed: `string:`, `pubkey:`, and so
on. The program can be named from the workspace or given as an address.

```sh
solana-dx pda derive counter --seeds string:counter --seeds pubkey:<pubkey>
```

```text
CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw
bump 255
program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS (counter)
seeds:
  1. string "counter" -> 636f756e746572
  2. pubkey "DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ" -> b6f86356d1651e46a1fe6ef775448ddb94832a23c8aefe733bac8104aa0bd5e5
```

`pda idl` reads the seeds from the IDL, so you do not have to remember them. Name the program, the
instruction and the account:

```sh
solana-dx pda idl counter increment counter --accounts authority=<pubkey>
```

```text
CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw
bump 255
program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS
account counter of counter.increment
seeds:
  1. const "counter" -> 636f756e746572
  2. account authority = DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ -> b6f86356...
```

The result is the same address as the manual derivation. Compare it with the address in a failed
transaction to see a `ConstraintSeeds` mismatch.

If a seed is an argument, pass it with `--args name=value`. If it is a field of another account,
the tool reads that account from the local validator. The `create_note` instruction seeds its
`note` account with `counter.authority`:

```sh
solana-dx pda idl counter create_note note --accounts counter=<address>
```

```text
5jEWrL9ySQHWB6g3xNWP5CCB7nUYGje1VXqjx8FChhb2
bump 255
program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS
account note of counter.create_note
seeds:
  1. const "note" -> 6e6f7465
  2. account counter.authority (Counter) = DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ (read from CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw) -> b6f86356...
```

The `(read from ...)` part tells you the value came from the chain, not from your input. Without
`--accounts counter=<address>` the command stops and lists exactly what is missing:

```text
Cannot derive "note" of counter.create_note; missing inputs:
- account "counter": pass accounts: { "counter": "<pubkey>" } (MCP) or --accounts counter=<pubkey> (CLI)
```

Ask Claude: "What is the address of the `counter` account for `increment`, with authority
`<pubkey>`?" The tools are `pda_from_idl` (seeds from the IDL) and `pda_derive` (seeds you
give).

## How much rent does my account need?

From a size in bytes:

```sh
solana-dx rent 165
```

```text
2039280 lamports (0.00203928 SOL) for 165 bytes of data (from the validator at http://127.0.0.1:8899)
```

The size is the account data length, without the 128-byte storage overhead; the tool adds it. From
an account type in your IDL:

```sh
solana-dx rent --program counter --account Counter
```

```text
1273680 lamports (0.00127368 SOL) for 55 bytes of data (from the validator at http://127.0.0.1:8899)
account Counter: discriminator 8 + fields = fixed 55 bytes, plus 0 dynamic bytes
note: Counter has dynamic fields (name: String); the size is the fixed 55 bytes (including 4-byte length prefixes) plus dynamicBytes=0. Pass dynamicBytes with the expected content length to include them.
```

`Counter` has a `String` field, so 55 bytes is only the fixed part. Add the room you plan to use
with `--dynamic-bytes`. The example program allocates 32 bytes for the name, and the account made
earlier is indeed 87 bytes (see [below](#what-is-stored-in-this-account)).

```sh
solana-dx rent --program counter --account Counter --dynamic-bytes 32
```

A zero-copy account has no dynamic fields. `Gauge` is 112 bytes including its 8-byte
discriminator:

```sh
solana-dx rent --program counter --account Gauge
```

```text
1670400 lamports (0.0016704 SOL) for 112 bytes of data (from the validator at http://127.0.0.1:8899)
account Gauge: discriminator 8 + fields = fixed 112 bytes
```

The number comes from the validator by default. If none answers, the tool falls back to an offline
estimate and says so. You can force either one with `--source rpc` or `--source estimate`:

```sh
solana-dx rent --program counter --account Note --dynamic-bytes 5 --source estimate
```

```text
1231920 lamports (0.00123192 SOL) for 49 bytes of data (estimated with default rent parameters)
account Note: discriminator 8 + fields = fixed 44 bytes, plus 5 dynamic bytes
rent: 3480 lamports/byte-year x 2 years, 128-byte overhead
```

The estimate uses the default rent parameters. On the validator used here both give the same
number, but a cluster with different parameters can differ, so prefer the validator value when you
have one and treat the estimate as an estimate.

Ask Claude: "How much rent does a `Note` account with a 5-character text need?" The tool is
`rent_calculate`.

## What is stored in this account?

`account` fetches the account from the validator and decodes it with your IDL.

```sh
solana-dx account <address>
```

For the `Counter`:

```text
Account CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw (slot 154)
  lamports:   1497401 (0.001497401 SOL)
  owner:      Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS (counter)
  executable: no
  space:      87 bytes
  rent:       rent-exempt (minimum 1496400 lamports = 0.0014964 SOL)
Decoded: counter::Counter (Anchor IDL)
  authority: DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ
  count: 15
  bump: 255
  limit: null
  name: alice
  (28 unused byte(s) after the decoded value)
```

The header gives the balance, owner and size, and whether the balance covers the rent-exempt
minimum. The decoded fields come from the account type that matches the discriminator. The
"unused bytes" line is the space left in the 32 bytes reserved for `name`.

A zero-copy account (`#[account(zero_copy)]`) is decoded the same way, including `u128`, signed
numbers and arrays:

```text
Decoded: counter::Gauge (Anchor IDL)
  kind: 7
  big: 1267650600228229401496703205379
  flags: 258
  total: 123456789
  owner: DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ
  samples: [1, 2, 3, 4, 5]
  last: -42
```

An account owned by an SPL Token or Token-2022 program is decoded as a mint or token account
without an IDL. An address that does not exist is reported as `exists: false`, which is the quick
way to check that an account was really created. An account owned by a program that is not in
your workspace is shown as a hex preview.

Ask Claude: "Decode the account `<address>` and tell me if it has enough rent." The tool is
`account_decode`.

## Events

Anchor events appear in a `Events` section of `tx`. A log event (`emit!`, written to the program
log as `Program data:`) is decoded from the log:

```text
Events (1):
  CounterIncremented {"counter":"CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw","count":"5"}

Logs (5 lines):
  Program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS invoke [1]
  Program log: Instruction: Increment
  Program data: 27W33Fg6csapKNdHGRJrRo2p+XbYR7T1Ik1pjliBBaqFFiOsE1VfggUAAAAAAAAA
  ...
```

An `emit_cpi!` event does not go through the log: the program calls itself and the event travels in
the inner instruction data. `tx` shows that inner call and decodes the event:

```text
  #0 counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) increment_cpi_event: success
      arg amount = 3
      [ws] authority DKEsr1UQbZNR47FxLJFMvvy79D6dh9NNzi2D5DkAaURJ
      [w-] counter CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw
      [--] event_authority B93vT9rYdZdXusQ26UURfUxAGTYEm1gQoTUMyQzd7Mfp
      [--] program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS
      compute units: 6872 of 200000 (3%)
      -> CPI counter (Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS) emit_cpi event

Events (1):
  CounterIncremented {"counter":"CPL2D8JDTGcq2d3TYGCyZrmKDSLZfsF4cVRWB21v8oFw","count":"15"}
```

Large numbers are printed as strings (`"count":"15"`) so they are not rounded.

Ask Claude: "Which events did transaction `<signature>` emit?" The tool is `tx_explain`.
