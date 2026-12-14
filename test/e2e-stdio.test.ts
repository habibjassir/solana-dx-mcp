// End-to-end: spawn the real MCP entry point and talk to it over stdio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const workspace = path.join(import.meta.dirname, "fixtures", "workspace-basic");

function exchange(entry: string, messages: object[]): Promise<Record<string, any>[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { cwd: workspace, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`exit ${code}`));
      resolve(out.trim().split("\n").map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id));
    });
    child.stdin.end(messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
  });
}

const entries = {
  source: path.join(import.meta.dirname, "..", "src", "index.ts"),
  built: path.join(import.meta.dirname, "..", "dist", "index.js"),
};

for (const [label, entry] of Object.entries(entries)) {
test(`MCP server (${label}) answers initialize, tools/list and tools/call over stdio`, async () => {
  if (label === "built" && !existsSync(entry)) {
    assert.fail("dist/index.js not found: run `npm run build` before the tests");
  }
  const replies = await exchange(entry, [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "anchor_list_programs", arguments: {} } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pda_from_idl", arguments: { program: "counter", instruction: "initialize", account: "counter", accounts: { authority: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rent_calculate", arguments: { bytes: 0, source: "estimate" } } },
  ]);
  assert.equal(replies.length, 5, "notification must not get a reply");
  assert.equal(replies[0]?.result.protocolVersion, "2025-06-18");
  assert.deepEqual(
    replies[1]?.result.tools.map((t: { name: string }) => t.name),
    ["anchor_list_programs", "anchor_get_idl", "pda_derive", "pda_from_idl", "rent_calculate", "account_decode", "tx_explain", "tx_failures", "tx_recent"],
  );
  assert.deepEqual(replies[2]?.result.structuredContent.programs.map((p: { name: string }) => p.name), ["counter", "legacy_vault"]);
  assert.equal(replies[3]?.result.isError, undefined);
  assert.match(replies[3]?.result.structuredContent.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(replies[4]?.result.structuredContent.lamports, 890880);
});
}
