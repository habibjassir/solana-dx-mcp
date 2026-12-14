import { test } from "node:test";
import assert from "node:assert/strict";
import { runGuided } from "../src/cli/guided.ts";
import { defaultShell, equivalentCommand, shellQuote } from "../src/cli/format.ts";
import type { ShellKind } from "../src/cli/format.ts";
import { spawnSync } from "node:child_process";
import type { CliIO } from "../src/cli/run.ts";
import { ToolInputError, fail, ok } from "../src/mcp/types.ts";
import type { AnyToolDefinition, ToolContext } from "../src/mcp/types.ts";

const ctx: ToolContext = { cwd: ".", env: {} };
const info = { name: "solana-dx", version: "1.2.3" };

let lastInput: Record<string, unknown> | undefined;

const derive: AnyToolDefinition = {
  name: "derive_pda",
  title: "Derive a PDA",
  description: "Derives a program derived address.",
  inputSchema: {
    type: "object",
    properties: {
      bump: { type: "integer", minimum: 0, maximum: 255, description: "Bump seed." },
      programId: { type: "string", description: "Program address." },
      encoding: { type: "string", enum: ["base58", "hex"], description: "Output encoding." },
      verbose: { type: "boolean", description: "Show details." },
      seeds: {
        type: "array",
        description: "Seeds as kind:value, e.g. string:abc.",
        items: { type: "object", properties: {} },
      },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["programId"],
    additionalProperties: false,
  },
  cli: {
    command: "pda derive",
    positional: ["programId"],
    coerce: {
      seeds: (raw) =>
        raw.map((r) => {
          const i = r.indexOf(":");
          if (i === -1) throw new Error(`expected kind:value, got "${r}"`);
          return { kind: r.slice(0, i), value: r.slice(i + 1) };
        }),
    },
    suggest: { programId: async () => ["Prog111", "Prog222"] },
  },
  async handler(input: Record<string, unknown>) {
    lastInput = input;
    return ok(`derived ${String(input["programId"])}`);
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
  cli: { command: "broken", suggest: {} },
  async handler() {
    return fail("it failed");
  },
};

const tools = [derive, picky, broken];

function scripted(answers: (string | null)[]) {
  const questions: string[] = [];
  let out = "";
  let err = "";
  const io: CliIO & { prompt: (q: string) => Promise<string | null> } = {
    isTTY: true,
    stdout(text) {
      out += text;
    },
    stderr(text) {
      err += text;
    },
    async prompt(q) {
      questions.push(q);
      out += q;
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected prompt: ${q}`);
      if (next !== null) out += `${next}\n`;
      return next;
    },
  };
  return {
    io,
    questions,
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    remaining: answers,
  };
}

test("guided flow end-to-end prints result and equivalent command", async () => {
  lastInput = undefined;
  const s = scripted([
    "1", // tool
    "", // programId required: re-asked
    "2", // suggestion 2 -> Prog222
    "abc", // bump: invalid integer -> re-asked
    "300", // bump: out of range -> re-asked
    "", // bump skipped
    "2", // encoding -> hex
    "maybe", // verbose: invalid
    "y",
    "string:hello world", // seeds item 1
    "u8:1", // seeds item 2
    "", // end seeds
    "a b", // tags item 1
    "", // end tags
  ]);
  const code = await runGuided(tools, ctx, s.io, info);
  assert.equal(code, 0);
  assert.equal(s.remaining.length, 0);
  assert.deepEqual(lastInput, {
    programId: "Prog222",
    encoding: "hex",
    verbose: true,
    seeds: [
      { kind: "string", value: "hello world" },
      { kind: "u8", value: "1" },
    ],
    tags: ["a b"],
  });
  const out = s.out;
  assert.match(out, /^solana-dx 1\.2\.3 - guided mode/);
  assert.match(out, / {2}1\. Derive a PDA \(pda derive\)\n {2}2\. Picky \(picky\)/);
  assert.match(out, /1\. Prog111\n {4}2\. Prog222/);
  assert.match(out, /1\. base58\n {4}2\. hex/);
  assert.match(out, /A value is required/);
  assert.match(out, /"abc" is not a valid integer/);
  assert.match(out, /bump: must be <= 255/);
  assert.match(out, /Answer y or n/);
  assert.match(out, /Seeds as kind:value, e\.g\. string:abc\./);
  assert.match(out, /derived Prog222\n/);
  assert.match(
    out,
    /Equivalent command:\n {2}solana-dx pda derive Prog222 --encoding hex --verbose --seeds 'string:hello world' --seeds u8:1 --tags 'a b'\n$/,
  );
  // required props are asked first
  assert.equal(s.questions[1], "programId: ");
  assert.equal(s.questions[3], "bump: ");
});

test("pick a tool by command; coerce errors re-ask the list", async () => {
  const s = scripted(["pda derive", "Free1", "", "", "", "oops", "", "string:x", "", ""]);
  const code = await runGuided(tools, ctx, s.io, info);
  assert.equal(code, 0);
  assert.match(s.out, /seeds: expected kind:value, got "oops"/);
  assert.match(s.out, /solana-dx pda derive Free1 --seeds string:x\n$/);
});

test("invalid tool choice is re-asked", async () => {
  const s = scripted(["9", "nope", "2"]);
  const code = await runGuided(tools, ctx, s.io, info);
  assert.equal(code, 1);
  assert.match(s.out, /Unknown choice: 9/);
  assert.match(s.out, /Unknown choice: nope/);
  assert.equal(s.err, "not like that\n");
  assert.match(s.out, /Equivalent command:\n {2}solana-dx picky\n$/);
});

test("isError result exits 1", async () => {
  const s = scripted(["broken"]);
  assert.equal(await runGuided(tools, ctx, s.io, info), 1);
  assert.equal(s.err, "it failed\n");
});

test("Ctrl+D exits 0 at any prompt", async () => {
  for (const answers of [[null], ["1", null], ["1", "P", "", "", null], ["1", "P", "", "", "", "string:a", null]]) {
    const s = scripted([...answers]);
    assert.equal(await runGuided(tools, ctx, s.io, info), 0);
    assert.doesNotMatch(s.out, /Equivalent command/);
  }
});

test("failing suggestions are ignored", async () => {
  const tool: AnyToolDefinition = {
    ...derive,
    cli: {
      ...derive.cli,
      suggest: {
        programId: async () => {
          throw new Error("no workspace");
        },
      },
    },
  };
  const s = scripted(["1", "P", "", "", "", "", ""]);
  assert.equal(await runGuided([tool], ctx, s.io, info), 0);
  assert.doesNotMatch(s.out, /Suggestions/);
});

// ---------------------------------------------------------------------------
// Shell quoting (RF-021)

const quoteCases: ReadonlyArray<[string, string, string]> = [
  // value, posix, powershell
  ["abc-1.2", "abc-1.2", "abc-1.2"],
  ["", "''", "''"],
  ["a b", "'a b'", "'a b'"],
  ["it's", `'it'\\''s'`, "'it''s'"],
  ["$var", "'$var'", "'$var'"],
  ["a`b", "'a`b'", "'a`b'"],
  ["--x=1 2", "'--x=1 2'", "'--x=1 2'"],
  ["--x=1", "--x=1", "--x=1"],
  ["@splat", "@splat", "'@splat'"],
  ["a,b", "a,b", "'a,b'"],
  ["--%", "--%", `'-"-%"'`],
  ["--x=%", "--x=%", "'--x=%'"],
  ["50%", "50%", "'50%'"],
  ['{"a":1}', `'{"a":1}'`, `'{\\"a\\":1}'`],
  ['{"a": 1}', `'{"a": 1}'`, `'{""a"": 1}'`],
  ["a;b", "'a;b'", "'a;b'"],
  ["#c", "'#c'", "'#c'"],
  ["caf\u00e9", "'caf\u00e9'", "'caf\u00e9'"],
  ["\u2018x\u2019", "'\u2018x\u2019'", "'\u2018\u2018x\u2019\u2019'"],
];

test("shellQuote table for both shells", () => {
  for (const [value, posix, powershell] of quoteCases) {
    assert.equal(shellQuote(value, "posix"), posix, `posix ${JSON.stringify(value)}`);
    assert.equal(shellQuote(value, "powershell"), powershell, `powershell ${JSON.stringify(value)}`);
  }
});

test("defaultShell follows the platform", () => {
  assert.equal(defaultShell("win32"), "powershell");
  assert.equal(defaultShell("linux"), "posix");
  assert.equal(defaultShell("darwin"), "posix");
});

test("equivalentCommand quotes for the requested shell", () => {
  const tool: AnyToolDefinition = {
    ...derive,
    cli: { command: "pda derive", positional: ["programId"] },
  } as AnyToolDefinition;
  const input = { programId: "it's" };
  assert.equal(equivalentCommand(tool, input, info, new Map(), "posix"), `solana-dx pda derive 'it'\\''s'`);
  assert.equal(equivalentCommand(tool, input, info, new Map(), "powershell"), "solana-dx pda derive 'it''s'");
});

const execValues = ["plain", "a b", "it's", "$HOME x", "a`b", "--x=1 2", "caf\u00e9 \u00fc", "a;b|c&d", "@x", "(p)", "--%", "--%x", '{"a":1}', `{"k":"it's x"}`, '"q"', "50%"];

function execTest(shell: ShellKind, available: boolean, why: string, runIt: (quoted: string) => string): void {
  test(`executing quoted values in ${shell}`, { skip: available ? false : why }, () => {
    for (const value of execValues) {
      assert.equal(runIt(shellQuote(value, shell)), value, `${shell} ${JSON.stringify(value)}`);
    }
  });
}

const onWindows = process.platform === "win32";

/** Runs `node -e` through a PowerShell host and returns the argument node received. */
function viaPowerShell(exe: string, q: string): string {
  const r = spawnSync(
    exe,
    ["-NoProfile", "-OutputFormat", "Text", "-Command", `node -e "process.stdout.write(process.argv[1])" -- ${q}`],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

execTest("powershell", onWindows, "skipped: powershell.exe only available on Windows", (q) => viaPowerShell("powershell.exe", q));
const hasPwsh = onWindows && spawnSync("pwsh", ["-NoProfile", "-Command", "1"]).status === 0;
if (!hasPwsh) console.log("note: pwsh (PowerShell 7) not found; skipping the PowerShell 7 quoting test");
execTest("pwsh", hasPwsh, "skipped: pwsh (PowerShell 7) not installed", (q) => viaPowerShell("pwsh", q));

test("pwsh quoting: plain single quotes, no 5.1 workarounds", () => {
  assert.equal(shellQuote("--%", "pwsh"), "'--%'");
  assert.equal(shellQuote('{"a":1}', "pwsh"), `'{"a":1}'`);
  assert.equal(shellQuote("it's", "pwsh"), "'it''s'");
  assert.equal(shellQuote("plain", "pwsh"), "plain");
});
execTest("posix", !onWindows, "skipped: POSIX sh not assumed on Windows", (q) => {
  const r = spawnSync("sh", ["-c", `printf %s ${q}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
});
