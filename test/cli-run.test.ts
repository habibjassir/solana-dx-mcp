import { test } from "node:test";
import assert from "node:assert/strict";
import { runCli } from "../src/cli/run.ts";
import type { CliIO } from "../src/cli/run.ts";
import { ToolInputError, fail, ok } from "../src/mcp/types.ts";
import type { AnyToolDefinition, ToolContext } from "../src/mcp/types.ts";

const ctx: ToolContext = { cwd: ".", env: {} };
const info = { name: "solana-dx", version: "1.2.3" };

const derive: AnyToolDefinition = {
  name: "derive_pda",
  title: "Derive a PDA",
  description: "Derives a program derived address.",
  inputSchema: {
    type: "object",
    properties: {
      programId: { type: "string", description: "Program address." },
      bump: { type: "integer", minimum: 0, maximum: 255, description: "Bump seed." },
      encoding: { type: "string", enum: ["base58", "hex"], description: "Output encoding." },
      verbose: { type: "boolean", description: "Show details." },
    },
    required: ["programId"],
    additionalProperties: false,
  },
  cli: { command: "pda derive", positional: ["programId"] },
  async handler(input: Record<string, unknown>) {
    return ok(`derived ${String(input["programId"])}`, { input });
  },
};

const seeds: AnyToolDefinition = {
  name: "seeds",
  title: "Encode seeds",
  description: "Encodes seeds.",
  inputSchema: {
    type: "object",
    properties: {
      seeds: {
        type: "array",
        description: "Seeds as kind:value, e.g. string:abc.",
        items: { type: "object", properties: { kind: { type: "string" }, value: { type: "string" } } },
      },
    },
    required: ["seeds"],
  },
  cli: {
    command: "seeds",
    coerce: {
      seeds: (raw) =>
        raw.map((r) => {
          const [kind, value] = r.split(":");
          if (value === undefined) throw new Error(`expected kind:value, got "${r}"`);
          return { kind, value };
        }),
    },
  },
  async handler(input: { seeds: unknown[] }) {
    return ok(`${input.seeds.length} seeds`);
  },
};

const picky: AnyToolDefinition = {
  name: "picky",
  title: "Picky",
  description: "Always rejects.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "picky" },
  async handler() {
    throw new ToolInputError("not like that");
  },
};

const broken: AnyToolDefinition = {
  name: "broken",
  title: "Broken",
  description: "Returns an error result.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "broken" },
  async handler() {
    return fail("it failed");
  },
};

const crash: AnyToolDefinition = {
  name: "crash",
  title: "Crash",
  description: "Throws.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "crash" },
  async handler() {
    throw new Error("boom");
  },
};

const plainText: AnyToolDefinition = {
  name: "plain",
  title: "Plain",
  description: "Text only.",
  inputSchema: { type: "object", properties: {} },
  cli: { command: "plain" },
  async handler() {
    return ok("just text");
  },
};

const tools = [derive, seeds, picky, broken, crash, plainText];

interface Captured extends CliIO {
  out: string;
  err: string;
}

function fakeIo(opts: Partial<CliIO> = {}): Captured {
  const io: Captured = {
    out: "",
    err: "",
    isTTY: false,
    stdout(text) {
      io.out += text;
    },
    stderr(text) {
      io.err += text;
    },
    ...opts,
  };
  return io;
}

async function run(argv: string[], opts: Partial<CliIO> = {}): Promise<{ code: number; out: string; err: string }> {
  const io = fakeIo(opts);
  const code = await runCli(argv, tools, ctx, io, info);
  return { code, out: io.out, err: io.err };
}

test("runs a tool with positional, integer, enum and boolean flags", async () => {
  const r = await run(["pda", "derive", "P1", "--bump=7", "--encoding", "hex", "--verbose"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "derived P1\n");
  assert.equal(r.err, "");
});

test("--json prints structuredContent, or {text} when absent", async () => {
  const r = await run(["pda", "derive", "P1", "--bump", "3", "--no-verbose", "--json"]);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), { input: { programId: "P1", bump: 3, verbose: false } });
  const p = await run(["--json", "plain"]);
  assert.deepEqual(JSON.parse(p.out), { text: "just text" });
});

test("coerce receives all raw strings", async () => {
  const r = await run(["seeds", "--seeds", "string:a", "--seeds", "u8:1"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "2 seeds\n");
  const bad = await run(["seeds", "--seeds", "oops"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--seeds: expected kind:value/);
});

test("schema validation errors exit 2 with a help hint", async () => {
  const r = await run(["pda", "derive", "P", "--bump", "300", "--encoding", "b64"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /^Invalid input:\n- bump: must be <= 255\n- encoding: must be one of base58, hex\n/);
  assert.match(r.err, /solana-dx pda derive --help/);
  assert.equal(r.out, "");
  const missing = await run(["pda", "derive"]);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /programId: is required/);
});

test("usage errors exit 2", async () => {
  assert.equal((await run(["pda", "derive", "P", "--bump", "x"])).code, 2);
  assert.equal((await run(["pda", "derive", "P", "Q"])).code, 2);
  const unknown = await run(["pda", "derive", "P", "--nope", "1"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /Unknown option: --nope/);
});

test("tool errors exit 1: ToolInputError, isError result and internal errors", async () => {
  const a = await run(["picky"]);
  assert.deepEqual([a.code, a.out, a.err], [1, "", "not like that\n"]);
  const b = await run(["broken"]);
  assert.deepEqual([b.code, b.out, b.err], [1, "", "it failed\n"]);
  const c = await run(["crash"]);
  assert.deepEqual([c.code, c.err], [1, "Internal error: boom\n"]);
});

test("errors with --json print {error} to stdout and keep the exit code", async () => {
  const a = await run(["picky", "--json"]);
  assert.equal(a.code, 1);
  assert.deepEqual(JSON.parse(a.out), { error: "not like that" });
  assert.equal(a.err, "");
  const v = await run(["pda", "derive", "--json"]);
  assert.equal(v.code, 2);
  assert.match((JSON.parse(v.out) as { error: string }).error, /programId: is required/);
  const u = await run(["nope", "--json"]);
  assert.equal(u.code, 2);
  assert.match((JSON.parse(u.out) as { error: string }).error, /Unknown command: nope/);
});

test("global help lists commands with titles", async () => {
  for (const argv of [["--help"], ["-h"], []]) {
    const r = await run(argv);
    assert.equal(r.code, 0);
    assert.match(r.out, /Usage:\n {2}solana-dx <command>/);
    assert.match(r.out, /pda derive {2}Derive a PDA/);
    assert.match(r.out, /seeds {7}Encode seeds/);
  }
});

test("command help shows usage, flags, enum values, required marker and example", async () => {
  const r = await run(["pda", "derive", "--help"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /Derives a program derived address\./);
  assert.match(r.out, /solana-dx pda derive <program-id> \[options\]/);
  assert.match(r.out, /<program-id> {2}Program address\. \(required\)/);
  assert.match(r.out, /--bump <integer>/);
  assert.match(r.out, /--encoding <base58\|hex>/);
  assert.match(r.out, /one of: base58, hex/);
  assert.match(r.out, /--\[no-\]verbose/);
  assert.match(r.out, /Example:\n {2}solana-dx pda derive <program-id>/);
  const s = await run(["seeds", "-h"]);
  assert.match(s.out, /--seeds <value>\.\.\. \(required, repeatable\)/);
  assert.match(s.out, /solana-dx seeds --seeds <value>\.\.\. \[options\]/);
  // --help wins even with otherwise invalid arguments
  assert.equal((await run(["pda", "derive", "--bump", "--help"])).code, 0);
});

test("unknown command suggests the closest one", async () => {
  const r = await run(["sedes", "x"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Unknown command: sedes x\nDid you mean "solana-dx seeds"\?/);
  const g = await run(["pda"]);
  assert.match(g.err, /Did you mean "solana-dx pda derive"\?/);
  const none = await run(["zzzzzzzzzzzz"]);
  assert.doesNotMatch(none.err, /Did you mean/);
  const opt = await run(["--bogus"]);
  assert.equal(opt.code, 2);
  assert.match(opt.err, /Unknown option: --bogus/);
});

test("--version prints name and version", async () => {
  for (const argv of [["--version"], ["-V"], ["plain", "-V"]]) {
    const r = await run(argv);
    assert.deepEqual([r.code, r.out], [0, "solana-dx 1.2.3\n"]);
  }
});

test("no args and a TTY with prompt starts guided mode", async () => {
  const r = await run([], { isTTY: true, prompt: async () => null });
  assert.equal(r.code, 0);
  assert.match(r.out, /solana-dx 1\.2\.3 - guided mode/);
  const noPrompt = await run([], { isTTY: true });
  assert.match(noPrompt.out, /Commands:/);
});

test("colors only when io.color, never in --json", async () => {
  const colored = await run(["picky"], { color: true });
  assert.equal(colored.err, "\u001b[31mnot like that\u001b[39m\n");
  const help = await run(["--help"], { color: true });
  assert.match(help.out, /\u001b\[1m/);
  const json = await run(["pda", "derive", "P", "--json"], { color: true });
  assert.doesNotMatch(json.out, /\u001b/);
  const plain = await run(["picky"]);
  assert.doesNotMatch(plain.err, /\u001b/);
});
