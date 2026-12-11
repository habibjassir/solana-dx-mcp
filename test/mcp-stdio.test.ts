import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { serveStdio } from "../src/mcp/stdio.ts";
import { createServer } from "../src/mcp/server.ts";
import type { McpServer } from "../src/mcp/server.ts";

function collect(stream: PassThrough): () => string {
  let out = "";
  stream.setEncoding("utf8");
  stream.on("data", (c: string) => (out += c));
  return () => out;
}

function makeServer(): McpServer {
  return createServer({ name: "s", version: "0" }, [], { cwd: ".", env: {} }, () => {});
}

test("serves newline-delimited messages, tolerating CRLF, blank lines and split chunks", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const read = collect(output);
  const done = serveStdio(makeServer(), input, output);

  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n');
  input.write("\n   \r\n");
  input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  input.write('{"jsonrpc":"2.0","id":"two",');
  input.write('"method":"ping"}\n');
  input.write("garbage\n");
  input.end('{"jsonrpc":"2.0","id":3,"method":"ping"}');
  await done;

  const text = read();
  assert.ok(text.endsWith("\n"));
  const lines = text.trimEnd().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  const byId = new Map(lines.map((l) => [JSON.stringify(l.id), l]));
  assert.deepEqual(byId.get("1")?.result, {});
  assert.deepEqual(byId.get('"two"')?.result, {});
  assert.deepEqual(byId.get("3")?.result, {});
  assert.equal(byId.get("null")?.error.code, -32700);
});

test("splits a multi-byte character across chunks", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const read = collect(output);
  const done = serveStdio(makeServer(), input, output);
  const bytes = Buffer.from('{"jsonrpc":"2.0","id":"ñ","method":"ping"}\n', "utf8");
  const cut = bytes.indexOf(0xc3) + 1;
  input.write(bytes.subarray(0, cut));
  input.end(bytes.subarray(cut));
  await done;
  assert.equal(JSON.parse(read()).id, "ñ");
});

test("waits for slow pending responses before resolving", async () => {
  const slow: McpServer = {
    async handle(line) {
      await new Promise((r) => setTimeout(r, 30));
      return `echo:${line}`;
    },
  };
  const input = new PassThrough();
  const output = new PassThrough();
  const read = collect(output);
  const done = serveStdio(slow, input, output);
  input.end("a\nb\n");
  await done;
  assert.deepEqual(read().split("\n").sort(), ["", "echo:a", "echo:b"]);
});

test("resolves on empty input without writing", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const read = collect(output);
  const done = serveStdio(makeServer(), input, output);
  input.end();
  await done;
  assert.equal(read(), "");
});
