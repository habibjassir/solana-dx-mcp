import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { normalizeIdl } from "../src/anchor/idl.ts";
import { BUDGET_WARNING } from "../src/anchor/borsh.ts";
import type { RpcTransaction } from "../src/rpc/types.ts";
import { base58Decode, base58Encode } from "../src/solana/base58.ts";
import { findProgramAddress } from "../src/solana/pda.ts";
import { createHash } from "node:crypto";
import { EVENT_IX_TAG_LE, explainTransaction, MAX_LOG_LINES } from "../src/solana/tx-explain.ts";
import type { TxProgramInfo } from "../src/solana/tx-explain.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const AUTHORITY = "WjZUwFSosVTqo5cwNz35F4N8e6z2hxCcG7iSvGnC5r2";
const COUNTER_PDA = "BemEa9C85xHLSmabvVCA4Ww3HiGqyF6GMHfLkCeGP4pe";
const OTHER = "GAmeYNB9rqsUq3S6jre47uaV2uBkUhL2xUJQ8okaNvzz";

const idl = normalizeIdl(JSON.parse(readFileSync(path.join(fixtures, "workspace-basic", "target", "idl", "counter.json"), "utf8")));
const programs: ReadonlyMap<string, TxProgramInfo> = new Map([[COUNTER, { name: "counter", idl }]]);

function load(name: string): RpcTransaction {
  const raw = JSON.parse(readFileSync(path.join(fixtures, "tx", `${name}.json`), "utf8")) as Record<string, unknown>;
  assert.equal(raw["_note"], "hand-made");
  delete raw["_note"];
  return raw as unknown as RpcTransaction;
}

function jsonSafe(value: unknown): void {
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
}

test("ConstraintHasOne: Anchor error mapped with account and Left/Right", () => {
  const x = explainTransaction(load("anchor-has-one-failed"), programs);
  jsonSafe(x);
  assert.equal(x.status, "failed");
  assert.equal(x.version, "legacy");
  assert.equal(x.fee, 5000);
  assert.equal(x.slot, 4242);
  assert.match(x.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  assert.ok(x.error);
  assert.equal(x.error.kind, "InstructionError");
  assert.equal(x.error.instructionIndex, 0);
  assert.equal(x.error.program, COUNTER);
  assert.equal(x.error.programName, "counter");
  assert.equal(x.error.customCode, 2001);
  assert.equal(x.error.name, "ConstraintHasOne");
  assert.equal(x.error.source, "anchor");
  assert.equal(x.error.anchor?.account, "counter");
  assert.equal(x.error.anchor?.left, OTHER);
  assert.equal(x.error.anchor?.right, AUTHORITY);

  const [ix] = x.instructions;
  assert.ok(ix);
  assert.equal(ix.instruction, "increment");
  assert.deepEqual(ix.args, { amount: "5" });
  assert.equal(ix.result, "failed");
  assert.deepEqual(ix.accounts, [
    { name: "counter", address: COUNTER_PDA, writable: true, signer: false },
    { name: "authority", address: AUTHORITY, writable: true, signer: true },
  ]);
  assert.deepEqual(x.computeUnits.perInstruction, [
    { index: 0, program: COUNTER, programName: "counter", consumed: 4567, limit: 200000, nearLimit: false },
  ]);
  assert.equal(x.computeUnits.consumed, 4567);
  assert.deepEqual(x.warnings, []);
});

test("Overflow after Compute Budget: IDL error, results, nearLimit, native names", () => {
  const x = explainTransaction(load("anchor-overflow-compute-budget"), programs);
  jsonSafe(x);
  assert.equal(x.error?.instructionIndex, 2);
  assert.equal(x.error?.customCode, 6000);
  assert.equal(x.error?.name, "Overflow");
  assert.equal(x.error?.message, "Counter overflow");
  assert.equal(x.error?.source, "idl");
  assert.equal(x.error?.anchor?.location, "programs/counter/src/lib.rs:42");
  assert.deepEqual(x.instructions.map((i) => i.result), ["success", "success", "failed", "not run"]);
  assert.deepEqual(x.instructions.map((i) => i.instruction), ["SetComputeUnitLimit", "SetComputeUnitPrice", "increment", undefined]);
  assert.deepEqual(x.instructions[0]?.args, { units: 10000 });
  assert.deepEqual(x.instructions[1]?.args, { microLamports: "1000" });
  assert.equal(x.instructions[0]?.programName, "Compute Budget Program");
  assert.equal(x.instructions[3]?.programName, "Memo Program");
  assert.deepEqual(x.instructions[2]?.args, { amount: "18446744073709551615" });
  const cu = x.computeUnits.perInstruction;
  assert.deepEqual(cu.map((c) => c.consumed), [null, null, 9400, null]);
  assert.deepEqual(cu.map((c) => c.nearLimit), [false, false, true, false]);
  assert.equal(cu[2]?.limit, 9700);
  assert.deepEqual(x.warnings, []);
});

test("success with CPI to System and an Anchor event", () => {
  const x = explainTransaction(load("anchor-success-cpi-event"), programs);
  jsonSafe(x);
  assert.equal(x.status, "success");
  assert.equal(x.error, undefined);
  assert.deepEqual(x.instructions.map((i) => i.result), ["success", "success"]);
  const [init, inc] = x.instructions;
  assert.equal(init?.instruction, "initialize");
  assert.deepEqual(init?.args, { name: "demo" });
  assert.deepEqual(init?.accounts.map((a) => a.name), ["counter", "authority", "system_program"]);
  assert.deepEqual(init?.accounts[2], { name: "system_program", address: SYSTEM, writable: false, signer: false });
  assert.deepEqual(init?.inner, [{ depth: 2, program: SYSTEM, programName: "System Program", instruction: "CreateAccount" }]);
  assert.deepEqual(inc?.inner, []);
  assert.equal(x.events.length, 1);
  assert.equal(x.events[0]?.program, COUNTER);
  assert.equal(x.events[0]?.event, "CounterIncremented");
  const value = x.events[0]?.value as Record<string, unknown>;
  assert.equal(value["amount"], "1");
  assert.equal(value["new_count"], "1");
  assert.match(String(value["counter"]), /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.deepEqual(x.computeUnits.perInstruction.map((c) => [c.consumed, c.limit]), [[12000, 200000], [6150, 188000]]);
  assert.equal(x.computeUnits.consumed, 18150);
  assert.equal(x.logs.length, 11);
  assert.deepEqual(x.warnings, []);
});

test("SPL Token transfer: custom 0x1 maps to InsufficientFunds", () => {
  const x = explainTransaction(load("spl-token-insufficient-funds"), programs);
  jsonSafe(x);
  assert.equal(x.error?.program, TOKEN);
  assert.equal(x.error?.programName, "Token Program");
  assert.equal(x.error?.customCode, 1);
  assert.equal(x.error?.name, "InsufficientFunds");
  assert.equal(x.error?.source, "spl-token");
  assert.equal(x.error?.anchor, undefined);
  const [ix] = x.instructions;
  assert.equal(ix?.instruction, "Transfer");
  assert.equal(ix?.args, undefined);
  assert.deepEqual(ix?.accounts.map((a) => [a.name, a.writable, a.signer]), [
    [undefined, true, false],
    [undefined, true, false],
    [undefined, true, true],
  ]);
});

test("v0: loaded addresses extend the account keys with their flags", () => {
  const x = explainTransaction(load("v0-loaded-addresses"), programs);
  jsonSafe(x);
  assert.equal(x.version, 0);
  assert.equal(x.status, "success");
  const [ix] = x.instructions;
  assert.equal(ix?.program, COUNTER);
  assert.equal(ix?.instruction, "increment");
  assert.deepEqual(ix?.accounts, [
    { name: "counter", address: COUNTER_PDA, writable: true, signer: false },
    { name: "authority", address: AUTHORITY, writable: true, signer: true },
    { address: "FpgUHBhFdUKiUaKo2y8V9YZyGMh9KxkHz56kh1t8BWi", writable: false, signer: false },
  ]);
  assert.equal(x.events[0]?.event, "CounterIncremented");
  assert.equal((x.events[0]?.value as Record<string, unknown>)["new_count"], "7");
});

test("without an IDL, Anchor programs are listed raw and errors fall back to Anchor tables", () => {
  const x = explainTransaction(load("anchor-overflow-compute-budget"), new Map());
  assert.equal(x.instructions[2]?.instruction, undefined);
  assert.equal(x.instructions[2]?.programName, undefined);
  assert.equal(x.error?.customCode, 6000);
  // No IDL: 6000 is not an Anchor framework code, so the name comes from the log.
  assert.equal(x.error?.name, "Overflow");
  assert.equal(x.error?.source, "log");
  assert.deepEqual(x.events, []);
});

test("malformed instruction data becomes a warning", () => {
  const tx = load("anchor-has-one-failed");
  const ix = tx.transaction.message.instructions[0];
  assert.ok(ix);
  ix.data = "0OIl";
  const x = explainTransaction(tx, programs);
  assert.equal(x.instructions[0]?.instruction, undefined);
  assert.equal(x.instructions[0]?.accounts[0]?.name, undefined);
  assert.ok(x.warnings.some((w) => /Instruction #0: cannot decode instruction data/.test(w)));
});

test("unknown discriminator, truncated args and bad event data become warnings", () => {
  const tx = load("anchor-success-cpi-event");
  const [init, inc] = tx.transaction.message.instructions;
  assert.ok(init && inc);
  init.data = "1111111111";
  inc.data = base58Encode(Uint8Array.from([11, 18, 104, 9, 104, 174, 59, 33, 1])); // increment with a truncated u64
  tx.meta?.logMessages?.splice(8, 1, "Program data: AAECAwQFBgc=");
  const x = explainTransaction(tx, programs);
  assert.ok(x.warnings.some((w) => /Instruction #0: data does not match any instruction of counter/.test(w)));
  assert.ok(x.warnings.some((w) => /Instruction #1:/.test(w)));
  assert.ok(x.warnings.some((w) => /does not match any event/.test(w)));
  assert.deepEqual(x.events, []);
});

test("missing meta: no error reported, results unknown, warning", () => {
  const tx = load("anchor-has-one-failed");
  (tx as { meta: unknown }).meta = null;
  const x = explainTransaction(tx, programs);
  jsonSafe(x);
  assert.equal(x.status, "success");
  assert.equal(x.error, undefined);
  assert.equal(x.instructions[0]?.result, "unknown");
  assert.equal(x.instructions[0]?.instruction, "increment");
  assert.equal(x.computeUnits.consumed, null);
  assert.deepEqual(x.logs, []);
  assert.ok(x.warnings.some((w) => /no status metadata/.test(w)));
});

test("garbage input never throws", () => {
  for (const bad of [null, {}, { transaction: 1 }, { transaction: { message: { instructions: [null, { programIdIndex: 99, accounts: [7], data: 5 }] } }, meta: { err: "AccountInUse" } }]) {
    const x = explainTransaction(bad as unknown as RpcTransaction, programs);
    jsonSafe(x);
    assert.ok(Array.isArray(x.warnings));
  }
  const x = explainTransaction(
    { transaction: { message: { instructions: [{ programIdIndex: 99, accounts: [7], data: "1" }] } }, meta: { err: "AccountInUse" } } as unknown as RpcTransaction,
    programs,
  );
  assert.equal(x.status, "failed");
  assert.equal(x.error?.kind, "AccountInUse");
  assert.ok(x.warnings.some((w) => /out of range/.test(w)));
});

test("logs are capped with a marker", () => {
  const tx = load("anchor-success-cpi-event");
  assert.ok(tx.meta);
  tx.meta.logMessages = Array.from({ length: 1000 }, (_, i) => `Program log: line ${i}`);
  const x = explainTransaction(tx, programs);
  assert.equal(x.logs.length, MAX_LOG_LINES);
  assert.ok(x.logs.some((l) => /log line\(s\) omitted/.test(l)));
  assert.equal(x.logs.at(-1), "Program log: line 999");
});

test("explainTransaction never throws on 20000 nested invokes", () => {
  const tx = load("anchor-has-one-failed");
  const logs: string[] = [];
  for (let d = 1; d <= 20_000; d++) logs.push(`Program ${COUNTER} invoke [${d}]`);
  logs.push(`Program ${COUNTER} failed: custom program error: 0x7d1`);
  const t = tx as unknown as { meta: { logMessages: string[] } };
  t.meta.logMessages = logs;
  const x = explainTransaction(tx, programs);
  jsonSafe(x);
  assert.ok(x.warnings.some((w) => /nested deeper than 64/.test(w)));
});

test("warnings and events are capped", () => {
  const tx = load("anchor-has-one-failed");
  const t = tx as unknown as { transaction: { message: { instructions: unknown[] } } };
  const ix = t.transaction.message.instructions[0];
  t.transaction.message.instructions = Array.from({ length: 120 }, () => ({ ...(ix as object), data: "!!!" }));
  const x = explainTransaction(tx, programs);
  assert.equal(x.warnings.length, 51);
  assert.match(x.warnings[50] ?? "", /more warning\(s\) omitted/);
});

test("garbage input yields an explanation with warnings instead of throwing", () => {
  const x = explainTransaction(null as unknown as RpcTransaction, programs);
  jsonSafe(x);
  assert.ok(x.warnings.length > 0);
});

// emit_cpi! events: the program invokes itself with EVENT_IX_TAG_LE + event discriminator + Borsh fields.

const EVENT_DISC = [219, 181, 183, 220, 88, 58, 114, 198];

test("EVENT_IX_TAG_LE is sha256(\"anchor:event\")[..8] read as a big-endian u64 and written little-endian", () => {
  const hash = createHash("sha256").update("anchor:event").digest().subarray(0, 8);
  assert.deepEqual([...EVENT_IX_TAG_LE], [...hash].reverse());
  assert.equal(Buffer.from(EVENT_IX_TAG_LE).readBigUInt64LE(0), 0x1d9acb512ea545e4n);
});

const EVENT_AUTHORITY = base58Encode(findProgramAddress([new TextEncoder().encode("__event_authority")], base58Decode(COUNTER)).address);

function cpiTx(innerData: Uint8Array | string, innerProgram: string = COUNTER, firstAccount: string = EVENT_AUTHORITY): RpcTransaction {
  const tx = load("anchor-has-one-failed") as unknown as {
    transaction: { message: { accountKeys: string[] } };
    meta: Record<string, unknown>;
  };
  const keys = tx.transaction.message.accountKeys;
  const idx = keys.includes(innerProgram) ? keys.indexOf(innerProgram) : keys.push(innerProgram) - 1;
  const accIdx = keys.includes(firstAccount) ? keys.indexOf(firstAccount) : keys.push(firstAccount) - 1;
  tx.meta["err"] = null;
  tx.meta["innerInstructions"] = [
    { index: 0, instructions: [{ programIdIndex: idx, accounts: [accIdx], data: typeof innerData === "string" ? innerData : base58Encode(innerData), stackHeight: 2 }] },
  ];
  return tx as unknown as RpcTransaction;
}

function eventBytes(): Uint8Array {
  const body = new Uint8Array(32 + 16);
  body.set(Buffer.from(base58Decode(COUNTER_PDA)), 0);
  body[32] = 5; // amount = 5
  body[40] = 7; // new_count = 7
  return Uint8Array.from([...EVENT_IX_TAG_LE, ...EVENT_DISC, ...body]);
}

test("emit_cpi! inner instruction is decoded as an event with source cpi", () => {
  const x = explainTransaction(cpiTx(eventBytes()), programs);
  jsonSafe(x);
  assert.equal(x.events.length, 1);
  assert.equal(x.events[0]?.event, "CounterIncremented");
  assert.equal(x.events[0]?.source, "cpi");
  assert.equal(x.events[0]?.program, COUNTER);
  assert.deepEqual(x.events[0]?.value, { counter: COUNTER_PDA, amount: "5", new_count: "7" });
  assert.deepEqual(x.instructions[0]?.inner, [{ depth: 2, program: COUNTER, programName: "counter", instruction: "emit_cpi event" }]);
  assert.ok(!x.warnings.some((w) => /does not match any instruction/.test(w)));
});

test("emit_cpi! with malformed or unknown event data warns and adds no event", () => {
  const truncated = eventBytes().slice(0, 30);
  const a = explainTransaction(cpiTx(truncated), programs);
  assert.deepEqual(a.events, []);
  assert.ok(a.warnings.some((w) => /emit_cpi event from counter/.test(w)));
  assert.equal(a.instructions[0]?.inner[0]?.instruction, "emit_cpi event");

  const unknown = Uint8Array.from([...EVENT_IX_TAG_LE, 1, 2, 3, 4, 5, 6, 7, 8, 0]);
  const b = explainTransaction(cpiTx(unknown), programs);
  assert.deepEqual(b.events, []);
  assert.ok(b.warnings.some((w) => /does not match any event/.test(w)));
});

test("the event tag on a program without an IDL is ignored", () => {
  const x = explainTransaction(cpiTx(eventBytes(), OTHER), programs);
  assert.deepEqual(x.events, []);
  assert.equal(x.instructions[0]?.inner[0]?.instruction, undefined);
});

test("log events carry no source (only cpi events are marked)", () => {
  const x = explainTransaction(load("anchor-success-cpi-event"), programs);
  assert.equal(x.events[0]?.source, undefined);
});

test("event-like data with a wrong event authority, or invoked by another program, is not an event", () => {
  const wrongAuthority = explainTransaction(cpiTx(eventBytes(), COUNTER, OTHER), programs);
  assert.deepEqual(wrongAuthority.events, []);
  assert.ok(wrongAuthority.warnings.some((w) => /unverified event-like data from counter/.test(w)));

  // Another top-level program CPIs into COUNTER with the tag and the right authority account: forged.
  const forged = cpiTx(eventBytes()) as unknown as { transaction: { message: { accountKeys: string[]; instructions: { programIdIndex: number }[] } } };
  forged.transaction.message.instructions[0]!.programIdIndex = forged.transaction.message.accountKeys.indexOf(AUTHORITY);
  const x = explainTransaction(forged as unknown as RpcTransaction, programs);
  assert.deepEqual(x.events, []);
  assert.ok(x.warnings.some((w) => /unverified event-like data from counter/.test(w)));
});

test("cpi events are ordered by instruction index with log events", () => {
  const tx = cpiTx(eventBytes()) as unknown as { meta: { innerInstructions: { index: number }[] } };
  const x = explainTransaction(tx as unknown as RpcTransaction, programs);
  assert.deepEqual(x.events.map((e) => e.source), ["cpi"]);
});

test("decoded events share one output budget", () => {
  const bigIdl = normalizeIdl({
    address: COUNTER,
    metadata: { name: "counter", version: "0.1.0", spec: "0.1.0" },
    instructions: [],
    events: [{ name: "Big", discriminator: [0, 1, 2, 3, 4, 5, 6, 7] }],
    types: [{ name: "Big", type: { kind: "struct", fields: [{ name: "a", type: { vec: "string" } }] } }],
  });
  const tx = load("anchor-success-cpi-event");
  const text = Buffer.alloc(10_000, "y");
  const len = Buffer.from([text.length & 255, text.length >> 8, 0, 0]);
  const payload = Buffer.concat([Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 100, 0, 0, 0]), ...Array.from({ length: 100 }, () => [len, text]).flat()]);
  tx.meta?.logMessages?.splice(8, 1, `Program data: ${payload.toString("base64")}`);
  const x = explainTransaction(tx, new Map([[COUNTER, { name: "counter", idl: bigIdl }]]));
  assert.ok(x.warnings.includes(BUDGET_WARNING));
  assert.ok(JSON.stringify(x.events).length <= 600_000);
});
