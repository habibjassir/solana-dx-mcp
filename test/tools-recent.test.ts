import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { recentTools, txRecentTool } from "../src/tools/recent.ts";

const fixtures = path.join(import.meta.dirname, "fixtures");
const ctx: ToolContext = { cwd: path.join(fixtures, "workspace-basic"), env: {} };
const COUNTER = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";

const all = [
  { signature: "A".repeat(87), slot: 10, err: null, memo: null, blockTime: 1765400010 },
  { signature: "B".repeat(87), slot: 9, err: { InstructionError: [0, { Custom: 6000 }] }, memo: null, blockTime: 1765400009 },
  { signature: "C".repeat(87), slot: 8, err: null, memo: null, blockTime: null },
  { signature: "D".repeat(87), slot: 7, err: "AccountInUse", memo: null, blockTime: null },
  { signature: "E".repeat(87), slot: 6, err: null, memo: null, blockTime: 1765400006 },
];
let signatures: unknown[] = all;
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
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "getSignaturesForAddress" ? signatures : null }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function structured(result: ToolResult): Record<string, unknown> {
  assert.ok(result.structuredContent);
  return result.structuredContent;
}

function sigs(result: ToolResult): string[] {
  return (structured(result)["transactions"] as { signature: string }[]).map((t) => t.signature[0] ?? "");
}

test("tx_recent: definition and registry", () => {
  assert.deepEqual(recentTools.map((t) => t.name), ["tx_recent"]);
  assert.equal(txRecentTool.title, "Recent transactions");
  assert.equal(txRecentTool.cli.command, "recent");
  assert.deepEqual(txRecentTool.cli.positional, ["program"]);
  assert.equal(validateInput(txRecentTool.inputSchema, { program: "counter", status: "bogus" }).length > 0, true);
});

test("tx_recent: default status all, newest first, by program name", async () => {
  signatures = all;
  requests.length = 0;
  const result = await txRecentTool.handler({ program: "counter", rpcUrl }, ctx);
  const s = structured(result);
  assert.equal(s["address"], COUNTER);
  assert.equal(s["status"], "all");
  assert.equal(s["scanned"], 5);
  assert.deepEqual(sigs(result), ["A", "B", "C", "D", "E"]);
  const txs = s["transactions"] as Record<string, unknown>[];
  assert.deepEqual(txs[0], { signature: "A".repeat(87), slot: 10, blockTime: 1765400010, status: "success" });
  assert.equal(txs[1]?.["status"], "failed");
  assert.equal(txs[1]?.["error"], "Instruction 0 failed: custom program error 6000 (0x1770)");
  assert.equal(txs[3]?.["error"], "Account in use");
  assert.equal((requests[0]?.params[1] as { limit: number }).limit, 200);
  assert.match(result.content[0]?.text ?? "", /solana-dx tx <signature>/);
});

test("tx_recent: success and failed filters, limit", async () => {
  signatures = all;
  assert.deepEqual(sigs(await txRecentTool.handler({ program: "counter", status: "success", rpcUrl }, ctx)), ["A", "C", "E"]);
  assert.deepEqual(sigs(await txRecentTool.handler({ program: "counter", status: "failed", rpcUrl }, ctx)), ["B", "D"]);
  assert.deepEqual(sigs(await txRecentTool.handler({ program: "counter", status: "success", limit: 2, rpcUrl }, ctx)), ["A", "C"]);
  assert.deepEqual(sigs(await txRecentTool.handler({ program: "counter", limit: 1, rpcUrl }, ctx)), ["A"]);
});

test("tx_recent: program by address", async () => {
  signatures = all;
  const result = await txRecentTool.handler({ program: COUNTER, status: "failed", rpcUrl }, { cwd: fixtures, env: {} });
  assert.equal(structured(result)["address"], COUNTER);
  assert.equal(sigs(result).length, 2);
});

test("tx_recent: empty states", async () => {
  signatures = [];
  const none = await txRecentTool.handler({ program: COUNTER, rpcUrl }, ctx);
  assert.deepEqual(structured(none)["transactions"], []);
  assert.match(none.content[0]?.text ?? "", /No transactions for/);
  signatures = [all[0]];
  const noFailed = await txRecentTool.handler({ program: COUNTER, status: "failed", rpcUrl }, ctx);
  assert.match(noFailed.content[0]?.text ?? "", /No failed transactions for/);
  signatures = all;
});

test("tx_recent: unknown program and RPC down are input errors", async () => {
  await assert.rejects(txRecentTool.handler({ program: "nope", rpcUrl }, ctx), ToolInputError);
  await assert.rejects(
    txRecentTool.handler({ program: COUNTER, rpcUrl: "http://127.0.0.1:1" }, ctx),
    (err: unknown) => err instanceof ToolInputError && /Cannot reach/.test(err.message),
  );
});
