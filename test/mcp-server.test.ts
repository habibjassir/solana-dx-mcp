import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, SUPPORTED_PROTOCOL_VERSIONS } from "../src/mcp/server.ts";
import { ToolInputError, ok } from "../src/mcp/types.ts";
import type { AnyToolDefinition, ToolContext } from "../src/mcp/types.ts";

const ctx: ToolContext = { cwd: ".", env: {} };

const echo: AnyToolDefinition = {
  name: "echo",
  title: "Echo",
  description: "Echoes a message.",
  inputSchema: {
    type: "object",
    properties: { message: { type: "string", minLength: 1 }, times: { type: "integer", minimum: 1 } },
    required: ["message"],
    additionalProperties: false,
  },
  cli: { command: "echo" },
  async handler(input: { message: string }) {
    return ok(input.message, { message: input.message });
  },
};

const picky: AnyToolDefinition = {
  name: "picky",
  title: "Picky",
  description: "Always rejects.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "picky" },
  async handler() {
    throw new ToolInputError("not a valid program");
  },
};

const broken: AnyToolDefinition = {
  name: "broken",
  title: "Broken",
  description: "Always crashes.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "broken" },
  async handler() {
    throw new Error("boom");
  },
};

function setup() {
  const logs: string[] = [];
  const server = createServer({ name: "test-server", version: "1.2.3" }, [echo, picky, broken], ctx, (m) =>
    logs.push(m),
  );
  async function send(msg: unknown): Promise<any> {
    const out = await server.handle(typeof msg === "string" ? msg : JSON.stringify(msg));
    return out === null ? null : JSON.parse(out);
  }
  return { server, send, logs };
}

test("supported versions are latest first", () => {
  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, ["2025-06-18", "2025-03-26", "2024-11-05"]);
});

test("initialize with a realistic Claude Code request", async () => {
  const { server } = setup();
  const line =
    '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{"roots":{}},"clientInfo":{"name":"claude-code","version":"2.0.0"}}}';
  const raw = await server.handle(line);
  assert.ok(raw !== null && !raw.endsWith("\n"));
  const res = JSON.parse(raw);
  assert.equal(res.jsonrpc, "2.0");
  assert.equal(res.id, 0);
  assert.equal(res.result.protocolVersion, "2025-06-18");
  assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(res.result.serverInfo, { name: "test-server", version: "1.2.3" });
  assert.equal(typeof res.result.instructions, "string");
});

test("initialize negotiates older supported and unsupported versions", async () => {
  const { send } = setup();
  const older = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  assert.equal(older.result.protocolVersion, "2024-11-05");
  const unknown = await send({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(unknown.result.protocolVersion, "2025-06-18");
  const missing = await send({ jsonrpc: "2.0", id: 3, method: "initialize" });
  assert.equal(missing.result.protocolVersion, "2025-06-18");
});

test("ping returns empty result and echoes string ids", async () => {
  const { send } = setup();
  assert.deepEqual(await send({ jsonrpc: "2.0", id: "abc-1", method: "ping" }), {
    jsonrpc: "2.0",
    id: "abc-1",
    result: {},
  });
});

test("tools/list exposes only public fields and ignores cursor", async () => {
  const { send } = setup();
  const res = await send({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { cursor: "x" } });
  assert.equal(res.result.tools.length, 3);
  const [first] = res.result.tools;
  assert.deepEqual(Object.keys(first).sort(), ["description", "inputSchema", "name", "title"]);
  assert.equal(first.name, "echo");
  assert.deepEqual(first.inputSchema, echo.inputSchema);
});

test("tools/call success returns the ToolResult with structuredContent", async () => {
  const { send } = setup();
  const res = await send({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "echo", arguments: { message: "hi" } },
  });
  assert.deepEqual(res.result, { content: [{ type: "text", text: "hi" }], structuredContent: { message: "hi" } });
});

test("tools/call invalid input lists every error", async () => {
  const { send } = setup();
  const res = await send({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "echo", arguments: { times: 0, extra: true } },
  });
  assert.equal(res.result.isError, true);
  assert.equal(
    res.result.content[0].text,
    "Invalid input:\n- message: is required\n- times: must be >= 1\n- extra: is not allowed",
  );
  const noArgs = await send({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "echo" } });
  assert.equal(noArgs.result.content[0].text, "Invalid input:\n- message: is required");
  const badArgs = await send({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo", arguments: [] } });
  assert.equal(badArgs.result.content[0].text, "Invalid input:\n- input: must be an object");
});

test("tools/call ToolInputError becomes isError with the message", async () => {
  const { send, logs } = setup();
  const res = await send({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "picky" } });
  assert.deepEqual(res.result, { content: [{ type: "text", text: "not a valid program" }], isError: true });
  assert.equal(logs.length, 0);
});

test("tools/call unexpected throw becomes Internal error and logs the stack", async () => {
  const { send, logs } = setup();
  const res = await send({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "broken", arguments: {} } });
  assert.deepEqual(res.result, { content: [{ type: "text", text: "Internal error: boom" }], isError: true });
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? "", /Error: boom/);
});

test("tools/call unknown tool, missing name or bad params -> -32602", async () => {
  const { send } = setup();
  for (const params of [{ name: "nope" }, {}, undefined, [1]]) {
    const res = await send({ jsonrpc: "2.0", id: 12, method: "tools/call", params });
    assert.equal(res.error.code, -32602);
    assert.equal(res.id, 12);
  }
});

test("notifications and incoming responses return null", async () => {
  const { send } = setup();
  assert.equal(await send({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }), null);
  assert.equal(await send({ jsonrpc: "2.0", method: "something/else" }), null);
  assert.equal(await send({ jsonrpc: "2.0", method: "tools/call", params: { name: "broken" } }), null);
  assert.equal(await send({ jsonrpc: "2.0", id: 1, result: {} }), null);
  assert.equal(await send({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "x" } }), null);
});

test("unknown method -> -32601", async () => {
  const { send } = setup();
  const res = await send({ jsonrpc: "2.0", id: 13, method: "resources/list" });
  assert.equal(res.error.code, -32601);
  assert.equal(res.id, 13);
});

test("invalid JSON -> -32700 with id null", async () => {
  const { send } = setup();
  const res = await send("{not json");
  assert.deepEqual(res.id, null);
  assert.equal(res.error.code, -32700);
});

test("invalid requests -> -32600", async () => {
  const { send } = setup();
  const cases: [unknown, unknown][] = [
    [[{ jsonrpc: "2.0", id: 1, method: "ping" }], null],
    ["42", null],
    ["null", null],
    [{ id: 2, method: "ping" }, 2],
    [{ jsonrpc: "1.0", id: 3, method: "ping" }, 3],
    [{ jsonrpc: "2.0", id: 4 }, 4],
    [{ jsonrpc: "2.0", id: 5, method: 7 }, 5],
    [{ jsonrpc: "2.0", id: null, method: "ping" }, null],
    [{ jsonrpc: "2.0", id: { a: 1 }, method: "ping" }, null],
    [{ jsonrpc: "2.0", id: 6, method: "ping", params: "x" }, 6],
  ];
  for (const [msg, id] of cases) {
    const res = await send(typeof msg === "string" ? msg : JSON.stringify(msg));
    assert.equal(res.error.code, -32600, JSON.stringify(msg));
    assert.deepEqual(res.id, id);
  }
});

test("internal dispatch failures -> -32603", async () => {
  const logs: string[] = [];
  const evil = { ...echo, name: "evil" };
  Object.defineProperty(evil, "inputSchema", {
    get() {
      throw new Error("schema exploded");
    },
  });
  const server = createServer({ name: "s", version: "0" }, [evil as AnyToolDefinition], ctx, (m) => logs.push(m));
  const raw = await server.handle(JSON.stringify({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "evil" } }));
  const res = JSON.parse(raw ?? "null");
  assert.equal(res.error.code, -32603);
  assert.equal(res.id, 14);
  assert.equal(logs.length, 1);
});

test("requests before initialize are served", async () => {
  const { send } = setup();
  const res = await send({ jsonrpc: "2.0", id: 15, method: "tools/list" });
  assert.equal(res.result.tools.length, 3);
});
