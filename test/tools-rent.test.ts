import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  const zero = await rentTool.handler({ source: "estimate", bytes: 0 }, ctx);
  const s0 = sc(zero);
  assert.equal(s0["lamports"], 890880);
  assert.equal(s0["sol"], "0.00089088");
  assert.equal(s0["dataLen"], 0);
  assert.equal(s0["estimated"], true);
  assert.deepEqual(s0["rentParams"], { lamportsPerByteYear: 3480, exemptionThreshold: 2 });
  assert.deepEqual(s0["notes"], []);
  assert.equal("space" in s0, false);
  assert.match(zero.content[0]?.text ?? "", /\(estimated with default rent parameters\)/);

  const s165 = sc(await rentTool.handler({ source: "estimate", bytes: 165 }, ctx));
  assert.equal(s165["lamports"], 2039280);
  assert.equal(s165["sol"], "0.00203928");
});

test("bytes limits come from the schema", () => {
  assert.notDeepEqual(validateInput(rentTool.inputSchema, { bytes: 10 * 1024 * 1024 + 1 }), []);
  assert.notDeepEqual(validateInput(rentTool.inputSchema, { bytes: -1 }), []);
  assert.deepEqual(validateInput(rentTool.inputSchema, { bytes: 10 * 1024 * 1024 }), []);
});

test("account mode, fixed size (Config)", async () => {
  const s = sc(await rentTool.handler({ source: "estimate", program: "counter", account: "Config" }, ctx));
  const space = s["space"] as { total: number; fixed: number };
  assert.equal(space.total, 82);
  assert.equal(s["dataLen"], 82);
  assert.equal(s["lamports"], rentExemptMinimum(82));
  assert.deepEqual(s["notes"], []);
});

test("account mode, dynamic fields with and without dynamicBytes (Counter)", async () => {
  const r = await rentTool.handler({ source: "estimate", program: "counter", account: "counter" }, ctx);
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

  const withDyn = sc(await rentTool.handler({ source: "estimate", program: "counter", account: "Counter", dynamicBytes: 32 }, ctx));
  assert.equal(withDyn["dataLen"], space.fixed + 32);
  assert.equal(withDyn["lamports"], rentExemptMinimum(space.fixed + 32));
});

test("account mode sizes a zero-copy account with its C layout (Oracle)", async () => {
  const s = sc(await rentTool.handler({ source: "estimate", program: "counter", account: "Oracle" }, ctx));
  // 8 (discriminator) + price u64 (8) + expo i32 (4) + padding [u8; 4] (4); repr(C), no implicit padding.
  const space = s["space"] as { total: number; fixed: number; account: string };
  assert.equal(space.account, "Oracle");
  assert.equal(space.fixed, 24);
  assert.equal(space.total, 24);
  assert.equal(s["dataLen"], 24);
  assert.equal(s["lamports"], rentExemptMinimum(24));
  assert.ok(!(s["notes"] as string[]).some((n) => /zero-copy/.test(n)));
  assert.deepEqual(s["notes"], []);
});

test("mode errors", async () => {
  await assert.rejects(rentTool.handler({ source: "estimate", bytes: 10, program: "counter", account: "Config" }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /not both/);
    return true;
  });
  await assert.rejects(rentTool.handler({ source: "estimate" }, ctx), ToolInputError);
  await assert.rejects(rentTool.handler({ source: "estimate", program: "counter" }, ctx), /missing account/);
  await assert.rejects(rentTool.handler({ source: "estimate", bytes: 1, dynamicBytes: 2 }, ctx), /dynamicBytes only applies/);
  await assert.rejects(rentTool.handler({ source: "estimate", program: "counter", account: "Nope" }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /Available accounts/);
    return true;
  });
  await assert.rejects(rentTool.handler({ source: "estimate", program: "counter", account: "Counter", dynamicBytes: 10 * 1024 * 1024 }, ctx), ToolInputError);
});

// ---------------------------------------------------------------------------------------------
// source: auto | rpc | estimate, against a local fake RPC

interface FakeRpc {
  url: string;
  requests: Array<{ method: string; params: unknown[] }>;
  close(): Promise<void>;
}

async function fakeRpc(answer: (dataLen: number) => unknown): Promise<FakeRpc> {
  const requests: FakeRpc["requests"] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    req.on("end", () => {
      const msg = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      requests.push({ method: msg.method, params: msg.params });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: answer(msg.params[0] as number) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A local URL nobody listens on (port taken from a server that was closed again). */
async function closedUrl(): Promise<string> {
  const rpc = await fakeRpc(() => 0);
  await rpc.close();
  return rpc.url;
}

test("schema accepts source and rpcUrl", () => {
  assert.deepEqual(validateInput(rentTool.inputSchema, { bytes: 1, source: "rpc", rpcUrl: "http://127.0.0.1:8899" }), []);
  assert.notDeepEqual(validateInput(rentTool.inputSchema, { bytes: 1, source: "cluster" }), []);
});

test("auto and rpc modes use the validator's answer", async () => {
  const rpc = await fakeRpc((n) => rentExemptMinimum(n));
  try {
    for (const source of [undefined, "auto", "rpc"] as const) {
      const r = await rentTool.handler({ bytes: 165, rpcUrl: rpc.url, ...(source ? { source } : {}) }, ctx);
      const s = sc(r);
      assert.equal(s["lamports"], 2039280);
      assert.equal(s["sol"], "0.00203928");
      assert.equal(s["source"], "rpc");
      assert.equal(s["estimated"], false);
      assert.equal(s["rpcUrl"], rpc.url);
      assert.deepEqual(s["notes"], []);
      assert.ok((r.content[0]?.text ?? "").includes(`(from the validator at ${rpc.url})`));
      assert.doesNotMatch(r.content[0]?.text ?? "", /estimated with default rent parameters/);
    }
    assert.equal(rpc.requests.length, 3);
    assert.deepEqual(rpc.requests[0], { method: "getMinimumBalanceForRentExemption", params: [165] });
  } finally {
    await rpc.close();
  }
});

test("account mode asks the validator for the computed data length", async () => {
  const rpc = await fakeRpc((n) => rentExemptMinimum(n));
  try {
    const s = sc(await rentTool.handler({ program: "counter", account: "Config", source: "rpc", rpcUrl: rpc.url }, ctx));
    assert.equal(s["dataLen"], 82);
    assert.equal(s["source"], "rpc");
    assert.deepEqual(rpc.requests[0]?.params, [82]);
  } finally {
    await rpc.close();
  }
});

test("a validator value that differs from the estimate adds a note with both", async () => {
  const rpc = await fakeRpc((n) => rentExemptMinimum(n) * 2);
  try {
    const r = await rentTool.handler({ bytes: 0, rpcUrl: rpc.url }, ctx);
    const s = sc(r);
    assert.equal(s["lamports"], 1781760);
    assert.equal(s["source"], "rpc");
    const notes = s["notes"] as string[];
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? "", /1781760/);
    assert.match(notes[0] ?? "", /890880/);
    assert.match(notes[0] ?? "", /differ from the defaults/);
    assert.match(r.content[0]?.text ?? "", /note: The validator reports 1781760/);
  } finally {
    await rpc.close();
  }
});

test("auto falls back to the estimate quickly when nothing listens", async () => {
  const url = await closedUrl();
  const started = Date.now();
  const r = await rentTool.handler({ bytes: 165, rpcUrl: url }, ctx);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2500, `fallback took ${elapsed} ms`);
  const s = sc(r);
  assert.equal(s["lamports"], 2039280);
  assert.equal(s["source"], "estimate");
  assert.equal(s["estimated"], true);
  assert.equal("rpcUrl" in s, false);
  assert.match(r.content[0]?.text ?? "", /\(estimated with default rent parameters\)/);
});

test("auto falls back when the validator answers with something unusable", async () => {
  const rpc = await fakeRpc(() => "lots");
  try {
    const s = sc(await rentTool.handler({ bytes: 165, rpcUrl: rpc.url }, ctx));
    assert.equal(s["source"], "estimate");
    assert.equal(s["lamports"], 2039280);
  } finally {
    await rpc.close();
  }
});

test("rpc mode fails when the validator is down", async () => {
  const url = await closedUrl();
  await assert.rejects(rentTool.handler({ bytes: 165, source: "rpc", rpcUrl: url }, ctx), (e: unknown) => {
    assert.ok(e instanceof ToolInputError);
    assert.match(e.message, /Cannot reach the RPC endpoint/);
    return true;
  });
});

test("an invalid rpcUrl is a ToolInputError in auto and rpc modes", async () => {
  for (const source of ["auto", "rpc"] as const) {
    await assert.rejects(rentTool.handler({ bytes: 1, source, rpcUrl: "ftp://example" }, ctx), ToolInputError);
  }
});

test("estimate mode never calls the RPC", async () => {
  const rpc = await fakeRpc((n) => rentExemptMinimum(n) * 2);
  try {
    const s = sc(await rentTool.handler({ bytes: 165, source: "estimate", rpcUrl: rpc.url }, ctx));
    assert.equal(s["source"], "estimate");
    assert.equal(s["estimated"], true);
    assert.equal(s["lamports"], 2039280);
    assert.equal(rpc.requests.length, 0);
  } finally {
    await rpc.close();
  }
});

test("remote rpcUrl is rejected in every source that would contact it, never a silent fallback", async () => {
  for (const source of ["auto", "rpc"] as const) {
    await assert.rejects(rentTool.handler({ bytes: 165, source, rpcUrl: "http://169.254.169.254" }, ctx), ToolInputError);
  }
});

test("rent output hides the path and query of the configured RPC URL", async () => {
  const rpc = await fakeRpc((n) => rentExemptMinimum(n));
  try {
    const withKey = { cwd: ctx.cwd, env: { SOLANA_DX_RPC_URL: `${rpc.url}/v2/SECRETTOKEN?k=SECRET` } };
    const r = await rentTool.handler({ bytes: 165, source: "rpc" }, withKey).catch((e: unknown) => e);
    const text = r instanceof Error ? r.message : JSON.stringify(r);
    assert.doesNotMatch(text, /SECRET/);
  } finally {
    await rpc.close();
  }
});
