// Real RPC output recorded from solana-test-validator running examples/counter (see
// scripts/record-fixtures/README.md). Every fixture goes through the real decoders.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { decodeAccountData } from "../src/anchor/borsh.ts";
import { loadIdl } from "../src/anchor/idl.ts";
import type { Idl } from "../src/anchor/idl-types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import type { RpcAccountInfo, RpcTransaction } from "../src/rpc/types.ts";
import { base58Decode, base58Encode } from "../src/solana/base58.ts";
import { createProgramAddress, findProgramAddress } from "../src/solana/pda.ts";
import { explainTransaction } from "../src/solana/tx-explain.ts";
import type { TxExplanation, TxProgramInfo } from "../src/solana/tx-explain.ts";
import { accountDecodeTool } from "../src/tools/account.ts";
import { formatExplanation } from "../src/tools/tx.ts";

const recordedDir = path.join(import.meta.dirname, "fixtures", "recorded");
const workspace = path.join(import.meta.dirname, "fixtures", "workspace-counter");
const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const SYSTEM = "11111111111111111111111111111111";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const U64_MAX = "18446744073709551615";

interface Recorded {
  _recorded: { agave: string; anchor: string; case: string; address?: string };
  transaction?: RpcTransaction;
  account?: { context: { slot: number }; value: RpcAccountInfo };
}

function readRecorded(file: string): Recorded {
  const raw = JSON.parse(readFileSync(path.join(recordedDir, file), "utf8")) as Recorded;
  assert.equal(raw._recorded.anchor, "1.0.2");
  assert.match(raw._recorded.agave, /^\d+\.\d+\.\d+$/);
  return raw;
}

function loadTx(file: string): RpcTransaction {
  const raw = readRecorded(file);
  assert.ok(raw.transaction, `${file} has a transaction`);
  return raw.transaction;
}

function pdaOf(authority: string): string {
  const { address } = findProgramAddress([new TextEncoder().encode("counter"), base58Decode(authority)], base58Decode(COUNTER));
  return base58Encode(address);
}

function staticKeys(tx: RpcTransaction): string[] {
  return (tx.transaction.message as unknown as { accountKeys: string[] }).accountKeys;
}

let idl: Idl;
let programs: ReadonlyMap<string, TxProgramInfo>;
const explain = (file: string): TxExplanation => {
  const x = explainTransaction(loadTx(file), programs);
  assert.deepEqual(JSON.parse(JSON.stringify(x)), x);
  return x;
};

// Alice is the authority of the recorded counter; her PDA is the account fixture.
const accountFixture = readRecorded("account-counter.json");
const ALICE = staticKeys(loadTx("01-initialize.json"))[0] ?? "";
const ALICE_COUNTER = accountFixture._recorded.address ?? "";

let server: http.Server;
let rpcUrl: string;

before(async () => {
  idl = await loadIdl(path.join(workspace, "target", "idl", "counter.json"));
  programs = new Map([[COUNTER, { name: "counter", idl }]]);

  // Serves the recorded account so account_decode runs end to end.
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const msg = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      const reply = (payload: Record<string, unknown>): void => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }));
      };
      if (msg.method === "getAccountInfo" && msg.params[0] === ALICE_COUNTER) return reply({ result: accountFixture.account });
      if (msg.method === "getMinimumBalanceForRentExemption") return reply({ result: (128 + (msg.params[0] as number)) * 3480 * 2 });
      reply({ error: { code: -32601, message: "Method not found" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("recorded fixtures: every case file is present and labelled", () => {
  const files = readdirSync(recordedDir).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(files, [
    "01-initialize.json",
    "02-increment.json",
    "03-increment-overflow.json",
    "04-set-limit-too-high.json",
    "05-increment-wrong-authority.json",
    "06-increment-not-initialized.json",
    "07-burn-compute.json",
    "08-burn-compute-exceeded.json",
    "09-transfer-lamports.json",
    "10-system-transfer-insufficient.json",
    "11-v0-lookup-table.json",
    "account-counter.json",
  ]);
  for (const file of files) {
    const raw = readRecorded(file);
    assert.equal(raw._recorded.case, file.replace(/^\d+-/, "").replace(/\.json$/, ""));
  }
  assert.equal(ALICE_COUNTER, pdaOf(ALICE));
});

test("01 initialize: success, name arg, CPI to System CreateAccount, CU, no warnings", () => {
  const x = explain("01-initialize.json");
  assert.equal(x.status, "success");
  assert.equal(x.version, "legacy");
  assert.equal(x.error, undefined);
  assert.deepEqual(x.warnings, []);
  assert.equal(x.instructions.length, 1);
  const [ix] = x.instructions;
  assert.ok(ix);
  assert.equal(ix.programName, "counter");
  assert.equal(ix.instruction, "initialize");
  assert.deepEqual(ix.args, { name: "alice" });
  assert.equal(ix.result, "success");
  assert.deepEqual(ix.accounts, [
    { name: "authority", address: ALICE, writable: true, signer: true },
    { name: "counter", address: ALICE_COUNTER, writable: true, signer: false },
    { name: "system_program", address: SYSTEM, writable: false, signer: false },
  ]);
  assert.deepEqual(ix.inner, [{ depth: 2, program: SYSTEM, programName: "System Program", instruction: "CreateAccount" }]);
  const cu = x.computeUnits.perInstruction[0];
  assert.ok(cu && typeof cu.consumed === "number" && cu.consumed > 0);
  assert.equal(cu.limit, 200000);
  assert.equal(cu.nearLimit, false);
  assert.equal(x.computeUnits.consumed, cu.consumed);
  assert.deepEqual(x.events, []);
});

test("02 increment: CounterIncremented event with count 5, no warnings", () => {
  const x = explain("02-increment.json");
  assert.equal(x.status, "success");
  assert.deepEqual(x.warnings, []);
  const [ix] = x.instructions;
  assert.equal(ix?.instruction, "increment");
  assert.deepEqual(ix?.args, { amount: "5" });
  // The authority is also the fee payer, so the message marks it writable.
  assert.deepEqual(ix?.accounts, [
    { name: "authority", address: ALICE, writable: true, signer: true },
    { name: "counter", address: ALICE_COUNTER, writable: true, signer: false },
  ]);
  assert.deepEqual(x.events, [{ program: COUNTER, event: "CounterIncremented", value: { counter: ALICE_COUNTER, count: "5" } }]);
  assert.ok((x.computeUnits.perInstruction[0]?.consumed ?? 0) > 0);
});

test("03 increment(u64::MAX): custom 6000 Overflow from the IDL", () => {
  const x = explain("03-increment-overflow.json");
  assert.equal(x.status, "failed");
  assert.deepEqual(x.warnings, []);
  assert.deepEqual(x.instructions[0]?.args, { amount: U64_MAX });
  assert.equal(x.instructions[0]?.result, "failed");
  const e = x.error;
  assert.ok(e);
  assert.equal(e.kind, "InstructionError");
  assert.equal(e.instructionIndex, 0);
  assert.equal(e.program, COUNTER);
  assert.equal(e.programName, "counter");
  assert.equal(e.customCode, 6000);
  assert.equal(e.name, "Overflow");
  assert.equal(e.message, "Counter overflow");
  assert.equal(e.source, "idl");
  // `ok_or(...)?` logs "AnchorError occurred." (no file location, no account).
  assert.deepEqual(e.anchor, { name: "Overflow", code: 6000, message: "Counter overflow" });
  assert.deepEqual(x.events, []);
});

test("04 set_limit(101): custom 6001 LimitTooHigh with the require! location", () => {
  const x = explain("04-set-limit-too-high.json");
  assert.deepEqual(x.warnings, []);
  assert.equal(x.instructions[0]?.instruction, "set_limit");
  assert.deepEqual(x.instructions[0]?.args, { limit: 101 });
  const e = x.error;
  assert.ok(e);
  assert.equal(e.customCode, 6001);
  assert.equal(e.name, "LimitTooHigh");
  assert.equal(e.message, "Limit must be 100 or less");
  assert.equal(e.source, "idl");
  assert.equal(e.anchor?.location, "programs/counter/src/lib.rs:46");
  assert.equal(e.anchor?.account, undefined);
});

test("05 increment signed by another authority: Anchor ConstraintSeeds with account and Left/Right", () => {
  const tx = loadTx("05-increment-wrong-authority.json");
  const bob = staticKeys(tx)[0] ?? "";
  assert.notEqual(bob, ALICE);
  const x = explain("05-increment-wrong-authority.json");
  assert.deepEqual(x.warnings, []);
  assert.deepEqual(x.instructions[0]?.accounts, [
    { name: "authority", address: bob, writable: true, signer: true },
    { name: "counter", address: ALICE_COUNTER, writable: true, signer: false },
  ]);
  const e = x.error;
  assert.ok(e);
  assert.equal(e.customCode, 2006);
  assert.equal(e.name, "ConstraintSeeds");
  assert.equal(e.message, "A seeds constraint was violated");
  assert.equal(e.source, "anchor");
  assert.equal(e.anchor?.name, "ConstraintSeeds");
  assert.equal(e.anchor?.account, "counter");
  // Left: the account that was passed. Right: the address the seeds give for the signer with
  // `bump = counter.bump`, i.e. the stored bump of alice's counter (not bob's canonical bump).
  const aliceBump = findProgramAddress([new TextEncoder().encode("counter"), base58Decode(ALICE)], base58Decode(COUNTER)).bump;
  const expectedRight = base58Encode(
    createProgramAddress([new TextEncoder().encode("counter"), base58Decode(bob), Uint8Array.of(aliceBump)], base58Decode(COUNTER)),
  );
  assert.equal(e.anchor?.left, ALICE_COUNTER);
  assert.equal(e.anchor?.right, expectedRight);
});

test("06 increment on a counter that was never initialized: Anchor 3012 AccountNotInitialized", () => {
  const tx = loadTx("06-increment-not-initialized.json");
  const carol = staticKeys(tx)[0] ?? "";
  const x = explain("06-increment-not-initialized.json");
  assert.deepEqual(x.warnings, []);
  assert.equal(x.instructions[0]?.accounts[1]?.address, pdaOf(carol));
  const e = x.error;
  assert.ok(e);
  assert.equal(e.customCode, 3012);
  assert.equal(e.name, "AccountNotInitialized");
  assert.equal(e.source, "anchor");
  assert.equal(e.anchor?.account, "counter");
  assert.equal(e.anchor?.left, undefined);
});

test("07 SetComputeUnitLimit + burn_compute(200): units arg and CU against the requested limit", () => {
  const x = explain("07-burn-compute.json");
  assert.equal(x.status, "success");
  assert.deepEqual(x.warnings, []);
  assert.equal(x.instructions[0]?.program, COMPUTE_BUDGET);
  assert.equal(x.instructions[0]?.instruction, "SetComputeUnitLimit");
  assert.deepEqual(x.instructions[0]?.args, { units: 50000 });
  assert.equal(x.instructions[1]?.instruction, "burn_compute");
  assert.deepEqual(x.instructions[1]?.args, { iterations: 200 });
  const [budgetCu, burnCu] = x.computeUnits.perInstruction;
  // The Compute Budget program logs no "consumed" line.
  assert.equal(budgetCu?.consumed, null);
  assert.ok(burnCu && typeof burnCu.consumed === "number" && burnCu.consumed > 0);
  // The frame limit is what is left of the 50,000 requested after the Compute Budget instruction.
  assert.ok(burnCu.limit !== null && burnCu.limit <= 50000 && burnCu.limit > 49000);
  assert.equal(burnCu.nearLimit, false);
  assert.ok((x.computeUnits.consumed ?? 0) >= burnCu.consumed);
});

test("08 burn_compute over the budget: ProgramFailedToComplete explained as compute budget exceeded", () => {
  const x = explain("08-burn-compute-exceeded.json");
  assert.equal(x.status, "failed");
  assert.deepEqual(x.warnings, []);
  assert.deepEqual(x.instructions[0]?.args, { iterations: 1000000 });
  const e = x.error;
  assert.ok(e);
  assert.equal(e.kind, "InstructionError");
  assert.equal(e.instructionIndex, 0);
  assert.equal(e.program, COUNTER);
  assert.equal(e.customCode, undefined);
  assert.equal(e.anchor, undefined);
  assert.match(e.text, /Program failed to complete/);
  assert.equal(e.name, "ComputeBudgetExceeded");
  assert.equal(e.source, "runtime");
  assert.match(e.message ?? "", /200000 of 200000 compute units/);
  const cu = x.computeUnits.perInstruction[0];
  assert.equal(cu?.consumed, 200000);
  assert.equal(cu?.limit, 200000);
  assert.equal(cu?.nearLimit, true);
  assert.equal(x.computeUnits.consumed, 200000);
  assert.ok(x.logs.some((l) => l.includes("exceeded CUs meter")));
  assert.match(formatExplanation(x), /WARNING: at or above 90% of the limit/);
});

test("09 transfer_lamports(1000): CPI to System Transfer, no warnings", () => {
  const x = explain("09-transfer-lamports.json");
  assert.equal(x.status, "success");
  assert.deepEqual(x.warnings, []);
  const [ix] = x.instructions;
  assert.equal(ix?.instruction, "transfer_lamports");
  assert.deepEqual(ix?.args, { amount: "1000" });
  assert.deepEqual(ix?.accounts.map((a) => a.name), ["authority", "counter", "system_program"]);
  assert.deepEqual(ix?.inner, [{ depth: 2, program: SYSTEM, programName: "System Program", instruction: "Transfer" }]);
});

test("10 System transfer above the balance: native custom 1 ResultWithNegativeLamports", () => {
  const x = explain("10-system-transfer-insufficient.json");
  assert.equal(x.status, "failed");
  assert.deepEqual(x.warnings, []);
  assert.equal(x.instructions[0]?.program, SYSTEM);
  assert.equal(x.instructions[0]?.programName, "System Program");
  assert.equal(x.instructions[0]?.instruction, "Transfer");
  const e = x.error;
  assert.ok(e);
  assert.equal(e.program, SYSTEM);
  assert.equal(e.customCode, 1);
  assert.equal(e.name, "ResultWithNegativeLamports");
  assert.equal(e.source, "system");
  assert.equal(e.anchor, undefined);
  // The System Program logs no "consumed" line.
  assert.equal(x.computeUnits.perInstruction[0]?.consumed, null);
  assert.deepEqual(x.events, []);
});

test("11 v0 with an address lookup table: loaded writable and readonly accounts flagged", () => {
  const tx = loadTx("11-v0-lookup-table.json");
  const meta = tx.meta as unknown as { loadedAddresses: { writable: string[]; readonly: string[] } };
  assert.deepEqual(meta.loadedAddresses, { writable: [ALICE_COUNTER], readonly: [SYSTEM] });
  assert.ok(!staticKeys(tx).includes(ALICE_COUNTER));
  const x = explain("11-v0-lookup-table.json");
  assert.equal(x.version, 0);
  assert.equal(x.status, "success");
  assert.deepEqual(x.warnings, []);
  const [inc, transfer] = x.instructions;
  assert.equal(inc?.instruction, "increment");
  assert.deepEqual(inc?.args, { amount: "7" });
  assert.deepEqual(inc?.accounts, [
    { name: "authority", address: ALICE, writable: true, signer: true },
    { name: "counter", address: ALICE_COUNTER, writable: true, signer: false },
  ]);
  assert.equal(transfer?.instruction, "transfer_lamports");
  assert.deepEqual(transfer?.accounts, [
    { name: "authority", address: ALICE, writable: true, signer: true },
    { name: "counter", address: ALICE_COUNTER, writable: true, signer: false },
    { name: "system_program", address: SYSTEM, writable: false, signer: false },
  ]);
  assert.deepEqual(transfer?.inner, [{ depth: 2, program: SYSTEM, programName: "System Program", instruction: "Transfer" }]);
  // 5 (case 02) + 7.
  assert.deepEqual(x.events, [{ program: COUNTER, event: "CounterIncremented", value: { counter: ALICE_COUNTER, count: "12" } }]);
  const [cu0, cu1] = x.computeUnits.perInstruction;
  assert.ok((cu0?.consumed ?? 0) > 0 && (cu1?.consumed ?? 0) > 0);
  assert.equal(cu0?.limit, 400000);
  assert.equal(x.computeUnits.consumed, (cu0?.consumed ?? 0) + (cu1?.consumed ?? 0));
});

test("account-counter: decodeAccountData reads the real Counter layout", () => {
  const value = accountFixture.account?.value;
  assert.ok(value);
  assert.equal(value.owner, COUNTER);
  const data = new Uint8Array(Buffer.from(value.data[0], "base64"));
  const decoded = decodeAccountData(idl, data);
  assert.ok(decoded);
  assert.equal(decoded.account, "Counter");
  assert.deepEqual(decoded.warnings, []);
  const v = decoded.value as Record<string, unknown>;
  assert.equal(v["authority"], ALICE);
  assert.equal(v["count"], "12");
  assert.equal(v["bump"], findProgramAddress([new TextEncoder().encode("counter"), base58Decode(ALICE)], base58Decode(COUNTER)).bump);
  assert.equal(v["limit"], null);
  assert.equal(v["name"], "alice");
  // space = 8 + INIT_SPACE (32 + 8 + 1 + 2 + 4 + 32); limit None (1 byte) and "alice" leave 28 unused bytes.
  assert.equal(data.length, 87);
  assert.equal(decoded.extraBytes, 28);
});

test("account-counter: account_decode output over a fake RPC serving the recorded account", async () => {
  const ctx: ToolContext = { cwd: workspace, env: {} };
  const r: ToolResult = await accountDecodeTool.handler({ address: ALICE_COUNTER, rpcUrl, workspace }, ctx);
  assert.notEqual(r.isError, true);
  const s = r.structuredContent as Record<string, unknown>;
  assert.equal(s["exists"], true);
  assert.equal(s["owner"], COUNTER);
  assert.equal(s["ownerName"], "counter");
  assert.equal(s["space"], 87);
  assert.equal(s["rentExempt"], true);
  assert.equal(s["notes"], undefined);
  const decoded = s["decoded"] as Record<string, unknown>;
  assert.equal(decoded["kind"], "anchor");
  assert.equal(decoded["account"], "Counter");
  const text = r.content[0]?.text ?? "";
  assert.match(text, /Decoded: counter::Counter \(Anchor IDL\)/);
  assert.match(text, new RegExp(`authority: ${ALICE}`));
  assert.match(text, /count: 12/);
  assert.match(text, /limit: null/);
  assert.match(text, /name: alice/);
  assert.match(text, /\(28 unused byte\(s\) after the decoded value\)/);
  assert.doesNotMatch(text, /warning:/);
});

test("formatExplanation renders every recorded transaction without throwing", () => {
  for (const file of readdirSync(recordedDir).filter((f) => /^\d+-.*\.json$/.test(f))) {
    const text = formatExplanation(explain(file));
    assert.match(text, /^Transaction [1-9A-HJ-NP-Za-km-z]{64,88}\n/);
  }
});
