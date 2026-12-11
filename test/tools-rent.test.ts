import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { rentTool, rentTools } from "../src/tools/rent.ts";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { rentExemptMinimum } from "../src/solana/rent.ts";

const ctx: ToolContext = { cwd: path.join(import.meta.dirname, "fixtures", "workspace-basic"), env: {} };

const sc = (r: ToolResult): Record<string, unknown> => {
  assert.ok(r.structuredContent);
  assert.deepEqual(JSON.parse(JSON.stringify(r.structuredContent)), r.structuredContent);
  return r.structuredContent;
};

test("rentTools exports rent_calculate", () => {
  assert.deepEqual(rentTools.map((t) => t.name), ["rent_calculate"]);
  assert.equal(rentTool.inputSchema.additionalProperties, false);
  assert.deepEqual(rentTool.cli.positional, ["bytes"]);
});

test("bytes mode: 0 -> 890880 and 165 -> 2039280", async () => {
  const zero = await rentTool.handler({ bytes: 0 }, ctx);
  const s0 = sc(zero);
  assert.equal(s0["lamports"], 890880);
  assert.equal(s0["sol"], "0.00089088");
  assert.equal(s0["dataLen"], 0);
  assert.equal(s0["estimated"], true);
  assert.deepEqual(s0["rentParams"], { lamportsPerByteYear: 3480, exemptionThreshold: 2 });
  assert.deepEqual(s0["notes"], []);
  assert.equal("space" in s0, false);
  assert.match(zero.content[0]?.text ?? "", /\(estimated with default rent parameters\)/);

  const s165 = sc(await rentTool.handler({ bytes: 165 }, ctx));
  assert.equal(s165["lamports"], 2039280);
  assert.equal(s165["sol"], "0.00203928");
});

test("bytes limits come from the schema", () => {
  assert.notDeepEqual(validateInput(rentTool.inputSchema, { bytes: 10 * 1024 * 1024 + 1 }), []);
  assert.notDeepEqual(validateInput(rentTool.inputSchema, { bytes: -1 }), []);
  assert.deepEqual(validateInput(rentTool.inputSchema, { bytes: 10 * 1024 * 1024 }), []);
});

test("account mode, fixed size (Config)", async () => {
  const s = sc(await rentTool.handler({ program: "counter", account: "Config" }, ctx));
  const space = s["space"] as { total: number; fixed: number };
  assert.equal(space.total, 82);
  assert.equal(s["dataLen"], 82);
  assert.equal(s["lamports"], rentExemptMinimum(82));
  assert.deepEqual(s["notes"], []);
});

test("account mode, dynamic fields with and without dynamicBytes (Counter)", async () => {
  const r = await rentTool.handler({ program: "counter", account: "counter" }, ctx);
  const s = sc(r);
  const space = s["space"] as { total: number | null; fixed: number; account: string };
  assert.equal(space.account, "Counter");
  assert.equal(space.total, null);
  assert.equal(s["dataLen"], space.fixed);
  const notes = s["notes"] as string[];
  assert.equal(notes.length, 1);
  assert.match(notes[0] ?? "", /dynamic fields \(name: String\)/);
  assert.match(notes[0] ?? "", /dynamicBytes/);
  assert.match(r.content[0]?.text ?? "", /note: Counter has dynamic fields/);

  const withDyn = sc(await rentTool.handler({ program: "counter", account: "Counter", dynamicBytes: 32 }, ctx));
  assert.equal(withDyn["dataLen"], space.fixed + 32);
  assert.equal(withDyn["lamports"], rentExemptMinimum(space.fixed + 32));
});

test("account mode passes zero-copy warnings through (Oracle)", async () => {
  const s = sc(await rentTool.handler({ program: "counter", account: "Oracle" }, ctx));
  assert.ok((s["notes"] as string[]).some((n) => /zero-copy/.test(n)));
  assert.equal(s["dataLen"], (s["space"] as { fixed: number }).fixed);
});

test("mode errors", async () => {
  await assert.rejects(rentTool.handler({ bytes: 10, program: "counter", account: "Config" }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /not both/);
    return true;
  });
  await assert.rejects(rentTool.handler({}, ctx), ToolInputError);
  await assert.rejects(rentTool.handler({ program: "counter" }, ctx), /missing account/);
  await assert.rejects(rentTool.handler({ bytes: 1, dynamicBytes: 2 }, ctx), /dynamicBytes only applies/);
  await assert.rejects(rentTool.handler({ program: "counter", account: "Nope" }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /Available accounts/);
    return true;
  });
  await assert.rejects(rentTool.handler({ program: "counter", account: "Counter", dynamicBytes: 10 * 1024 * 1024 }, ctx), ToolInputError);
});
