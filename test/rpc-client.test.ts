import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createRpcClient,
  displayRpcUrl,
  getAccountInfo,
  getHealth,
  getMinimumBalanceForRentExemption,
  getSignaturesForAddress,
  getTransaction,
  getVersion,
  rpcUrlFromEnv,
} from "../src/rpc/client.ts";
import { DEFAULT_RPC_URL, RpcError } from "../src/rpc/types.ts";

interface Captured {
  url: string;
  init: RequestInit | undefined;
  body: { jsonrpc: string; id: number; method: string; params: unknown[] };
}

function fakeFetch(reply: (req: Captured) => Response, log: Captured[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req: Captured = { url: String(input), init, body: JSON.parse(String(init?.body)) };
    log.push(req);
    return reply(req);
  }) as typeof fetch;
}

function jsonReply(result: unknown): (req: Captured) => Response {
  return (req) => Response.json({ jsonrpc: "2.0", id: req.body.id, result });
}

const URL_ = "http://rpc.example:8899";

// ---------- rpcUrlFromEnv ----------

test("rpcUrlFromEnv: default when unset or blank", () => {
  assert.equal(rpcUrlFromEnv({}), DEFAULT_RPC_URL);
  assert.equal(rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "   " }), DEFAULT_RPC_URL);
});

test("rpcUrlFromEnv: trims and accepts http/https", () => {
  assert.equal(rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "  https://api.devnet.solana.com " }), "https://api.devnet.solana.com");
  assert.equal(rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "http://localhost:8899" }), "http://localhost:8899");
});

test("rpcUrlFromEnv: rejects bad scheme, invalid URL and credentials", () => {
  assert.throws(() => rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "ws://localhost:8900" }), /http: or https:/);
  assert.throws(() => rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "file:///etc/passwd" }), /http: or https:/);
  assert.throws(() => rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "not a url" }), /not a valid URL/);
  assert.throws(() => rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "https://user:pass@rpc.example" }), /credentials/);
  assert.throws(() => rpcUrlFromEnv({ SOLANA_DX_RPC_URL: "https://user@rpc.example" }), /credentials/);
});

// ---------- request shape and helpers (fake fetch) ----------

test("call: POSTs a JSON-RPC 2.0 envelope with incrementing ids", async () => {
  const log: Captured[] = [];
  const c = createRpcClient(URL_, { fetch: fakeFetch(jsonReply(42), log) });
  assert.equal(c.url, URL_);
  assert.equal(await c.call<number>("getSlot", []), 42);
  await c.call("getSlot", [{ commitment: "confirmed" }]);
  assert.equal(log.length, 2);
  const first = log[0];
  assert.ok(first);
  assert.equal(first.url, URL_);
  assert.equal(first.init?.method, "POST");
  assert.equal(new Headers(first.init?.headers).get("content-type"), "application/json");
  assert.ok(first.init?.signal instanceof AbortSignal);
  assert.deepEqual(first.body, { jsonrpc: "2.0", id: 1, method: "getSlot", params: [] });
  assert.equal(log[1]?.body.id, 2);
});

test("helpers send the expected params and unwrap results", async () => {
  const log: Captured[] = [];
  const results: Record<string, unknown> = {
    getAccountInfo: { context: { slot: 7 }, value: null },
    getTransaction: null,
    getSignaturesForAddress: [],
    getMinimumBalanceForRentExemption: 890880,
    getHealth: "ok",
    getVersion: { "solana-core": "2.1.0", "feature-set": 1 },
  };
  const c = createRpcClient(URL_, { fetch: fakeFetch((req) => jsonReply(results[req.body.method])(req), log) });

  assert.deepEqual(await getAccountInfo(c, "Addr1"), { slot: 7, value: null });
  assert.equal(await getTransaction(c, "Sig1"), null);
  assert.deepEqual(await getSignaturesForAddress(c, "Addr1", 10), []);
  assert.equal(await getMinimumBalanceForRentExemption(c, 0), 890880);
  assert.equal(await getHealth(c), "ok");
  assert.deepEqual(await getVersion(c), { "solana-core": "2.1.0", "feature-set": 1 });

  assert.deepEqual(
    log.map((r) => [r.body.method, r.body.params]),
    [
      ["getAccountInfo", ["Addr1", { encoding: "base64", commitment: "confirmed" }]],
      ["getTransaction", ["Sig1", { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]],
      ["getSignaturesForAddress", ["Addr1", { limit: 10, commitment: "confirmed" }]],
      ["getMinimumBalanceForRentExemption", [0]],
      ["getHealth", []],
      ["getVersion", []],
    ],
  );
});

test("getSignaturesForAddress rejects out-of-range limits without calling", async () => {
  const log: Captured[] = [];
  const c = createRpcClient(URL_, { fetch: fakeFetch(jsonReply([]), log) });
  for (const bad of [0, 1001, 1.5, Number.NaN]) {
    await assert.rejects(getSignaturesForAddress(c, "A", bad), RangeError);
  }
  await getSignaturesForAddress(c, "A", 1000);
  assert.equal(log.length, 1);
});

test("JSON-RPC error maps to RpcError(message, code, data)", async () => {
  const c = createRpcClient(URL_, {
    fetch: fakeFetch((req) =>
      Response.json({ jsonrpc: "2.0", id: req.body.id, error: { code: -32602, message: "Invalid param", data: { x: 1 } } }),
    ),
  });
  await assert.rejects(c.call("getAccountInfo", ["bad"]), (err: unknown) => {
    assert.ok(err instanceof RpcError);
    assert.equal(err.message, "Invalid param");
    assert.equal(err.code, -32602);
    assert.deepEqual(err.data, { x: 1 });
    return true;
  });
});

test("getHealth: unhealthy node error and non-ok result both throw RpcError", async () => {
  const errClient = createRpcClient(URL_, {
    fetch: fakeFetch((req) =>
      Response.json({ jsonrpc: "2.0", id: req.body.id, error: { code: -32005, message: "Node is behind" } }),
    ),
  });
  await assert.rejects(getHealth(errClient), (err: unknown) => err instanceof RpcError && err.code === -32005);
  const weird = createRpcClient(URL_, { fetch: fakeFetch(jsonReply("behind")) });
  await assert.rejects(getHealth(weird), (err: unknown) => err instanceof RpcError && /unhealthy/.test(err.message));
});

test("HTTP 500 maps to RpcError with the status", async () => {
  const c = createRpcClient(URL_, { fetch: fakeFetch(() => new Response("boom", { status: 500 })) });
  await assert.rejects(c.call("getSlot", []), (err: unknown) => {
    assert.ok(err instanceof RpcError);
    assert.match(err.message, /HTTP 500/);
    assert.equal(err.code, undefined);
    return true;
  });
});

test("invalid JSON and non-object bodies map to RpcError", async () => {
  const bad = createRpcClient(URL_, { fetch: fakeFetch(() => new Response("<html>nope")) });
  await assert.rejects(bad.call("getSlot", []), (err: unknown) => err instanceof RpcError && /invalid JSON/.test(err.message));
  const arr = createRpcClient(URL_, { fetch: fakeFetch(() => Response.json([1, 2])) });
  await assert.rejects(arr.call("getSlot", []), RpcError);
});

test("network failure maps to the 'cannot reach' RpcError", async () => {
  const c = createRpcClient(URL_, {
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  await assert.rejects(c.call("getSlot", []), (err: unknown) => {
    assert.ok(err instanceof RpcError);
    assert.equal(err.code, undefined);
    assert.match(err.message, /Cannot reach the RPC endpoint at http:\/\/rpc\.example:8899/);
    assert.match(err.message, /solana-dx validator/);
    return true;
  });
});

test("oversized streamed response is aborted (fake fetch, no content-length)", async () => {
  let pulls = 0;
  const c = createRpcClient(URL_, {
    maxResponseBytes: 1024,
    fetch: fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls++;
              controller.enqueue(new Uint8Array(512).fill(32));
              if (pulls > 100) controller.close();
            },
          }),
        ),
    ),
  });
  await assert.rejects(c.call("getSlot", []), (err: unknown) => err instanceof RpcError && /too large/.test(err.message));
  assert.ok(pulls < 10, `stopped reading early (pulls=${pulls})`);
});

// ---------- real local HTTP server ----------

let server: Server;
let base: string;
let mode: "ok" | "hang" | "big" | "error" = "ok";

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    req.on("end", () => {
      if (mode === "hang") return; // never respond
      const body = JSON.parse(raw) as { id: number; method: string; params: unknown[] };
      if (mode === "big") {
        res.writeHead(200, { "content-type": "application/json", "content-length": String(10_000) });
        res.end("x".repeat(10_000));
        return;
      }
      if (mode === "error") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { method: body.method, params: body.params, ct: req.headers["content-type"], httpMethod: req.method } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("real server: round trip with global fetch", async () => {
  mode = "ok";
  const c = createRpcClient(base);
  const r = await c.call<{ method: string; params: unknown[]; ct: string; httpMethod: string }>("getBalance", ["A"]);
  assert.deepEqual(r, { method: "getBalance", params: ["A"], ct: "application/json", httpMethod: "POST" });
});

test("real server: JSON-RPC error", async () => {
  mode = "error";
  const c = createRpcClient(base);
  await assert.rejects(c.call("nope", []), (err: unknown) => err instanceof RpcError && err.code === -32601);
});

test("real server: timeout", async () => {
  mode = "hang";
  const c = createRpcClient(base, { timeoutMs: 100 });
  const started = Date.now();
  await assert.rejects(c.call("getSlot", []), (err: unknown) => {
    assert.ok(err instanceof RpcError);
    assert.match(err.message, /timed out after 100 ms/);
    return true;
  });
  assert.ok(Date.now() - started < 1500);
});

test("real server: oversized response (content-length)", async () => {
  mode = "big";
  const c = createRpcClient(base, { maxResponseBytes: 1000 });
  await assert.rejects(c.call("getSlot", []), (err: unknown) => err instanceof RpcError && /too large/.test(err.message));
});

test("real server: connection refused on a closed port", async () => {
  const tmp = createServer();
  await new Promise<void>((resolve) => tmp.listen(0, "127.0.0.1", resolve));
  const port = (tmp.address() as AddressInfo).port;
  await new Promise<void>((resolve) => tmp.close(() => resolve()));
  const url = `http://127.0.0.1:${port}`;
  const c = createRpcClient(url, { timeoutMs: 2000 });
  await assert.rejects(c.call("getSlot", []), (err: unknown) => {
    assert.ok(err instanceof RpcError);
    assert.equal(err.code, undefined);
    assert.ok(err.message.startsWith(`Cannot reach the RPC endpoint at ${url}`));
    return true;
  });
});

// ---------- displayRpcUrl, redirects, remote messages ----------

test("displayRpcUrl hides path and query", () => {
  assert.equal(displayRpcUrl("http://127.0.0.1:8899"), "http://127.0.0.1:8899");
  assert.equal(displayRpcUrl("http://127.0.0.1:8899/"), "http://127.0.0.1:8899");
  assert.equal(displayRpcUrl("https://rpc.example/?api-key=SECRET"), "https://rpc.example/…");
  assert.equal(displayRpcUrl("https://rpc.example/v2/SECRETTOKEN"), "https://rpc.example/…");
  assert.doesNotMatch(displayRpcUrl("https://rpc.example/v2/SECRETTOKEN?k=SECRET"), /SECRET/);
  assert.equal(displayRpcUrl("not a url"), "<invalid URL>");
});

test("errors never echo the path or query of the URL", async () => {
  const url = "https://rpc.example/v2/SECRETTOKEN?api-key=SECRET";
  const down = createRpcClient(url, {
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  await assert.rejects(getHealth(down), (e: unknown) => {
    assert.ok(e instanceof RpcError);
    assert.doesNotMatch(e.message, /SECRET/);
    assert.match(e.message, /https:\/\/rpc\.example\/…/);
    return true;
  });
  const http500 = createRpcClient(url, { fetch: (async () => new Response("x", { status: 500 })) as typeof fetch });
  await assert.rejects(getHealth(http500), (e: unknown) => e instanceof RpcError && !/SECRET/.test(e.message));
});

test("remote JSON-RPC error messages are truncated to 300 chars", async () => {
  const c = createRpcClient(URL_, {
    fetch: fakeFetch((req) => Response.json({ jsonrpc: "2.0", id: req.body.id, error: { code: -32000, message: "x".repeat(1000) } })),
  });
  await assert.rejects(getHealth(c), (e: unknown) => e instanceof RpcError && e.message.length <= 301 && e.code === -32000);
});

test("fetch is called with redirect: error", async () => {
  const log: Captured[] = [];
  const c = createRpcClient(URL_, { fetch: fakeFetch(jsonReply("ok"), log) });
  await getHealth(c);
  assert.equal(log[0]?.init?.redirect, "error");
});

test("a 30x response is not followed and becomes an RpcError", async () => {
  let hits = 0;
  const target = createServer((_q, r) => {
    hits++;
    r.end("{}");
  });
  const redirector = createServer((_q, r) => {
    r.writeHead(302, { location: `http://127.0.0.1:${(target.address() as AddressInfo).port}/` });
    r.end();
  });
  await new Promise<void>((res) => target.listen(0, "127.0.0.1", res));
  await new Promise<void>((res) => redirector.listen(0, "127.0.0.1", res));
  try {
    const c = createRpcClient(`http://127.0.0.1:${(redirector.address() as AddressInfo).port}`);
    await assert.rejects(getHealth(c), RpcError);
    assert.equal(hits, 0);
  } finally {
    target.close();
    redirector.close();
  }
});
