# Recorded transaction and account fixtures

`record.mjs` sends real transactions to a local `solana-test-validator` running the example
program in `examples/counter`, then writes the raw `getTransaction` / `getAccountInfo` results to
`test/fixtures/recorded/`. `test/recorded-fixtures.test.ts` runs them through the decoders.

`@solana/kit` is never installed in the repo or on the host: it is installed in the `/tmp` of a
throwaway `node:22-alpine` container. Only this folder (read-only) and the output folder are
mounted; the IDL is passed on stdin. Keypairs are generated in memory and never written.
Instruction data is built by hand (IDL discriminator + Borsh arguments).

## Cases

| File | Case | Expected result |
| --- | --- | --- |
| `01-initialize.json` | `initialize("alice")` | success, CPI to System `CreateAccount` |
| `02-increment.json` | `increment(5)` | success, `CounterIncremented` event |
| `03-increment-overflow.json` | `increment(u64::MAX)` | custom 6000 `Overflow` |
| `04-set-limit-too-high.json` | `set_limit(101)` | custom 6001 `LimitTooHigh` |
| `05-increment-wrong-authority.json` | another signer with alice's counter | Anchor 2006 `ConstraintSeeds` (Left/Right) |
| `06-increment-not-initialized.json` | counter PDA never initialized | Anchor 3012 `AccountNotInitialized` |
| `07-burn-compute.json` | `SetComputeUnitLimit(50000)` + `burn_compute(200)` | success |
| `08-burn-compute-exceeded.json` | `burn_compute(1000000)`, default budget | `ProgramFailedToComplete`, 200000 CU |
| `09-transfer-lamports.json` | `transfer_lamports(1000)` | success, CPI to System `Transfer` |
| `10-system-transfer-insufficient.json` | System `Transfer` above the balance | System custom 1 |
| `11-v0-lookup-table.json` | v0 + lookup table: `increment(7)` + `transfer_lamports(1)` | success, loaded writable + readonly |
| `12-increment-cpi-event.json` | `increment_cpi_event(3)` | success, `CounterIncremented` emitted by self-CPI (`emit_cpi!`) |
| `13-create-note.json` | `create_note("hello")` for alice's counter | success, PDA seeded by `counter.authority` (an account field) |
| `14-init-gauges.json` | `init_gauges()` | success, creates the zero-copy `Gauge` and `PackedGauge` |
| `account-counter.json` | alice's `Counter` account after cases 01-11 (taken before case 12) | `count` 12 |
| `account-note.json` | alice's `Note` account | `text` `"hello"` |
| `account-gauge.json` | alice's zero-copy `Gauge` (`repr(C)`, implicit padding) | `kind` 7, `big` 2^100 + 3, `flags` 0x0102, `total` 123456789, `samples` [1..5], `last` -42 |
| `account-packed-gauge.json` | alice's zero-copy `PackedGauge` (`repr(C, packed)`) | `kind` 9, `total` 42 |

Failing cases are sent with `skipPreflight: true` so they land on chain.

## Re-recording

Needs Docker, the validator image and a built `examples/counter` (`target/deploy/counter.so` and
`target/idl/counter.json`). From the repo root, in Git Bash (on Linux or macOS drop
`MSYS_NO_PATHCONV=1`):

```sh
# 1. Start the validator with the counter program (fresh ledger).
node src/cli/main.ts validator --workspace examples/counter --image solana-dx-validator:dev --detach --name solana-dx-rec

# 2. Wait until it answers.
until curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://127.0.0.1:8899 | grep -q ok; do sleep 1; done

# 3. Record. The second container shares the validator's network namespace; the validator binds
#    the container IP, so the script talks to http://$(hostname -i):8899.
rm -f test/fixtures/recorded/*.json
MSYS_NO_PATHCONV=1 docker run --rm -i --network container:solana-dx-rec \
  -v "$(pwd)/scripts/record-fixtures:/rec:ro" \
  -v "$(pwd)/test/fixtures/recorded:/out" \
  node:22-alpine sh -c 'cd /tmp && npm init -y >/dev/null && npm i --silent @solana/kit && cp /rec/record.mjs . && RPC_URL="http://$(hostname -i):8899" OUT_DIR=/out node record.mjs' \
  < examples/counter/target/idl/counter.json

# 4. Stop and remove the validator.
docker rm -f solana-dx-rec

# 5. Check.
node --test test/recorded-fixtures.test.ts
```

Every run uses fresh keypairs, so addresses, signatures, slots and blockhashes change; the tests
derive addresses from the fixtures instead of hard-coding them. If `examples/counter` changes, copy
its `Anchor.toml` and `target/idl/counter.json` to `test/fixtures/workspace-counter/` too.
