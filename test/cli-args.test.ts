import { test } from "node:test";
import assert from "node:assert/strict";
import { UsageError, booleanFlagsOf, buildInput, matchCommand, parseArgv, toKebab } from "../src/cli/args.ts";
import { closestCommand, editDistance, equivalentCommand, shellQuote } from "../src/cli/format.ts";
import { ok } from "../src/mcp/types.ts";
import type { AnyToolDefinition } from "../src/mcp/types.ts";

const derive: AnyToolDefinition = {
  name: "derive",
  title: "Derive",
  description: "Derives things.",
  inputSchema: {
    type: "object",
    properties: {
      programId: { type: "string", description: "Program id." },
      bump: { type: "integer", minimum: 0, maximum: 255 },
      ratio: { type: "number" },
      encoding: { type: "string", enum: ["base58", "hex"] },
      verbose: { type: "boolean" },
      tags: { type: "array", items: { type: "string" } },
      sizes: { type: "array", items: { type: "integer" } },
      seeds: { type: "array", items: { type: "object", properties: {} } },
      options: { type: "object", properties: {} },
    },
    required: ["programId"],
    additionalProperties: false,
  },
  cli: {
    command: "pda derive",
    positional: ["programId", "bump"],
    coerce: { seeds: (raw) => raw.map((r) => ({ raw: r })) },
  },
  async handler() {
    return ok("x");
  },
};

const pda: AnyToolDefinition = { ...derive, name: "pda", cli: { command: "pda" } };
const programs: AnyToolDefinition = { ...derive, name: "programs", cli: { command: "programs" } };

const bools = booleanFlagsOf(derive);

function build(argv: string[]): Record<string, unknown> {
  const p = parseArgv(argv, bools);
  return buildInput(derive, p.positionals, p.flags, p.booleans, p.input);
}

test("toKebab converts camelCase, acronyms and snake_case", () => {
  assert.equal(toKebab("programId"), "program-id");
  assert.equal(toKebab("IDLPath"), "idl-path");
  assert.equal(toKebab("max_len"), "max-len");
  assert.equal(toKebab("plain"), "plain");
});

test("matchCommand picks the longest command and skips leading globals", () => {
  const tools = [pda, derive, programs];
  const m = matchCommand(["--json", "pda", "derive", "X", "--bump", "1"], tools);
  assert.equal(m.tool, derive);
  assert.deepEqual(m.rest, ["--json", "X", "--bump", "1"]);
  assert.equal(matchCommand(["pda", "other"], tools).tool, pda);
  assert.equal(matchCommand(["nope"], tools).tool, undefined);
  assert.deepEqual(matchCommand(["nope", "x", "--a"], tools).words, ["nope", "x"]);
});

test("parseArgv handles value flags, = form, repeats, booleans, -- and globals", () => {
  const p = parseArgv(
    ["A", "--tags", "a", "--tags=b", "--verbose", "--json", "-h", "-V", "--", "--literal", "-x"],
    bools,
  );
  assert.deepEqual(p.positionals, ["A", "--literal", "-x"]);
  assert.deepEqual(p.flags.get("tags"), ["a", "b"]);
  assert.equal(p.booleans.get("verbose"), true);
  assert.equal(p.json && p.help && p.version, true);
  assert.equal(parseArgv(["--no-verbose"], bools).booleans.get("verbose"), false);
  assert.equal(parseArgv(["--verbose=false"], bools).booleans.get("verbose"), false);
  assert.deepEqual(parseArgv(["--ratio", "-1.5", "-3"], bools).flags.get("ratio"), ["-1.5"]);
  assert.deepEqual(parseArgv(["-3"], bools).positionals, ["-3"]);
  assert.equal(parseArgv(["--input", "{}"], bools).input, "{}");
});

test("parseArgv rejects malformed options", () => {
  assert.throws(() => parseArgv(["--tags"], bools), /--tags requires a value/);
  assert.throws(() => parseArgv(["--tags", "--verbose"], bools), /requires a value/);
  assert.throws(() => parseArgv(["-x"], bools), /Unknown option: -x/);
  assert.throws(() => parseArgv(["--verbose=maybe"], bools), /true or false/);
  assert.throws(() => parseArgv(["--no-verbose=1"], bools), /takes no value/);
  assert.throws(() => parseArgv(["--input", "{}", "--input", "{}"], bools), /once/);
  assert.throws(() => parseArgv(["--="], bools), UsageError);
});

test("buildInput maps positionals and converts by schema", () => {
  assert.deepEqual(build(["P", "7", "--ratio", "0.5", "--encoding", "hex", "--verbose"]), {
    programId: "P",
    bump: 7,
    ratio: 0.5,
    encoding: "hex",
    verbose: true,
  });
  assert.deepEqual(build(["--program-id", "P", "--sizes", "1", "--sizes", "2", "--tags", "a,b"]), {
    programId: "P",
    sizes: [1, 2],
    tags: ["a,b"],
  });
});

test("buildInput rejects bad numbers, extra arguments and unknown flags", () => {
  assert.throws(() => build(["P", "abc"]), /<bump>: "abc" is not a valid integer/);
  assert.throws(() => build(["P", "1.5"]), /not a valid integer/);
  assert.throws(() => build(["P", "9007199254740993"]), /not a valid integer/);
  assert.throws(() => build(["P", "0x10"]), /not a valid integer/);
  assert.throws(() => build(["P", "--ratio", "NaN"]), /not a valid number/);
  assert.throws(() => build(["P", "--ratio", ""]), /not a valid number/);
  assert.throws(() => build(["P", "1", "extra"]), /Unexpected argument: extra/);
  assert.throws(() => build(["P", "--nope", "1"]), /Unknown option: --nope/);
  assert.throws(() => build(["P", "--program-id", "Q"]), /already given/);
  assert.throws(() => build(["P", "--encoding", "hex", "--encoding", "base58"]), /only be given once/);
});

test("buildInput uses coerce, refuses complex props without one, and merges --input", () => {
  assert.deepEqual(build(["P", "--seeds", "a", "--seeds", "b"]).seeds, [{ raw: "a" }, { raw: "b" }]);
  assert.throws(() => build(["P", "--options", "x"]), /can only be set via JSON input/);
  assert.deepEqual(build(["--input", '{"programId":"J","options":{"a":1},"bump":3}', "--bump", "4"]), {
    programId: "J",
    options: { a: 1 },
    bump: 4,
  });
  assert.throws(() => build(["--input", "[1]"]), /must be a JSON object/);
  assert.throws(() => build(["--input", "{"]), /invalid JSON/);
});

test("buildInput turns coerce failures into usage errors", () => {
  const tool: AnyToolDefinition = {
    ...derive,
    cli: {
      command: "x",
      coerce: {
        seeds: () => {
          throw new Error("bad seed");
        },
      },
    },
  };
  assert.throws(() => buildInput(tool, [], new Map([["seeds", ["q"]]]), new Map()), (err: unknown) => {
    return err instanceof UsageError && err.message === "--seeds: bad seed";
  });
});

test("editDistance and closestCommand", () => {
  assert.equal(editDistance("kitten", "sitting"), 3);
  assert.equal(editDistance("", "abc"), 3);
  const cmds = ["pda derive", "programs", "rent"];
  assert.equal(closestCommand(["progams"], cmds), "programs");
  assert.equal(closestCommand(["pda"], cmds), "pda derive");
  assert.equal(closestCommand(["rnet"], cmds), "rent");
  assert.equal(closestCommand(["zzzzzzzzzz"], cmds), undefined);
});

test("shellQuote and equivalentCommand", () => {
  assert.equal(shellQuote("abc-1.2"), "abc-1.2");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(shellQuote(""), "''");
  const info = { name: "solana-dx", version: "0" };
  const line = equivalentCommand(
    derive,
    { programId: "P", bump: 3, verbose: false, tags: ["a b", "c"], seeds: [{}], options: { k: 1 } },
    info,
    new Map([["seeds", ["string:x y"]]]),
    "posix",
  );
  assert.equal(
    line,
    `solana-dx pda derive P 3 --no-verbose --tags 'a b' --tags c --seeds 'string:x y' --input '{"options":{"k":1}}'`,
  );
  assert.equal(equivalentCommand(derive, { programId: "-weird" }, info), "solana-dx pda derive --program-id=-weird");
  assert.equal(equivalentCommand(derive, { programId: "P", bump: undefined, ratio: 1 }, info), "solana-dx pda derive P --ratio 1");
});
