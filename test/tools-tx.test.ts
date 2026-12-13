import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { txExplainTool, txFailuresTool, txTools } from "../src/tools/tx.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const workspace = path.join(fixtures, "workspace-basic");
const ctx: ToolContext = { cwd: workspace, env: {} };
const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";

function fixture(name: string): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(path.join(fixtures, "tx", `${name}.json`), "utf8")) as Record<string, unknown>;
  delete raw["_note"];
  return raw;
}

const txs = new Map<string, Record<string, unknown>>();
for (const name of ["anchor-has-one-failed", "anchor-overflow-compute-budget", "spl-token-insufficient-funds"]) {
  const tx = fixture(name);
  const sig = (tx["transaction"] as { signatures: string[] }).signatures[0] ?? "";
  txs.set(sig, tx);
}
const [HAS_ONE_SIG, OVERFLOW_SIG] = [...txs.keys()];
const MISSING_SIG = "5".repeat(87);

const signatures = [
  { signature: "A".repeat(87), slot: 10, err: null, memo: null, blockTime: 1765400010 },
  { signature: "B".repeat(87), slot: 9, err: { InstructionError: [0, { Custom: 6000 }] }, memo: null, blockTime: 1765400009 },
  { signature: "C".repeat(87), slot: 8, err: null, memo: null, blockTime: null },
  { signature: "D".repeat(87), slot: 7, err: "AccountInUse", memo: null, blockTime: null },
  { signature: "E".repeat(87), slot: 6, err: { InstructionError: [1, { Custom: 2001 }] }, memo: null, blockTime: 1765400006 },
];

const requests: { method: string; params: unknown[] }[] = [];
let server: Server;
let rpcUrl = "";

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      requests.push({ method, params });
      let result: unknown = null;
      if (method === "getTransaction") result = txs.get(String(params[0])) ?? null;
      else if (method === "getSignaturesForAddress") result = signatures;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function text(result: ToolResult): string {
  return result.content[0]?.text ?? "";
}

function structured(result: ToolResult): Record<string, unknown> {
  assert.ok(result.structuredContent);
  assert.deepEqual(JSON.parse(JSON.stringify(result.structuredContent)), result.structuredContent);
  return result.structuredContent;
}

test("txTools metadata and input schemas", () => {
  assert.deepEqual(txTools.map((t) => t.name), ["tx_explain", "tx_failures"]);
  assert.equal(txExplainTool.title, "Explain a transaction");
  assert.deepEqual(txExplainTool.cli, { command: "tx", positional: ["signature"] });
  assert.equal(txFailuresTool.cli.command, "failures");
  assert.deepEqual(txFailuresTool.cli.positional, ["program"]);
  assert.ok(txFailuresTool.cli.suggest?.["program"]);
  for (const tool of txTools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const [key, prop] of Object.entries(tool.inputSchema.properties)) assert.ok(prop.description, `${tool.name}.${key}`);
  }
  assert.deepEqual(validateInput(txExplainTool.inputSchema, { signature: HAS_ONE_SIG }), []);
  assert.notDeepEqual(validateInput(txExplainTool.inputSchema, { signature: "abc" }), []);
  assert.notDeepEqual(validateInput(txExplainTool.inputSchema, { signature: "0".repeat(88) }), []);
  assert.notDeepEqual(validateInput(txExplainTool.inputSchema, { signature: "1".repeat(89) }), []);
  assert.notDeepEqual(validateInput(txFailuresTool.inputSchema, { program: "counter", limit: 51 }), []);
  assert.notDeepEqual(validateInput(txFailuresTool.inputSchema, { program: "counter", limit: 0 }), []);
});

test("tx_explain: failed Anchor transaction decoded with the workspace IDL", async () => {
  const result = await txExplainTool.handler({ signature: HAS_ONE_SIG ?? "", rpcUrl }, ctx);
  const s = structured(result);
  assert.equal(s["status"], "failed");
  assert.equal((s["error"] as Record<string, unknown>)["name"], "ConstraintHasOne");
  const out = text(result);
  assert.ok(out.indexOf("Error:") < out.indexOf("Instructions (1):"));
  assert.match(out, /Instruction #0 in counter \(Fg6P/);
  assert.match(out, /Code 2001 \(0x7d1\) ConstraintHasOne \[anchor\]/);
  assert.match(out, /Account: counter/);
  assert.match(out, /Left: {2}GAme/);
  assert.match(out, /Right: WjZU/);
  assert.match(out, /#0 counter \(Fg6P\S+\) increment: failed/);
  assert.match(out, /arg amount = 5/);
  assert.match(out, /\[w-\] counter Bem/);
  assert.match(out, /\[ws\] authority WjZU/);
  assert.match(out, /compute units: 4567 of 200000 \(2%\)/);
  assert.match(out, /Logs \(9 lines\):/);
  const req = requests.find((r) => r.method === "getTransaction");
  assert.equal(req?.params[0], HAS_ONE_SIG);
});

test("tx_explain: near-limit warning and not-run instructions in the text", async () => {
  const result = await txExplainTool.handler({ signature: OVERFLOW_SIG ?? "", rpcUrl }, ctx);
  const out = text(result);
  assert.match(out, /compute units: 9400 of 9700 \(97%\) {2}WARNING: at or above 90% of the limit/);
  assert.match(out, /#3 Memo Program \(\S+\): not run/);
  assert.match(out, /Message: Counter overflow/);
  assert.match(out, /Thrown in: programs\/counter\/src\/lib.rs:42/);
});

test("tx_explain: not found is an input error", async () => {
  await assert.rejects(
    txExplainTool.handler({ signature: MISSING_SIG, rpcUrl }, ctx),
    (err: unknown) => err instanceof ToolInputError && /Transaction not found.*limited history.*reset/.test(err.message),
  );
});

test("tx_explain: RPC down is an input error", async () => {
  await assert.rejects(
    txExplainTool.handler({ signature: MISSING_SIG, rpcUrl: "http://127.0.0.1:1" }, ctx),
    (err: unknown) => err instanceof ToolInputError && /Cannot reach the RPC endpoint/.test(err.message),
  );
});

test("tx_failures: workspace program name, mixed err/null, limit", async () => {
  requests.length = 0;
  const result = await txFailuresTool.handler({ program: "counter", limit: 2, rpcUrl }, ctx);
  const s = structured(result);
  assert.equal(s["program"], "counter");
  assert.equal(s["address"], COUNTER);
  assert.equal(s["scanned"], 5);
  assert.deepEqual(s["failures"], [
    { signature: "B".repeat(87), slot: 9, blockTime: 1765400009, error: "Instruction 0 failed: custom program error 6000 (0x1770)" },
    { signature: "D".repeat(87), slot: 7, blockTime: null, error: "Account in use" },
  ]);
  const req = requests.find((r) => r.method === "getSignaturesForAddress");
  assert.equal(req?.params[0], COUNTER);
  assert.equal((req?.params[1] as { limit: number }).limit, 200);
  const out = text(result);
  assert.match(out, /Failed transactions for counter \(Fg6P\S+\) \(2 of 5 scanned, newest first\)/);
  assert.ok(out.indexOf("B".repeat(87)) < out.indexOf("D".repeat(87)));
  assert.match(out, /solana-dx tx <signature>/);
});

test("tx_failures: address input and default limit", async () => {
  const result = await txFailuresTool.handler({ program: COUNTER, rpcUrl }, { cwd: fixtures, env: {} });
  const s = structured(result);
  assert.equal(s["address"], COUNTER);
  assert.equal((s["failures"] as unknown[]).length, 3);
});

test("tx_failures: unknown program and RPC down are input errors", async () => {
  await assert.rejects(txFailuresTool.handler({ program: "nope", rpcUrl }, ctx), ToolInputError);
  await assert.rejects(
    txFailuresTool.handler({ program: COUNTER, rpcUrl: "http://127.0.0.1:1" }, ctx),
    (err: unknown) => err instanceof ToolInputError && /Cannot reach/.test(err.message),
  );
});

test("tx_explain: not found never prints the RPC path or query", async () => {
  await assert.rejects(
    () => txExplainTool.handler({ signature: "1".repeat(64), rpcUrl: `${rpcUrl}/secret-key?token=abc` }, ctx),
    (err: unknown) => err instanceof ToolInputError && !/secret-key|token=abc/.test(err.message),
  );
});
