import { test } from "node:test";
import assert from "node:assert/strict";
import { rpcFromContext, rpcUrlProperty } from "../src/tools/common.ts";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext } from "../src/mcp/types.ts";

const ctx = (env: Record<string, string | undefined> = {}): ToolContext => ({ cwd: ".", env });

test("rejects remote and look-alike hosts without env", async () => {
  for (const u of [
    "http://169.254.169.254/latest",
    "https://evil.example",
    "http://10.0.0.1:8899",
    "http://localhost.evil.example",
    "http://127.0.0.1.nip.io",
    "http://[::ffff:7f00:1]:8899",
    "http://evil.example/127.0.0.1",
    "http://evil.example/?h=localhost",
  ]) {
    await assert.rejects(rpcFromContext(ctx(), u), (e: unknown) => e instanceof ToolInputError && /SOLANA_DX_RPC_URL/.test(e.message), u);
  }
});

test("accepts loopback forms", async () => {
  for (const u of ["http://127.0.0.1:8899", "http://localhost:8899", "http://[::1]:8899", "https://LOCALHOST"]) {
    const c = await rpcFromContext(ctx(), u);
    assert.equal(c.url, u);
  }
});

test("a remote per-call URL is accepted only when equal to SOLANA_DX_RPC_URL", async () => {
  const env = { SOLANA_DX_RPC_URL: "https://rpc.example/v2/token" };
  assert.equal((await rpcFromContext(ctx(env), "https://rpc.example/v2/token")).url, "https://rpc.example/v2/token");
  await assert.rejects(rpcFromContext(ctx(env), "https://rpc.example/v2/other"), ToolInputError);
  await assert.rejects(rpcFromContext(ctx(env), "https://other.example/v2/token"), ToolInputError);
});

test("env-only remote works; a rejected URL does not fall back to env", async () => {
  const env = { SOLANA_DX_RPC_URL: "https://rpc.example" };
  assert.equal((await rpcFromContext(ctx(env))).url, "https://rpc.example");
  assert.equal((await rpcFromContext(ctx(env), "  ")).url, "https://rpc.example");
  await assert.rejects(rpcFromContext(ctx(env), "http://169.254.169.254"), ToolInputError);
});

test("malformed per-call URLs are ToolInputError", async () => {
  await assert.rejects(rpcFromContext(ctx(), "ftp://127.0.0.1"), ToolInputError);
  await assert.rejects(rpcFromContext(ctx(), "nope"), ToolInputError);
});

test("rpcUrlProperty documents the local-only rule", () => {
  assert.match(String(rpcUrlProperty["description"]), /SOLANA_DX_RPC_URL/);
});
