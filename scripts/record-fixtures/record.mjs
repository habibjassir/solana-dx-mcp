// Records real transaction and account fixtures from a local solana-test-validator running the
// example counter program (examples/counter). Runs only inside a throwaway Docker container with
// @solana/kit installed in the container's /tmp (see README.md).
//
// Input:  the counter IDL on stdin (instruction and account discriminators come from it).
// Env:    RPC_URL (validator JSON-RPC), OUT_DIR (mounted output folder).
// Output: one JSON file per case in OUT_DIR, plus account-counter.json, account-note.json,
//         account-gauge.json and account-packed-gauge.json. A summary goes to stderr.
//
// Keypairs are generated in memory and never written anywhere. Instruction data is built by hand
// (8-byte discriminator from the IDL + Borsh arguments); no Anchor client is used.
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const OUT_DIR = process.env.OUT_DIR ?? "/out";
const ANCHOR_VERSION = "1.0.2";

const idl = JSON.parse(readFileSync(0, "utf8"));
const PROGRAM_ID = address(idl.address);
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");
const ALT_PROGRAM = address("AddressLookupTab1e1111111111111111111111111");
const U64_MAX = (1n << 64n) - 1n;

const log = (...args) => console.error(...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------
// JSON-RPC over fetch (raw results, so recorded JSON is exactly what the validator returned).

let rpcId = 0;
async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

async function waitForSignature(signature, timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
    const status = value[0];
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return status;
    await sleep(400);
  }
  throw new Error(`timed out waiting for ${signature}`);
}

async function airdrop(addr, lamports) {
  const sig = await rpc("requestAirdrop", [addr, lamports, { commitment: "confirmed" }]);
  await waitForSignature(sig);
}

async function getTransaction(signature) {
  for (let i = 0; i < 50; i++) {
    const tx = await rpc("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
    if (tx) return tx;
    await sleep(400);
  }
  throw new Error(`getTransaction returned null for ${signature}`);
}

async function waitForNextSlot() {
  const start = await rpc("getSlot", [{ commitment: "confirmed" }]);
  while ((await rpc("getSlot", [{ commitment: "confirmed" }])) <= start) await sleep(200);
}

// ------------------------------------------------------------------------------------------------
// Instruction data.

const addressEncoder = getAddressEncoder();
const utf8 = (s) => new TextEncoder().encode(s);

function discriminator(name) {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction ${name} not in IDL`);
  return Uint8Array.from(ix.discriminator);
}
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
function u8(v) {
  return Uint8Array.of(v);
}
function u32(v) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}
function u64(v) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return b;
}
function borshString(s) {
  const bytes = utf8(s);
  return concat(u32(bytes.length), bytes);
}

const signerMeta = (signer, writable) => ({
  address: signer.address,
  role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  signer,
});
const writableMeta = (addr) => ({ address: addr, role: AccountRole.WRITABLE });
const readonlyMeta = (addr) => ({ address: addr, role: AccountRole.READONLY });

async function pda(...seeds) {
  const [address_] = await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds });
  return address_;
}
const counterPda = (authority) => pda(utf8("counter"), addressEncoder.encode(authority));
// create_note seeds with the `authority` field stored in the counter account.
const notePda = (counterAuthority) => pda(utf8("note"), addressEncoder.encode(counterAuthority));
const gaugePda = (authority) => pda(utf8("gauge"), addressEncoder.encode(authority));
const packedGaugePda = (authority) => pda(utf8("packed"), addressEncoder.encode(authority));
// `#[event_cpi]` appends `event_authority` (PDA of "__event_authority") and `program` (this program).
const EVENT_AUTHORITY = await pda(utf8("__event_authority"));

const ix = {
  initialize: (authority, counter, name) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, true), writableMeta(counter), readonlyMeta(SYSTEM_PROGRAM)],
    data: concat(discriminator("initialize"), borshString(name)),
  }),
  increment: (authority, counter, amount) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, false), writableMeta(counter)],
    data: concat(discriminator("increment"), u64(amount)),
  }),
  setLimit: (authority, counter, limit) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, false), writableMeta(counter)],
    data: concat(discriminator("set_limit"), u8(limit)),
  }),
  burnCompute: (authority, iterations) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, false)],
    data: concat(discriminator("burn_compute"), u32(iterations)),
  }),
  transferLamports: (authority, counter, amount) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, true), writableMeta(counter), readonlyMeta(SYSTEM_PROGRAM)],
    data: concat(discriminator("transfer_lamports"), u64(amount)),
  }),
  incrementCpiEvent: (authority, counter, amount) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, false), writableMeta(counter), readonlyMeta(EVENT_AUTHORITY), readonlyMeta(PROGRAM_ID)],
    data: concat(discriminator("increment_cpi_event"), u64(amount)),
  }),
  createNote: (payer, counter, note, text) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(payer, true), readonlyMeta(counter), writableMeta(note), readonlyMeta(SYSTEM_PROGRAM)],
    data: concat(discriminator("create_note"), borshString(text)),
  }),
  initGauges: (authority, gauge, packedGauge) => ({
    programAddress: PROGRAM_ID,
    accounts: [signerMeta(authority, true), writableMeta(gauge), writableMeta(packedGauge), readonlyMeta(SYSTEM_PROGRAM)],
    data: discriminator("init_gauges"),
  }),
  // Compute Budget: SetComputeUnitLimit = tag 2, u32 units.
  setComputeUnitLimit: (units) => ({ programAddress: COMPUTE_BUDGET, accounts: [], data: concat(u8(2), u32(units)) }),
  // System: Transfer = u32 tag 2, u64 lamports.
  systemTransfer: (from, to, lamports) => ({
    programAddress: SYSTEM_PROGRAM,
    accounts: [signerMeta(from, true), writableMeta(to)],
    data: concat(u32(2), u64(lamports)),
  }),
  // Address Lookup Table: CreateLookupTable = u32 tag 0, u64 recent_slot, u8 bump.
  createLookupTable: (table, authority, recentSlot, bump) => ({
    programAddress: ALT_PROGRAM,
    accounts: [writableMeta(table), signerMeta(authority, false), signerMeta(authority, true), readonlyMeta(SYSTEM_PROGRAM)],
    data: concat(u32(0), u64(recentSlot), u8(bump)),
  }),
  // ExtendLookupTable = u32 tag 2, u64 count, 32-byte addresses.
  extendLookupTable: (table, authority, addresses) => ({
    programAddress: ALT_PROGRAM,
    accounts: [writableMeta(table), signerMeta(authority, false), signerMeta(authority, true), readonlyMeta(SYSTEM_PROGRAM)],
    data: concat(u32(2), u64(addresses.length), ...addresses.map((a) => addressEncoder.encode(a))),
  }),
};

// ------------------------------------------------------------------------------------------------
// Sending.

async function send(feePayer, instructions, { skipPreflight = false, version = "legacy", lookupTables } = {}) {
  const { value: blockhash } = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
  let message = pipe(
    createTransactionMessage({ version }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: blockhash.blockhash, lastValidBlockHeight: BigInt(blockhash.lastValidBlockHeight) },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  if (lookupTables) message = compressTransactionMessageUsingAddressLookupTables(message, lookupTables);
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  await rpc("sendTransaction", [
    getBase64EncodedWireTransaction(signed),
    { encoding: "base64", skipPreflight, preflightCommitment: "confirmed", maxRetries: 5 },
  ]);
  await waitForSignature(signature);
  return signature;
}

const agave = (await rpc("getVersion"))["solana-core"];
const summary = [];

async function record(nn, name, signature, expectFailure) {
  const tx = await getTransaction(signature);
  const failed = tx.meta?.err != null;
  if (failed !== expectFailure) {
    throw new Error(`${name}: expected ${expectFailure ? "failure" : "success"}, got err=${JSON.stringify(tx.meta?.err)}`);
  }
  const file = `${String(nn).padStart(2, "0")}-${name}.json`;
  const out = { _recorded: { agave, anchor: ANCHOR_VERSION, case: name }, transaction: tx };
  writeFileSync(path.join(OUT_DIR, file), `${JSON.stringify(out, null, 2)}\n`);
  summary.push({ file, err: tx.meta?.err ?? null, cu: tx.meta?.computeUnitsConsumed ?? null });
  log(`${file}: err=${JSON.stringify(tx.meta?.err ?? null)} cu=${tx.meta?.computeUnitsConsumed}`);
}

// ------------------------------------------------------------------------------------------------
// Cases.

const alice = await generateKeyPairSigner(); // authority of the recorded counter
const bob = await generateKeyPairSigner(); // signs with alice's counter (wrong signer)
const carol = await generateKeyPairSigner(); // never initializes her counter
await airdrop(alice.address, 10_000_000_000);
await airdrop(bob.address, 1_000_000_000);
await airdrop(carol.address, 1_000_000_000);

const aliceCounter = await counterPda(alice.address);
const carolCounter = await counterPda(carol.address);

// 1. initialize("alice"): init creates the PDA through a CPI to the System Program.
await record(1, "initialize", await send(alice, [ix.initialize(alice, aliceCounter, "alice")]), false);

// 2. increment(5): emits CounterIncremented.
await record(2, "increment", await send(alice, [ix.increment(alice, aliceCounter, 5)]), false);

// 3. increment(u64::MAX): checked_add fails -> custom 6000 Overflow.
await record(3, "increment-overflow", await send(alice, [ix.increment(alice, aliceCounter, U64_MAX)], { skipPreflight: true }), true);

// 4. set_limit(101) -> custom 6001 LimitTooHigh.
await record(4, "set-limit-too-high", await send(alice, [ix.setLimit(alice, aliceCounter, 101)], { skipPreflight: true }), true);

// 5. bob signs increment with alice's counter -> Anchor constraint error (seeds / has_one).
await record(5, "increment-wrong-authority", await send(bob, [ix.increment(bob, aliceCounter, 1)], { skipPreflight: true }), true);

// 6. increment on carol's counter PDA that was never initialized -> 3012 AccountNotInitialized.
await record(6, "increment-not-initialized", await send(carol, [ix.increment(carol, carolCounter, 1)], { skipPreflight: true }), true);

// 7. SetComputeUnitLimit + burn_compute(200): succeeds, CU lines in the log.
await record(7, "burn-compute", await send(alice, [ix.setComputeUnitLimit(50_000), ix.burnCompute(alice, 200)]), false);

// 8. burn_compute(1_000_000) with the default budget: runs out of compute units (Agave 4.5 reports
// the instruction error as ProgramFailedToComplete, with "exceeded CUs meter" in the log).
await record(8, "burn-compute-exceeded", await send(alice, [ix.burnCompute(alice, 1_000_000)], { skipPreflight: true }), true);

// 9. transfer_lamports(1000): CPI to the System Program.
await record(9, "transfer-lamports", await send(alice, [ix.transferLamports(alice, aliceCounter, 1000)]), false);

// 10. System transfer above the balance: native error, no "Program log:" lines.
const sink = await generateKeyPairSigner();
await record(
  10,
  "system-transfer-insufficient",
  await send(carol, [ix.systemTransfer(carol, sink.address, 1_000_000_000_000)], { skipPreflight: true }),
  true,
);

// 11. v0 transaction through an address lookup table: increment + transfer_lamports, with the
// counter (writable) and the System Program (readonly account) loaded from the table.
// The recent slot must be in the SlotHashes sysvar of the bank that runs the instruction; take the
// slot just before the confirmed one and retry with a fresh slot if preflight rejects it.
let table;
for (let attempt = 1; ; attempt++) {
  const recentSlot = BigInt(await rpc("getSlot", [{ commitment: "confirmed" }])) - 1n;
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: ALT_PROGRAM,
    seeds: [addressEncoder.encode(alice.address), u64(recentSlot)],
  });
  try {
    await send(alice, [ix.createLookupTable(pda, alice, recentSlot, bump)]);
    table = pda;
    break;
  } catch (err) {
    if (attempt >= 5) throw err;
    log(`CreateLookupTable attempt ${attempt} failed, retrying: ${err.message.slice(0, 120)}`);
    await waitForNextSlot();
  }
}
await send(alice, [ix.extendLookupTable(table, alice, [aliceCounter, SYSTEM_PROGRAM])]);
await waitForNextSlot();
await waitForNextSlot();
await record(
  11,
  "v0-lookup-table",
  await send(alice, [ix.increment(alice, aliceCounter, 7), ix.transferLamports(alice, aliceCounter, 1)], {
    version: 0,
    lookupTables: { [table]: [aliceCounter, SYSTEM_PROGRAM] },
  }),
  false,
);

async function recordAccount(name, addr) {
  const account = await rpc("getAccountInfo", [addr, { encoding: "base64", commitment: "confirmed" }]);
  if (!account?.value) throw new Error(`${name}: account ${addr} not found`);
  writeFileSync(
    path.join(OUT_DIR, `${name}.json`),
    `${JSON.stringify({ _recorded: { agave, anchor: ANCHOR_VERSION, case: name, address: addr }, account }, null, 2)}\n`,
  );
  log(`${name}.json: ${addr} space=${account.value.space}`);
}

// Counter account after cases 1-11 (count 12), taken before case 12 increments it again.
await recordAccount("account-counter", aliceCounter);

// 12. increment_cpi_event(3): the event is emitted through a self-CPI (inner instruction signed by
// the event authority PDA) instead of a "Program data:" log line.
await record(12, "increment-cpi-event", await send(alice, [ix.incrementCpiEvent(alice, aliceCounter, 3)]), false);

// 13. create_note("hello"): the note PDA is seeded by alice's counter.authority (an account field).
const aliceNote = await notePda(alice.address);
await record(13, "create-note", await send(alice, [ix.createNote(alice, aliceCounter, aliceNote, "hello")]), false);

// 14. init_gauges(): creates the zero-copy accounts (C layout with padding, and packed).
const aliceGauge = await gaugePda(alice.address);
const alicePackedGauge = await packedGaugePda(alice.address);
await record(14, "init-gauges", await send(alice, [ix.initGauges(alice, aliceGauge, alicePackedGauge)]), false);

await recordAccount("account-note", aliceNote);
await recordAccount("account-gauge", aliceGauge);
await recordAccount("account-packed-gauge", alicePackedGauge);
log(JSON.stringify(summary));
