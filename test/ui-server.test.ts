import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UI_USAGE, parseUiArgs, runUi } from "../src/cli/ui.ts";
import { ToolInputError, ok } from "../src/mcp/types.ts";
import type { AnyToolDefinition, ToolContext } from "../src/mcp/types.ts";
import { allTools } from "../src/tools/index.ts";
import {
  CONTENT_SECURITY_POLICY,
  MAX_BODY_BYTES,
  isAllowedHost,
  isAllowedOrigin,
  isJsonContentType,
  matchApiRoute,
  prepareToolInput,
  tokenMatches,
} from "../src/ui/api.ts";
import { buildStaticMap, startUiServer } from "../src/ui/server.ts";
import type { UiServer } from "../src/ui/server.ts";
import { UI_TOKEN_HEADER } from "../src/ui/types.ts";

const TOKEN = "test-token-abcdefghijklmnopqrstuvwx";
const FAKE_WS = "fake-workspace-dir";

/** A port with nothing listening on it. */
async function closedPort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

const echoTool: AnyToolDefinition = {
  name: "echo_ws",
  title: "Echo",
  description: "Echoes its input.",
  inputSchema: { type: "object", properties: { workspace: { type: "string" }, n: { type: "integer" } } },
  cli: { command: "echo-ws" },
  handler: async (input: Record<string, unknown>) => ok("echo", { input }),
};
const noWsTool: AnyToolDefinition = {
  name: "echo_plain",
  title: "Echo plain",
  description: "Echoes its input; no workspace property.",
  inputSchema: { type: "object", properties: { n: { type: "integer" } } },
  cli: { command: "echo-plain" },
  handler: async (input: Record<string, unknown>) => ok("echo", { input }),
};
const badInputTool: AnyToolDefinition = {
  name: "bad_input",
  title: "Bad input",
  description: "Always throws ToolInputError.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "bad-input" },
  handler: async () => {
    throw new ToolInputError("Program \"x\" not found.");
  },
};
const crashTool: AnyToolDefinition = {
  name: "crash",
  title: "Crash",
  description: "Always throws a plain Error.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "crash" },
  handler: async () => {
    throw new Error("secret internal detail");
  },
};

let dir: string;
let uiDir: string;
let ctx: ToolContext;
let server: UiServer;
let base: string;
let symlinkCreated = false;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-ui-"));
  uiDir = path.join(dir, "ui");
  await mkdir(path.join(uiDir, "css"), { recursive: true });
  await mkdir(path.join(uiDir, "js"), { recursive: true });
  await writeFile(path.join(uiDir, "index.html"), "<!doctype html><title>t</title>");
  await writeFile(path.join(uiDir, "css", "a.css"), "body{}");
  await writeFile(path.join(uiDir, "js", "a.js"), "export {};");
  await writeFile(path.join(uiDir, "notes.md"), "not served");
  await writeFile(path.join(dir, "outside.txt"), "outside secret");
  try {
    await symlink(path.join(dir, "outside.txt"), path.join(uiDir, "link.txt"));
    symlinkCreated = true;
  } catch {
    symlinkCreated = false; // e.g. Windows without symlink privilege
  }
  // A directory junction needs no privilege on Windows; real-path containment must still hold.
  await mkdir(path.join(dir, "outside-dir"));
  await writeFile(path.join(dir, "outside-dir", "leak.js"), "export const leak = 1;");
  await symlink(path.join(dir, "outside-dir"), path.join(uiDir, "linked"), "junction");
  const cwd = path.join(dir, "cwd");
  await mkdir(cwd);
  ctx = { cwd, env: { SOLANA_DX_RPC_URL: `http://127.0.0.1:${await closedPort()}` } };
  server = await startUiServer({
    port: 0,
    token: TOKEN,
    workspace: FAKE_WS,
    ctx,
    tools: [...allTools, echoTool, noWsTool, badInputTool, crashTool],
    uiDir,
  });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${pathname}`, { ...init, headers: { [UI_TOKEN_HEADER]: TOKEN, ...(init.headers as Record<string, string>) } });
}

function post(pathname: string, body: string, headers: Record<string, string> = {}): Promise<Response> {
  return api(pathname, { method: "POST", body, headers: { origin: base, "content-type": "application/json", ...headers } });
}

/** Raw request through node:http (lets the test send arbitrary Host and path bytes). */
function raw(options: { path: string; method?: string; headers?: Record<string, string> }): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: server.port, path: options.path, method: options.method ?? "GET", headers: options.headers ?? {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("pure helpers", () => {
  test("host and origin checks are exact", () => {
    assert.equal(isAllowedHost("127.0.0.1:4848", 4848), true);
    assert.equal(isAllowedHost("localhost:4848", 4848), true);
    assert.equal(isAllowedHost("127.0.0.1", 4848), false);
    assert.equal(isAllowedHost("evil.example:4848", 4848), false);
    assert.equal(isAllowedHost(undefined, 4848), false);
    assert.equal(isAllowedOrigin("http://localhost:4848", 4848), true);
    assert.equal(isAllowedOrigin("http://127.0.0.1:4849", 4848), false);
    assert.equal(isAllowedOrigin("null", 4848), false);
    assert.equal(isAllowedOrigin(undefined, 4848), false);
  });

  test("token comparison", () => {
    assert.equal(tokenMatches(TOKEN, TOKEN), true);
    assert.equal(tokenMatches(`${TOKEN}x`, TOKEN), false);
    assert.equal(tokenMatches("", TOKEN), false);
    assert.equal(tokenMatches(undefined, TOKEN), false);
    assert.equal(tokenMatches("", ""), false);
  });

  test("json content type", () => {
    assert.equal(isJsonContentType("application/json"), true);
    assert.equal(isJsonContentType("Application/JSON; charset=utf-8"), true);
    assert.equal(isJsonContentType("text/plain"), false);
    assert.equal(isJsonContentType(undefined), false);
  });

  test("api routes", () => {
    assert.deepEqual(matchApiRoute("GET", "/api/tools"), { kind: "listTools" });
    assert.deepEqual(matchApiRoute("GET", "/api/status"), { kind: "status" });
    assert.deepEqual(matchApiRoute("POST", "/api/tools/rent_calculate"), { kind: "callTool", name: "rent_calculate" });
    assert.equal(matchApiRoute("GET", "/api/tools/rent_calculate").kind, "methodNotAllowed");
    assert.equal(matchApiRoute("POST", "/api/tools/a/b").kind, "notFound");
    assert.equal(matchApiRoute("GET", "/api/other").kind, "notFound");
  });

  test("prepareToolInput keeps an explicit workspace and skips tools without one", () => {
    const kept = prepareToolInput(echoTool, { workspace: "mine" }, FAKE_WS);
    assert.deepEqual(kept, { ok: true, input: { workspace: "mine" } });
    assert.deepEqual(prepareToolInput(noWsTool, {}, FAKE_WS), { ok: true, input: {} });
    assert.deepEqual(prepareToolInput(echoTool, {}, undefined), { ok: true, input: {} });
  });

  test("static map: allowed extensions only, no symlinks", async () => {
    const map = await buildStaticMap(uiDir);
    assert.deepEqual([...map.keys()].sort(), ["/css/a.css", "/index.html", "/js/a.js"]);
    assert.ok(![...map.keys()].some((k) => k.includes("leak")), "junction target must not be served");
    assert.equal((await buildStaticMap(path.join(dir, "missing"))).size, 0);
  });
});

describe("static files", () => {
  test("/ serves index.html with security headers and no-store", async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(await res.text(), /<title>t<\/title>/);
  });

  test("css and js content types", async () => {
    const css = await fetch(`${base}/css/a.css`);
    assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
    const js = await fetch(`${base}/js/a.js`);
    assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(await js.text(), "export {};");
  });

  test("HEAD has headers and no body", async () => {
    const res = await fetch(`${base}/css/a.css`, { method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), "6");
    assert.equal(await res.text(), "");
  });

  test("paths outside the map are 404, including traversal attempts", async () => {
    for (const p of ["/../package.json", "/%2e%2e/package.json", "/js/../../package.json", "/notes.md", "/link.txt", "/outside.txt", "/js/%2e%2e%2f%2e%2e%2fpackage.json", "/js/..%5c..%5cpackage.json"]) {
      const res = await raw({ path: p, headers: { host: `127.0.0.1:${server.port}` } });
      assert.equal(res.status, 404, p);
      assert.doesNotMatch(res.body, /outside secret|"version"/, p);
    }
    if (symlinkCreated) assert.equal((await fetch(`${base}/link.txt`)).status, 404);
    assert.equal((await fetch(`${base}/linked/leak.js`)).status, 404);
  });

  test("non-GET static requests are 405", async () => {
    const res = await fetch(`${base}/index.html`, { method: "POST", body: "x" });
    assert.equal(res.status, 405);
  });
});

describe("request guards", () => {
  test("wrong Host is 421 (DNS rebinding)", async () => {
    for (const host of ["evil.example", `evil.example:${server.port}`, "127.0.0.1", `127.0.0.1:${server.port + 1}`]) {
      const res = await raw({ path: "/", headers: { host } });
      assert.equal(res.status, 421, host);
      assert.equal(res.headers["content-security-policy"], CONTENT_SECURITY_POLICY);
    }
    const apiRes = await raw({ path: "/api/tools", headers: { host: "evil.example", [UI_TOKEN_HEADER]: TOKEN } });
    assert.equal(apiRes.status, 421);
  });

  test("localhost Host is accepted", async () => {
    const res = await raw({ path: "/", headers: { host: `localhost:${server.port}` } });
    assert.equal(res.status, 200);
  });

  test("API without token or with a wrong token is 401", async () => {
    for (const headers of [{}, { [UI_TOKEN_HEADER]: "wrong" }, { [UI_TOKEN_HEADER]: `${TOKEN}x` }]) {
      const res = await fetch(`${base}/api/tools`, { headers });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "unauthorized");
    }
    const postRes = await fetch(`${base}/api/tools/rent_calculate`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(postRes.status, 401);
  });

  test("POST with a foreign or missing Origin is 403", async () => {
    const foreign = await post("/api/tools/rent_calculate", '{"bytes":165}', { origin: "http://evil.example" });
    assert.equal(foreign.status, 403);
    const otherPort = await post("/api/tools/rent_calculate", '{"bytes":165}', { origin: `http://127.0.0.1:${server.port + 1}` });
    assert.equal(otherPort.status, 403);
    const missing = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/tools/rent_calculate",
          method: "POST",
          headers: { host: `127.0.0.1:${server.port}`, [UI_TOKEN_HEADER]: TOKEN, "content-type": "application/json" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end('{"bytes":165}');
    });
    assert.equal(missing, 403);
  });

  test("POST without application/json is rejected", async () => {
    const res = await post("/api/tools/rent_calculate", '{"bytes":165}', { "content-type": "text/plain" });
    assert.equal(res.status, 415);
  });

  test("body over 64 KiB is 413", async () => {
    const big = JSON.stringify({ bytes: 165, pad: "x".repeat(MAX_BODY_BYTES) });
    const res = await post("/api/tools/rent_calculate", big);
    assert.equal(res.status, 413);
    const body = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "payload_too_large");
    assert.doesNotMatch(body.error.message, /xxxx/);
  });

  test("invalid JSON and non-object bodies are 400", async () => {
    for (const text of ["{", "[1,2]", "42", "null", '"s"']) {
      const res = await post("/api/tools/rent_calculate", text);
      assert.equal(res.status, 400, text);
      const body = (await res.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, "bad_request");
    }
  });

  test("wrong method on API routes is 405; unknown API path is 404", async () => {
    assert.equal((await api("/api/tools", { method: "DELETE" })).status, 405);
    assert.equal((await api("/api/tools/rent_calculate")).status, 405);
    assert.equal((await api("/api/nope")).status, 404);
  });
});

describe("API", () => {
  test("GET /api/tools lists summaries without cli or handler", async () => {
    const res = await api("/api/tools");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
    const body = (await res.json()) as { ok: true; result: Record<string, unknown>[] };
    assert.equal(body.ok, true);
    const rent = body.result.find((t) => t["name"] === "rent_calculate");
    assert.ok(rent);
    assert.deepEqual(Object.keys(rent).sort(), ["description", "inputSchema", "name", "title"]);
  });

  test("POST /api/tools/rent_calculate returns the estimate", async () => {
    const res = await post("/api/tools/rent_calculate", JSON.stringify({ bytes: 165, source: "estimate" }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: true; result: { isError?: boolean; structuredContent: { lamports: number } } };
    assert.equal(body.ok, true);
    assert.equal(body.result.isError, undefined);
    assert.equal(body.result.structuredContent.lamports, 2039280);
  });

  test("unknown tool is 404", async () => {
    const res = await post("/api/tools/does_not_exist", "{}");
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
  });

  test("rpcUrl in the input is 400", async () => {
    const res = await post("/api/tools/rent_calculate", JSON.stringify({ bytes: 165, rpcUrl: "http://127.0.0.1:8899" }));
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /rpcUrl/);
  });

  test("schema errors are 422 invalid_input", async () => {
    const res = await post("/api/tools/rent_calculate", JSON.stringify({ bytes: "many" }));
    assert.equal(res.status, 422);
    const body = (await res.json()) as { ok: false; error: { code: string; message: string } };
    assert.equal(body.error.code, "invalid_input");
    assert.match(body.error.message, /bytes: must be an integer/);
  });

  test("ToolInputError becomes ok:true with an isError result", async () => {
    const res = await post("/api/tools/bad_input", "{}");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: true; result: { isError: boolean; content: { text: string }[] } };
    assert.equal(body.ok, true);
    assert.equal(body.result.isError, true);
    assert.equal(body.result.content[0]?.text, 'Program "x" not found.');
  });

  test("other throws are 500 internal with a generic message", async () => {
    const write = process.stderr.write;
    const logged: string[] = [];
    process.stderr.write = ((chunk: string) => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let res: Response;
    try {
      res = await post("/api/tools/crash", "{}");
      assert.equal(res.status, 500);
      const text = await res.text();
      assert.doesNotMatch(text, /secret internal detail/);
      assert.equal((JSON.parse(text) as { error: { code: string } }).error.code, "internal");
    } finally {
      process.stderr.write = write;
    }
    assert.match(logged.join(""), /secret internal detail/);
  });

  test("the server workspace is injected when the tool accepts one", async () => {
    const injected = await post("/api/tools/echo_ws", JSON.stringify({ n: 1 }));
    const a = (await injected.json()) as { result: { structuredContent: { input: Record<string, unknown> } } };
    assert.deepEqual(a.result.structuredContent.input, { n: 1, workspace: FAKE_WS });
    const explicit = await post("/api/tools/echo_ws", JSON.stringify({ workspace: "other" }));
    const b = (await explicit.json()) as { result: { structuredContent: { input: Record<string, unknown> } } };
    assert.deepEqual(b.result.structuredContent.input, { workspace: "other" });
    const plain = await post("/api/tools/echo_plain", JSON.stringify({ n: 2 }));
    const c = (await plain.json()) as { result: { structuredContent: { input: Record<string, unknown> } } };
    assert.deepEqual(c.result.structuredContent.input, { n: 2 });
  });

  test("GET /api/status without a validator reports unhealthy quickly", async () => {
    const started = Date.now();
    const res = await api("/api/status");
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: true; result: { version: string; workspace: unknown; rpc: { url: string; healthy: boolean; solanaCore?: string } } };
    assert.equal(body.ok, true);
    assert.match(body.result.version, /^\d+\.\d+\.\d+/);
    assert.equal(body.result.workspace, null);
    assert.equal(body.result.rpc.healthy, false);
    assert.equal(body.result.rpc.solanaCore, undefined);
    assert.match(body.result.rpc.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(elapsed < 3000, `status took ${elapsed} ms`);
  });

  test("responses never echo the token", async () => {
    const res = await api("/api/status");
    assert.doesNotMatch(await res.text(), new RegExp(TOKEN));
  });
});

describe("runUi", () => {
  const quietCtx = (): ToolContext => ctx;

  test("parses flags", () => {
    assert.deepEqual(parseUiArgs([]), { port: 4848, open: true });
    assert.deepEqual(parseUiArgs(["--port", "0", "--no-open", "--workspace", "ws"]), { port: 0, open: false, workspace: "ws" });
    assert.deepEqual(parseUiArgs(["--port=5000"]), { port: 5000, open: true });
    for (const bad of [["--port", "abc"], ["--port", "70000"], ["--port", "-1"], ["--port"], ["--nope"], ["extra"], ["--no-open=1"]]) {
      assert.throws(() => parseUiArgs(bad), ToolInputError, bad.join(" "));
    }
  });

  test("--help prints usage", async () => {
    const out: string[] = [];
    const code = await runUi(["--help"], quietCtx(), { stdout: (t) => out.push(t), stderr: () => {} });
    assert.equal(code, 0);
    assert.equal(out.join(""), UI_USAGE);
  });

  test("bad port exits 2", async () => {
    const err: string[] = [];
    const code = await runUi(["--port", "abc"], quietCtx(), { stdout: () => {}, stderr: (t) => err.push(t) });
    assert.equal(code, 2);
    assert.match(err.join(""), /Invalid --port/);
  });

  async function runUntilStarted(argv: string[], opener: (url: string) => Promise<void>): Promise<{ code: number; out: string; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const run = runUi(argv, quietCtx(), {
      stdout: (t) => {
        out.push(t);
        if (t.includes("running at")) started();
      },
      stderr: (t) => err.push(t),
    }, opener);
    await startedPromise;
    await new Promise((resolve) => setImmediate(resolve));
    process.emit("SIGINT", "SIGINT");
    const code = await run;
    return { code, out: out.join(""), err: err.join("") };
  }

  test("opens the URL with the opener and stops on SIGINT", async () => {
    const opened: string[] = [];
    const result = await runUntilStarted(["--port", "0"], async (url) => {
      opened.push(url);
    });
    assert.equal(result.code, 0);
    assert.equal(opened.length, 1);
    assert.match(opened[0] ?? "", /^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{32}$/);
    assert.ok(result.out.includes(opened[0] ?? "-"));
    assert.match(result.out, /UI server stopped/);
  });

  test("--no-open does not call the opener; opener failure only prints a hint", async () => {
    let calls = 0;
    const noOpen = await runUntilStarted(["--port", "0", "--no-open"], async () => {
      calls++;
    });
    assert.equal(noOpen.code, 0);
    assert.equal(calls, 0);
    const failing = await runUntilStarted(["--port", "0"], async () => {
      throw new Error("no browser");
    });
    assert.equal(failing.code, 0);
    assert.match(failing.err, /Could not open the browser/);
  });

  test("a busy port exits 1", async () => {
    const err: string[] = [];
    const listeners = process.listenerCount("SIGINT");
    const code = await runUi(["--port", String(server.port), "--no-open"], quietCtx(), { stdout: () => {}, stderr: (t) => err.push(t) });
    assert.equal(code, 1);
    assert.match(err.join(""), /already in use/);
    assert.equal(process.listenerCount("SIGINT"), listeners);
  });
});
