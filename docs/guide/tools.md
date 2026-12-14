# Tools reference

solana-dx has nine tools. Each one is available as an MCP tool and as a CLI command with the same inputs and the same result.

## How to read this page

- Each tool has an MCP name (for example `anchor_get_idl`) and a CLI command (for example `solana-dx idl`).
- Every input is an MCP argument (camelCase) and a CLI flag (kebab-case, so `rpcUrl` is `--rpc-url`). Some inputs can also be given as a positional argument; the usage line shows which.
- `--json` prints the structured result instead of the text summary.
- `--input '<json>'` passes the whole input as a JSON object, using the MCP argument names.
- Tools marked "offline" only read files in the workspace. Tools marked "needs the validator" call a local validator over JSON-RPC (default `http://127.0.0.1:8899`).
- Inputs marked as workspace-aware accept `--workspace`. Without it, the workspace is `SOLANA_DX_WORKSPACE`, then the nearest `Anchor.toml` above the working directory.
- `rpcUrl` only accepts local endpoints (`127.0.0.1`, `localhost`, `::1`) or the URL set in `SOLANA_DX_RPC_URL`. Configure remote endpoints with that variable.

Worked examples with real validator output are in [use-cases.md](use-cases.md). The examples below use the `examples/counter` workspace of this repository; `<workspace>` stands for its path.

| MCP name | CLI command | Needs |
| --- | --- | --- |
| `anchor_list_programs` | `solana-dx programs` | offline |
| `anchor_get_idl` | `solana-dx idl` | offline |
| `pda_derive` | `solana-dx pda derive` | offline |
| `pda_from_idl` | `solana-dx pda idl` | offline (validator for seeds that read another account) |
| `rent_calculate` | `solana-dx rent` | validator, with an offline estimate |
| `account_decode` | `solana-dx account` | validator |
| `tx_explain` | `solana-dx tx` | validator |
| `tx_failures` | `solana-dx failures` | validator |
| `tx_recent` | `solana-dx recent` | validator |

## anchor_list_programs

Lists the programs of an Anchor workspace with their addresses per cluster and whether a built IDL exists. Offline. Use it first to find program names.

```sh
solana-dx programs [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `workspace` | string | no | Path to the Anchor workspace. |

Output: `workspace`, `provider` (cluster and wallet from `Anchor.toml`), `programs` (each with `name`, `addresses` per cluster and `idl`, the IDL path or `null`) and `warnings` when there are any.

Errors: workspace errors, for example when no `Anchor.toml` is found.

```sh
solana-dx programs --workspace <workspace>
```

```text
Anchor workspace: <workspace>
Provider: cluster localnet, wallet ~/.config/solana/id.json
Programs (1):
  counter  IDL target/idl/counter.json  localnet Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS
```

## anchor_get_idl

Shows the IDL of a workspace program, read from `target/idl` (Anchor 0.30+ and legacy formats). Offline. By default it prints a summary; use `--section` and `--name` to look at one entry.

```sh
solana-dx idl <program> [--view summary|full] [--section <section>] [--name <name>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `program` | string | yes | Program name as listed by `programs`. Case-insensitive; `-` and `_` are equivalent. |
| `view` | `summary` or `full` | no | `summary` (default) gives readable names, signatures and PDA seeds. `full` returns the normalized IDL JSON. |
| `section` | `instructions`, `accounts`, `types`, `errors` or `events` | no | Limits the output to one section. Combine with `name` for a single entry. |
| `name` | string | no | Name of one entry, for example an instruction, a type or an error. Searched in `section` if given, otherwise in every section. |
| `workspace` | string | no | Path to the Anchor workspace. |

Output: the summary or entry as text, plus the structured IDL data (instructions with arguments, accounts, discriminators and PDA seeds; accounts, types, events and errors).

Errors you may see:

- `Program "<name>" not found in the workspace. Available: <names>.`
- ``No IDL found for "<name>". Run `anchor build` to generate target/idl/<name>.json.``
- `No instruction named "<name>" in <program>. Available instructions: <list>.` (the same form applies to accounts, types, errors and events)
- `Nothing named "<name>" in <program>. Available <list>.` when `section` is not given.

```sh
solana-dx idl counter --section instructions --name increment --workspace <workspace>
```

```text
counter instruction increment:
  increment(amount: u64)
    // Adds `amount` to the counter. Fails with `Overflow` (6000) on u64 overflow.
    accounts:
      authority (signer); relations: counter
      counter (writable, pda) seeds: "counter", account authority
```

## pda_derive

Derives a program-derived address with the canonical bump from a program id and typed seeds. Offline. The program can be a base58 address or the name of a workspace program.

```sh
solana-dx pda derive <program-id> --seeds <type:value> [--seeds <type:value> ...] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `programId` | string (max 64) | yes | Program id as a base58 address, or a workspace program name. The address is then read from the IDL or `Anchor.toml`. |
| `seeds` | array, max 15 | yes | Seeds in order. Each encodes to at most 32 bytes. |
| `seeds[].type` | enum | yes | How to encode the value; see the table below. |
| `seeds[].value` | string (max 128) | yes | The seed as text, interpreted according to `type`. |
| `workspace` | string | no | Path to the Anchor workspace. |

On the command line, repeat `--seeds` once per seed, in order, as `type:value`. In MCP, pass `[{"type": "string", "value": "vault"}]`. The limit is 15 seeds because the bump takes the 16th slot.

Seed types:

| Type | Alias | Value | Encoding |
| --- | --- | --- | --- |
| `string` | `str` | any text | UTF-8 bytes |
| `pubkey` | | base58 address | 32 bytes |
| `bool` | | `true` or `false` | 1 byte |
| `u8`, `u16`, `u32`, `u64`, `u128` | | decimal integer | little-endian, 1, 2, 4, 8 and 16 bytes |
| `i8`, `i16`, `i32`, `i64`, `i128` | | decimal integer | little-endian two's complement, same sizes |
| `bytes_hex` | `hex` | hex string | the bytes as given |
| `bytes_base58` | `b58` | base58 string | the decoded bytes |

Output: `address`, `bump`, `programId` and `seeds` (each with `type`, `value` and the encoded `hex`).

Errors you may see:

- `Too many seeds: got <n>, the maximum is 15 (the bump uses the 16th slot).`
- `Seed <n> (<type>): <reason>` when a value does not fit its type.
- `Seed <n> (<type>) is <bytes> bytes; each seed can be at most 32 bytes.`
- `Invalid seed "<text>": expected "type:value", ...` for a malformed `--seeds` flag.
- `"<name>" is neither a program address nor a workspace program. ...`

```sh
solana-dx pda derive counter --seeds string:counter --seeds pubkey:11111111111111111111111111111111 --workspace <workspace>
```

```text
A2aEMKy4VU6MNUfDLpkBBd7o1mtP1WcBTLPesTHJAH1Q
bump 255
program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS (counter)
seeds:
  1. string "counter" -> 636f756e746572
  2. pubkey "11111111111111111111111111111111" -> 0000000000000000000000000000000000000000000000000000000000000000
```

## pda_from_idl

Derives the address of an instruction account from the PDA seeds declared in the IDL. It resolves constant seeds, instruction arguments, other accounts (including fixed addresses and nested PDAs) and the seed program. Offline, except for seeds that read a field of another account: those read it from the validator.

```sh
solana-dx pda idl <program> <instruction> <account> [--args <name=value> ...] [--accounts <name=pubkey> ...] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `program` | string | yes | Name of the program in the workspace. |
| `instruction` | string | yes | Instruction name as in the IDL. snake_case and camelCase are both accepted. |
| `account` | string | yes | Account to derive: its name, or its dotted path for accounts inside a composite, for example `vault_accounts.vault`. |
| `args` | object of strings | no | Values for argument seeds, keyed by seed path. Integers in decimal, bools as `true` or `false`, pubkeys in base58, byte arrays in hex. |
| `accounts` | object of strings | no | Base58 pubkeys for account seeds, keyed by account path or name. |
| `workspace` | string | no | Path to the Anchor workspace. |

On the command line, `--args` and `--accounts` are repeatable and take `name=value`, for example `--args vault_id=7` or `--accounts authority=<pubkey>`. In MCP they are objects: `{"authority": "<pubkey>"}`.

Output: `address`, `bump`, `program`, `instruction`, `account` and `seeds` (each with `kind` of `const`, `arg` or `account`, a `description` and the encoded `hex`).

Errors you may see:

- `Cannot derive "<account>" of <program>.<instruction>; missing inputs:` followed by one line per value to pass, with the exact flag.
- `Instruction "<name>" not found in <program>. Instructions: <list>.`
- `Account "<name>" not found in instruction "<instruction>". PDA accounts: <list>.`
- `Account "<name>" is ambiguous in "<instruction>": <paths>. Use the full path.`
- `Account "<path>" of "<instruction>" has no PDA seeds in the IDL. PDA accounts: <list>.`
- `Invalid value for arg "<path>" (<type>): <reason>`
- `Invalid pubkey for account "<name>": <reason>`

```sh
solana-dx pda idl counter increment counter --accounts authority=11111111111111111111111111111111 --workspace <workspace>
```

```text
A2aEMKy4VU6MNUfDLpkBBd7o1mtP1WcBTLPesTHJAH1Q
bump 255
program Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS
account counter of counter.increment
seeds:
  1. const "counter" -> 636f756e746572
  2. account authority = 11111111111111111111111111111111 -> 0000000000000000000000000000000000000000000000000000000000000000
```

If you leave out `--accounts`, the error lists what is missing:

```text
Cannot derive "counter" of counter.initialize; missing inputs:
- account "authority": pass accounts: { "authority": "<pubkey>" } (MCP) or --accounts authority=<pubkey> (CLI)
```

## rent_calculate

Computes the rent-exempt minimum for an account, from a data length or from an IDL account's estimated size. By default it asks the validator and falls back to an offline estimate with the default rent parameters when no validator answers.

```sh
solana-dx rent [<bytes>] [--program <program> --account <account>] [--dynamic-bytes <n>] [--source auto|rpc|estimate] [--rpc-url <url>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `bytes` | integer, 0 to 10485760 | one of | Account data length in bytes, without the 128-byte storage overhead. Use this or `program` and `account`, not both. |
| `program` | string | with `account` | Workspace program whose IDL defines the account. |
| `account` | string | with `program` | Account type name from the IDL, for example `Counter`. |
| `dynamicBytes` | integer, 0 to 10485760 | no | Extra bytes for dynamic fields (`String`, `Vec`, `bytes`), for example the expected string length. Account mode only. Default 0. |
| `source` | `auto`, `rpc` or `estimate` | no | `auto` (default) asks the RPC and falls back to the estimate if it is unreachable. `rpc` fails if the RPC does not answer. `estimate` never calls the RPC. |
| `rpcUrl` | string (max 512) | no | JSON-RPC endpoint; local only. Defaults to `SOLANA_DX_RPC_URL`, then `http://127.0.0.1:8899`. |
| `workspace` | string | no | Path to the Anchor workspace. |

Output: `dataLen`, `lamports`, `sol`, `estimated` (true when computed offline), `source`, `rentParams`, `notes`, and in account mode the size breakdown of the account.

Errors you may see:

- `Pass either bytes, or program and account, not both.`
- `Pass bytes (e.g. 165), or program and account (e.g. program counter, account Counter).`
- `Pass both program and account (missing program).` (or `account`)
- `dynamicBytes only applies with program and account; with bytes, include those bytes in bytes.`
- With `--source rpc`, the RPC error when the validator does not answer.

```sh
solana-dx rent --program counter --account Counter --source estimate --workspace <workspace>
```

```text
1273680 lamports (0.00127368 SOL) for 55 bytes of data (estimated with default rent parameters)
account Counter: discriminator 8 + fields = fixed 55 bytes, plus 0 dynamic bytes
rent: 3480 lamports/byte-year x 2 years, 128-byte overhead
note: Counter has dynamic fields (name: String); the size is the fixed 55 bytes (including 4-byte length prefixes) plus dynamicBytes=0. Pass dynamicBytes with the expected content length to include them.
```

The result is marked as estimated whenever it did not come from the validator.

## account_decode

Fetches one account over JSON-RPC and decodes it. It uses the workspace IDL when the owner is a workspace program, decodes SPL Token and Token-2022 mints and token accounts, and otherwise shows a raw hex preview. Needs the validator. Read-only.

```sh
solana-dx account <address> [--rpc-url <url>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `address` | string (32 to 44 characters) | yes | Base58 address of the account. |
| `workspace` | string | no | Path to the Anchor workspace. |
| `rpcUrl` | string (max 512) | no | JSON-RPC endpoint; local only. |

Output: `address`, `slot`, `exists`, `lamports`, `sol`, `owner`, `ownerName`, `executable`, `space`, `rentExemptMinimum`, `rentExempt`, and either `decoded` (kind `anchor`, `spl-token-mint` or `spl-token-account`) or `raw` (`length`, `hexPreview` of the first 256 bytes, `truncated`). `notes` explains why an account was shown raw or did not match its IDL. The decoded value has a total size budget of about 512K characters (524288). When it is reached, later values are replaced by the marker `… output truncated (budget of 524288 characters reached)`, the decoded `warnings` include `output truncated: the decoded value reached the budget of 524288 characters; later values were replaced by a marker`, and the structured result has `truncated: true`. A missing account is reported as `exists: false`, not as an error.

Errors you may see:

- The RPC error when the validator is not reachable.
- `unexpected RPC response: <reason>` when the answer does not have the expected shape.
- `rpcUrl only accepts local endpoints (127.0.0.1, localhost, ::1) or the URL set in SOLANA_DX_RPC_URL; ...`
- An invalid address error from the address parser.

```sh
solana-dx account <address>
```

See [use-cases.md](use-cases.md) for decoded output.

## tx_explain

Fetches a transaction by signature and explains it: the error (instruction, program, custom code mapped to the IDL, Anchor or native program errors, Anchor account and left/right values), each instruction decoded with the workspace IDLs, compute units per instruction with a warning near the limit, Anchor events and the program log. Needs the validator. Read-only.

```sh
solana-dx tx <signature> [--rpc-url <url>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `signature` | base58 string (64 to 88 characters) | yes | Transaction signature. |
| `workspace` | string | no | Path to the Anchor workspace. |
| `rpcUrl` | string (max 512) | no | JSON-RPC endpoint; local only. |

Output: the explanation as text, plus the structured `signature`, `status`, `slot`, `fee`, `error`, `instructions` (with decoded arguments, named accounts, inner calls), `computeUnits`, `events`, `logs` and `warnings`. Writable and signer flags are as declared in the message; the runtime may demote some accounts. Events are decoded from the program log and, for `emit_cpi!`, from inner instruction data; each is marked "via CPI" or "from logs". Large values and long outputs are cut and marked. Decoded instruction arguments and events share the same size budget of about 512K characters, with the same marker and a warning when it is reached.

Errors you may see:

- `Transaction not found: <signature> at <url> (local validators keep a limited history; it may have been reset)`
- The RPC error when the validator is not reachable.

```sh
solana-dx tx <signature>
```

See [use-cases.md](use-cases.md) for a failed and a successful transaction explained.

## tx_failures

Lists the most recent failed transactions that involve a program, scanning its last 200 signatures. Needs the validator. Read-only. Use `tx` on a signature for details.

```sh
solana-dx failures <program> [--limit <n>] [--rpc-url <url>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `program` | string (1 to 64 characters) | yes | Workspace program name or program address (base58). |
| `limit` | integer, 1 to 50 | no | Maximum number of failures to list. Default 10. |
| `workspace` | string | no | Path to the Anchor workspace. |
| `rpcUrl` | string (max 512) | no | JSON-RPC endpoint; local only. |

Output: `program`, `address`, `scanned` (signatures looked at) and `failures`, newest first, each with `signature`, `slot`, `blockTime` and `error`.

Errors you may see:

- ``No address known for "<name>": add it to Anchor.toml or the IDL.``
- The workspace errors from `anchor_get_idl` when the name is not a workspace program.
- The RPC error when the validator is not reachable.

```sh
solana-dx failures counter --limit 5
```

See [use-cases.md](use-cases.md) for sample output.

## tx_recent

Lists the most recent transactions that involve a program, newest first, scanning its last 200 signatures. Filter by status. Because only those 200 signatures are checked, a filter can return fewer rows than `limit` on a busy program; `scanned` shows how many were checked. Needs the validator. Read-only. Use `tx` on a signature for details.

```sh
solana-dx recent <program> [--status all|success|failed] [--limit <n>] [--rpc-url <url>] [--workspace <workspace>]
```

| Input | Type | Required | Description |
| --- | --- | --- | --- |
| `program` | string (1 to 64 characters) | yes | Workspace program name or program address (base58). |
| `status` | `all`, `success` or `failed` | no | Which transactions to list. Default `all`. |
| `limit` | integer, 1 to 50 | no | Maximum number of transactions to list. Default 10. |
| `workspace` | string | no | Path to the Anchor workspace. |
| `rpcUrl` | string (max 512) | no | JSON-RPC endpoint; local only. |

Output: `program`, `address`, `status`, `scanned` (signatures looked at) and `transactions`, newest first, each with `signature`, `slot`, `blockTime`, `status` (`success` or `failed`) and, for failed ones, `error`.

Errors you may see:

- ``No address known for "<name>": add it to Anchor.toml or the IDL.``
- The workspace errors from `anchor_get_idl` when the name is not a workspace program.
- The RPC error when the validator is not reachable.

```sh
solana-dx recent counter --status failed --limit 5
```

`tx_failures` is the same list restricted to failed transactions.

## Guided mode

Run `solana-dx` with no arguments in an interactive terminal to start guided mode. It lists the tools, asks you to pick one by number or command, then asks for each input in turn (required inputs first), suggesting workspace program names where it can. It prints the result and the equivalent command, so you can repeat it in a script. The command is quoted for PowerShell on Windows and for POSIX shells elsewhere, so it pastes correctly in either. On Windows the printed command is tested against Windows PowerShell 5.1, the default shell. In PowerShell 7 most commands paste the same way; values with double quotes (such as JSON for `--input`) or `--%` may need their quotes adjusted. Press Ctrl+D to exit.

Guided mode needs a terminal. Without one, `solana-dx` with no arguments prints the help instead.
