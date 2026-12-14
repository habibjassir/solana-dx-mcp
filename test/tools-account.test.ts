import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { accountDecodeTool, accountTools } from "../src/tools/account.ts";
import { ToolInputError } from "../src/mcp/types.ts";
import type { ToolContext, ToolResult } from "../src/mcp/types.ts";
import { validateInput } from "../src/mcp/validate.ts";
import { base58Encode } from "../src/solana/base58.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/solana/program-errors.ts";

const workspace = path.join(import.meta.dirname, "fixtures", "workspace-basic");
const ctx: ToolContext = { cwd: workspace, env: {} };
const COUNTER_PROGRAM = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";

const key = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);
const addr = (fill: number): string => base58Encode(key(fill));

// --- crafted account data -----------------------------------------------------------------------

function counterData(): Uint8Array {
  const name = new TextEncoder().encode("alice");
  const data = new Uint8Array(8 + 32 + 8 + 1 + 4 + name.length + 9 + 4 + 3); // 3 unused bytes
  const v = new DataView(data.buffer);
  data.set([255, 176, 4, 245, 188, 253, 124, 25], 0);
  let o = 8;
  data.set(key(9), o);
  o += 32;
  v.setBigUint64(o, 9007199254740993n, true);
  o += 8;
  data[o++] = 254;
  v.setUint32(o, name.length, true);
  o += 4;
  data.set(name, o);
  o += name.length;
  data[o++] = 1;
  v.setBigInt64(o, -5n, true);
  o += 8;
  data.set([0xde, 0xad, 0xbe, 0xef], o);
  return data;
}

function mintData(): Uint8Array {
  const data = new Uint8Array(82);
  const v = new DataView(data.buffer);
  v.setUint32(0, 1, true);
  data.set(key(1), 4);
  v.setBigUint64(36, 1_000_000_000n, true);
  data[44] = 6;
  data[45] = 1;
  return data;
}

function tokenAccountData(length = 165): Uint8Array {
  const data = new Uint8Array(length);
  const v = new DataView(data.buffer);
  data.set(key(2), 0);
  data.set(key(3), 32);
  v.setBigUint64(64, 42n, true);
  data[108] = 1;
  if (length > 165) data[165] = 2;
  return data;
}

interface FakeAccount {
  lamports: number;
  owner: string;
  data: Uint8Array;
  executable?: boolean;
}

const ACCOUNTS = new Map<string, FakeAccount>([
  [addr(10), { lamports: 2_000_000, owner: COUNTER_PROGRAM, data: counterData() }],
  [addr(11), { lamports: 1_461_600, owner: TOKEN_PROGRAM_ID, data: mintData() }],
  [addr(12), { lamports: 2_039_280, owner: TOKEN_PROGRAM_ID, data: tokenAccountData() }],
  [addr(13), { lamports: 1_000, owner: addr(99), data: Uint8Array.from({ length: 300 }, (_, i) => i % 256) }],
  [addr(14), { lamports: 3_000_000, owner: TOKEN_2022_PROGRAM_ID, data: tokenAccountData(170) }],
  [addr(15), { lamports: 5_000_000, owner: COUNTER_PROGRAM, data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) }],
]);
const RPC_ERROR_ADDRESS = addr(16);

let server: http.Server;
let rpcUrl: string;
let closedUrl: string;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const msg = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      const reply = (payload: Record<string, unknown>): void => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }));
      };
      if (msg.method === "getAccountInfo") {
        const address = msg.params[0] as string;
        if (address === RPC_ERROR_ADDRESS) return reply({ error: { code: -32602, message: "Invalid param: boom" } });
        const acc = ACCOUNTS.get(address);
        const value = acc
          ? {
              lamports: acc.lamports,
              owner: acc.owner,
              data: [Buffer.from(acc.data).toString("base64"), "base64"],
              executable: acc.executable ?? false,
              rentEpoch: 0,
              space: acc.data.length,
            }
          : null;
        return reply({ result: { context: { slot: 123 }, value } });
      }
      if (msg.method === "getMinimumBalanceForRentExemption") {
        const len = msg.params[0] as number;
        return reply({ result: (128 + len) * 3480 * 2 });
      }
      reply({ error: { code: -32601, message: "Method not found" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const tmp = http.createServer();
  await new Promise<void>((resolve) => tmp.listen(0, "127.0.0.1", resolve));
  closedUrl = `http://127.0.0.1:${(tmp.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => tmp.close(() => resolve()));
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const sc = (r: ToolResult): Record<string, unknown> => {
  assert.ok(r.structuredContent);
  assert.notEqual(r.isError, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.structuredContent)), r.structuredContent);
  return r.structuredContent;
};
const text = (r: ToolResult): string => r.content[0]?.text ?? "";
const run = (address: string, extra: Record<string, string> = {}): Promise<ToolResult> =>
  accountDecodeTool.handler({ address, rpcUrl, workspace, ...extra }, ctx);

// --- tests --------------------------------------------------------------------------------------

test("accountTools exports account_decode with the CLI spec and a strict schema", () => {
  assert.deepEqual(accountTools.map((t) => t.name), ["account_decode"]);
  assert.equal(accountDecodeTool.title, "Decode an account");
  assert.deepEqual(accountDecodeTool.cli, { command: "account", positional: ["address"] });
  assert.equal(accountDecodeTool.inputSchema.additionalProperties, false);
  assert.deepEqual(accountDecodeTool.inputSchema.required, ["address"]);
  assert.match(accountDecodeTool.description, /local validator/);
  assert.equal(validateInput(accountDecodeTool.inputSchema, { address: "short" }).length > 0, true);
  assert.equal(validateInput(accountDecodeTool.inputSchema, { address: addr(10), extra: 1 }).length > 0, true);
  assert.deepEqual(validateInput(accountDecodeTool.inputSchema, { address: addr(10), rpcUrl }), []);
});

test("Anchor account owned by a workspace program is decoded with its IDL", async () => {
  const r = await run(addr(10));
  const s = sc(r);
  assert.equal(s["address"], addr(10));
  assert.equal(s["slot"], 123);
  assert.equal(s["exists"], true);
  assert.equal(s["lamports"], 2_000_000);
  assert.equal(s["sol"], "0.002");
  assert.equal(s["owner"], COUNTER_PROGRAM);
  assert.equal(s["ownerName"], "counter");
  assert.equal(s["executable"], false);
  const space = counterData().length;
  assert.equal(s["space"], space);
  assert.equal(s["rentExemptMinimum"], (128 + space) * 6960);
  assert.equal(s["rentExempt"], true);
  assert.equal("raw" in s, false);
  assert.deepEqual(s["decoded"], {
    kind: "anchor",
    program: "counter",
    account: "Counter",
    value: { authority: addr(9), count: "9007199254740993", bump: 254, name: "alice", last_reset: "-5", tag: "deadbeef" },
    extraBytes: 3,
    warnings: [],
  });
  const t = text(r);
  assert.match(t, /owner: +Fg6P\S+ \(counter\)/);
  assert.match(t, /lamports: +2000000 \(0\.002 SOL\)/);
  assert.match(t, /rent: +rent-exempt/);
  assert.match(t, /Decoded: counter::Counter \(Anchor IDL\)/);
  assert.match(t, /^ {2}count: 9007199254740993$/m);
  assert.match(t, /^ {2}name: alice$/m);
  assert.match(t, /3 unused byte/);
});

test("Workspace-owned data without a matching discriminator falls back to raw with a note", async () => {
  const s = sc(await run(addr(15)));
  assert.equal(s["ownerName"], "counter");
  assert.equal("decoded" in s, false);
  assert.deepEqual(s["raw"], { length: 9, hexPreview: "010203040506070809", truncated: false });
  assert.ok((s["notes"] as string[]).some((n) => n.includes("discriminator")));
});

test("SPL Token mint", async () => {
  const r = await run(addr(11));
  const s = sc(r);
  assert.equal(s["ownerName"], "Token Program");
  assert.equal(s["rentExempt"], true);
  assert.deepEqual(s["decoded"], {
    kind: "spl-token-mint",
    value: { mintAuthority: addr(1), supply: "1000000000", decimals: 6, isInitialized: true, freezeAuthority: null, extensionBytes: 0 },
  });
  assert.match(text(r), /Decoded: SPL Token mint/);
  assert.match(text(r), /^ {2}decimals: 6$/m);
  assert.match(text(r), /^ {2}freezeAuthority: null$/m);
});

test("SPL Token account and Token-2022 account with extensions", async () => {
  const s = sc(await run(addr(12)));
  assert.deepEqual(s["decoded"], {
    kind: "spl-token-account",
    value: {
      mint: addr(2),
      owner: addr(3),
      amount: "42",
      delegate: null,
      state: "initialized",
      isNative: null,
      delegatedAmount: "0",
      closeAuthority: null,
      extensionBytes: 0,
    },
  });
  const s22 = sc(await run(addr(14)));
  assert.equal(s22["ownerName"], "Token-2022 Program");
  const d = s22["decoded"] as { kind: string; value: Record<string, unknown> };
  assert.equal(d.kind, "spl-token-account");
  assert.equal(d.value["extensionBytes"], 5);
});

test("Unknown owner: raw hex preview truncated to 256 bytes, not rent-exempt", async () => {
  const r = await run(addr(13));
  const s = sc(r);
  assert.equal("ownerName" in s, false);
  assert.equal(s["rentExempt"], false);
  const raw = s["raw"] as { length: number; hexPreview: string; truncated: boolean };
  assert.equal(raw.length, 300);
  assert.equal(raw.truncated, true);
  assert.equal(raw.hexPreview.length, 512);
  assert.ok(raw.hexPreview.startsWith("000102"));
  assert.match(text(r), /NOT rent-exempt/);
  assert.match(text(r), /Raw data: 300 bytes \(first 256 shown\)/);
  assert.match(text(r), /^ {2}0000 {2}000102/m);
});

test("Missing account is a normal result with exists: false", async () => {
  const r = await run(addr(20));
  const s = sc(r);
  assert.deepEqual(s, { address: addr(20), slot: 123, exists: false });
  assert.match(text(r), /not found at slot 123/);
});

test("RPC error, unreachable endpoint and invalid address throw ToolInputError", async () => {
  await assert.rejects(run(RPC_ERROR_ADDRESS), (e: unknown) => e instanceof ToolInputError && /boom/.test(e.message));
  await assert.rejects(
    accountDecodeTool.handler({ address: addr(10), rpcUrl: closedUrl }, ctx),
    (e: unknown) => e instanceof ToolInputError && /Cannot reach the RPC endpoint/.test(e.message),
  );
  await assert.rejects(run("0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl"), (e: unknown) => e instanceof ToolInputError && /Invalid public key/.test(e.message));
  await assert.rejects(
    accountDecodeTool.handler({ address: addr(10), rpcUrl: "ftp://x" }, ctx),
    (e: unknown) => e instanceof ToolInputError,
  );
});

test("Without a workspace the owner of an Anchor account is shown raw", async () => {
  const s = sc(await accountDecodeTool.handler({ address: addr(10), rpcUrl, workspace: path.join(import.meta.dirname, "no-such-dir") }, ctx));
  assert.equal("ownerName" in s, false);
  assert.ok("raw" in s);
});

test("a malformed RPC account is an input error, not a TypeError", async () => {
  const bad = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: { lamports: -1, owner: "x", data: [], executable: false } } }));
    });
  });
  await new Promise<void>((resolve) => bad.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(bad.address() as AddressInfo).port}`;
  try {
    await assert.rejects(
      () => accountDecodeTool.handler({ address: addr(10), rpcUrl: url, workspace }, ctx),
      (err: unknown) => err instanceof ToolInputError && /unexpected RPC response/.test(err.message),
    );
  } finally {
    await new Promise<void>((resolve) => bad.close(() => resolve()));
  }
});

test("a missing account does not print the RPC path or query", async () => {
  const r = await run(addr(77), { rpcUrl: `${rpcUrl}/secret-key?token=abc` }).catch((e: unknown) => e);
  const msg = r instanceof Error ? r.message : text(r as ToolResult);
  assert.doesNotMatch(msg, /secret-key|token=abc/);
});

test("a hostile 9 MB account is truncated within the output budget and quickly", async () => {
  const program = addr(40);
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-big-"));
  const idl = {
    address: program,
    metadata: { name: "big", version: "0.1.0", spec: "0.1.0" },
    instructions: [],
    accounts: [{ name: "Big", discriminator: [1, 2, 3, 4, 5, 6, 7, 8] }],
    types: [{ name: "Big", type: { kind: "struct", fields: [{ name: "items", type: { vec: "string" } }] } }],
  };
  const count = 2000;
  const strLen = 4500;
  const data = new Uint8Array(8 + 4 + count * (4 + strLen)).fill(97);
  const view = new DataView(data.buffer);
  data.set([1, 2, 3, 4, 5, 6, 7, 8], 0);
  view.setUint32(8, count, true);
  let o = 12;
  for (let i = 0; i < count; i++) {
    view.setUint32(o, strLen, true);
    o += 4 + strLen;
  }
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: {
      context: { slot: 7 },
      value: { lamports: 1, owner: program, data: [Buffer.from(data).toString("base64"), "base64"], executable: false, rentEpoch: 0, space: data.length },
    },
  });
  const big = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    req.on("end", () => {
      const method = (JSON.parse(raw) as { method: string }).method;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(method === "getAccountInfo" ? body : JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1_000_000_000 }));
    });
  });
  try {
    await mkdir(path.join(dir, "target", "idl"), { recursive: true });
    await writeFile(path.join(dir, "Anchor.toml"), `[programs.localnet]\nbig = "${program}"\n`);
    await writeFile(path.join(dir, "target", "idl", "big.json"), JSON.stringify(idl));
    await new Promise<void>((resolve) => big.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(big.address() as AddressInfo).port}`;
    const start = Date.now();
    const r = await accountDecodeTool.handler({ address: addr(41), rpcUrl: url, workspace: dir }, ctx);
    const elapsed = Date.now() - start;
    assert.equal(sc(r)["truncated"], true);
    const structuredSize = JSON.stringify(r.structuredContent).length;
    assert.ok(structuredSize <= 600_000, `structured result is ${structuredSize} characters`);
    assert.ok(JSON.stringify(r).length <= 900_000, `result is ${JSON.stringify(r).length} characters`);
    assert.ok(elapsed < 2000, `took ${elapsed} ms`);
  } finally {
    await new Promise<void>((resolve) => big.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
