import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseToml, TomlError } from "../src/anchor/toml.ts";

const fixture = path.join(import.meta.dirname, "fixtures", "workspace-basic", "Anchor.toml");

function assertTomlError(text: string, line: number, pattern: RegExp): void {
  assert.throws(
    () => parseToml(text),
    (err: unknown) => {
      assert.ok(err instanceof TomlError, "expected TomlError");
      assert.equal(err.line, line);
      assert.match(err.message, new RegExp(`line ${line}`));
      assert.match(err.message, pattern);
      return true;
    },
  );
}

test("parses the Anchor 0.30 fixture", async () => {
  const doc = parseToml(await readFile(fixture, "utf8"));
  assert.deepEqual(doc, {
    toolchain: { anchor_version: "0.30.1" },
    features: { resolution: true, "skip-lint": false },
    programs: {
      localnet: {
        counter: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
        legacy_vault: "BPFLoaderUpgradeab1e11111111111111111111111",
      },
      devnet: { counter: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS" },
    },
    registry: { url: "https://api.apr.dev" },
    provider: { cluster: "Localnet", wallet: "~/.config/solana/id.json" },
    scripts: { test: "yarn run ts-mocha -p ./tsconfig.json -t 1000000 tests/**/*.ts" },
  });
});

test("parses an Anchor 0.29 style file with [test] and [test.validator]", () => {
  const text = [
    "[features]",
    "seeds = false",
    "skip-lint = false",
    "[programs.localnet]",
    'my_program = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS"',
    "",
    "[test]",
    "startup_wait = 5000",
    "shutdown_wait = 2000",
    "upgradeable = false",
    "",
    "[test.validator]",
    'bind_address = "0.0.0.0"',
    'url = "https://api.mainnet-beta.solana.com"',
    'ledger = ".anchor/test-ledger"',
    "rpc_port = 8899",
    "",
  ].join("\n");
  const doc = parseToml(text);
  assert.deepEqual(doc["test"], {
    startup_wait: 5000,
    shutdown_wait: 2000,
    upgradeable: false,
    validator: { bind_address: "0.0.0.0", url: "https://api.mainnet-beta.solana.com", ledger: ".anchor/test-ledger", rpc_port: 8899 },
  });
});

test("parses CRLF input", () => {
  const text = '[provider]\r\ncluster = "Devnet" # comment\r\nwallet = \'C:\\keys\\id.json\'\r\n\r\n[programs.devnet]\r\ncounter = "abc"\r\n';
  assert.deepEqual(parseToml(text), {
    provider: { cluster: "Devnet", wallet: "C:\\keys\\id.json" },
    programs: { devnet: { counter: "abc" } },
  });
});

test("CRLF errors still report the right line", () => {
  assertTomlError('a = 1\r\nb = 2\r\na = 3\r\n', 3, /duplicate key "a"/);
});

test("comments, blank lines, BOM and whitespace", () => {
  const text = "\uFEFF# top comment\n\n  key = 1   # trailing\n\t[ t ]  # header comment\n  x = true\n";
  assert.deepEqual(parseToml(text), { key: 1, t: { x: true } });
});

test("quoted and dotted keys and headers", () => {
  const text = [
    '"quoted key" = 1',
    "'literal key' = 2",
    "a.b.c = 3",
    'site."google.com" = true',
    '[x."y.z"]',
    "w = 4",
    "[x . other]",
    "v = 5",
    "",
  ].join("\n");
  assert.deepEqual(parseToml(text), {
    "quoted key": 1,
    "literal key": 2,
    a: { b: { c: 3 } },
    site: { "google.com": true },
    x: { "y.z": { w: 4 }, other: { v: 5 } },
  });
});

test("implicit parent tables can be defined later", () => {
  assert.deepEqual(parseToml("[a.b]\nx = 1\n[a]\ny = 2\n"), { a: { b: { x: 1 }, y: 2 } });
});

test("basic string escapes and literal strings", () => {
  const doc = parseToml(String.raw`s = "a\nb\tc\"d\\e\u00e9\U0001F600"` + "\n" + String.raw`l = 'no \n escapes "here"'`);
  assert.equal(doc["s"], 'a\nb\tc"d\\e\u00e9\u{1F600}');
  assert.equal(doc["l"], 'no \\n escapes "here"');
});

test("numbers: integers with underscores, signs, hex/octal/binary, floats", () => {
  const doc = parseToml(
    "a = 1_000_000\nb = -42\nc = +7\nd = 0\ne = 0xff\nf = 0o17\ng = 0b101\nh = 3.14\ni = -1e3\nj = 6.02E+2_3\nk = inf\nl = -inf\nm = nan\n",
  );
  assert.equal(doc["a"], 1000000);
  assert.equal(doc["b"], -42);
  assert.equal(doc["c"], 7);
  assert.equal(doc["d"], 0);
  assert.equal(doc["e"], 255);
  assert.equal(doc["f"], 15);
  assert.equal(doc["g"], 5);
  assert.equal(doc["h"], 3.14);
  assert.equal(doc["i"], -1000);
  assert.equal(doc["j"], 6.02e23);
  assert.equal(doc["k"], Infinity);
  assert.equal(doc["l"], -Infinity);
  assert.ok(Number.isNaN(doc["m"]));
});

test("booleans", () => {
  assert.deepEqual(parseToml("t = true\nf = false\n"), { t: true, f: false });
});

test("arrays: multi-line, nested, trailing comma, comments", () => {
  const text = 'a = [1, 2, 3]\nb = [\n  "x", # first\n  "y",\n]\nc = [[1, 2], ["s"]]\nd = []\n';
  assert.deepEqual(parseToml(text), { a: [1, 2, 3], b: ["x", "y"], c: [[1, 2], ["s"]], d: [] });
});

test("inline tables", () => {
  const text = 'counter = { address = "abc", idl = "target/idl/counter.json" }\nempty = {}\nnested = { a.b = 1, c = { d = 2 } }\n';
  assert.deepEqual(parseToml(text), {
    counter: { address: "abc", idl: "target/idl/counter.json" },
    empty: {},
    nested: { a: { b: 1 }, c: { d: 2 } },
  });
});

test("results are plain objects and __proto__ is a normal key", () => {
  const doc = parseToml('__proto__ = "x"\n');
  assert.equal(Object.getPrototypeOf(doc), Object.prototype);
  assert.ok(Object.hasOwn(doc, "__proto__"));
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

test("duplicate keys and tables are errors", () => {
  assertTomlError("a = 1\na = 2\n", 2, /duplicate key "a"/);
  assertTomlError("[t]\nx = 1\n[t]\n", 3, /duplicate table \[t\]/);
  assertTomlError("a.b = 1\na.b = 2\n", 2, /duplicate key "a.b"/);
  assertTomlError("a = 1\n[a]\n", 2, /not a table/);
  assertTomlError("x = { y = 1 }\n[x.z]\n", 2, /not a table/);
  assertTomlError("[a]\nb.c = 1\n[a.b]\n", 3, /duplicate table/);
  assertTomlError("x = { a = 1, a = 2 }\n", 1, /duplicate key "a"/);
});

test("unsupported features are errors naming the line", () => {
  assertTomlError('ok = 1\ns = """\nmulti\n"""\n', 2, /multi-line strings/);
  assertTomlError("ok = 1\ns = '''x'''\n", 2, /multi-line strings/);
  assertTomlError("ok = 1\n\nd = 1979-05-27\n", 3, /dates and times/);
  assertTomlError("t = 07:32:00\n", 1, /dates and times/);
});

test("syntax errors", () => {
  assertTomlError("key\n", 1, /expected "="/);
  assertTomlError("key =\n", 1, /expected a value/);
  assertTomlError('s = "abc\n', 1, /unterminated string/);
  assertTomlError("s = 'abc\n", 1, /unterminated literal string/);
  assertTomlError('s = "\\q"\n', 1, /invalid escape/);
  assertTomlError('s = "\\u12"\n', 1, /invalid \\u escape/);
  assertTomlError("a = [1, 2\n", 1, /unterminated array/);
  assertTomlError("a = [1 2]\n", 1, /expected "," or "\]"/);
  assertTomlError("a = { b = 1\n", 1, /unterminated inline table|expected "," or "}"/);
  assertTomlError("a = 1 b = 2\n", 1, /unexpected character/);
  assertTomlError("a = yes\n", 1, /invalid value "yes"/);
  assertTomlError("a = 01\n", 1, /invalid value/);
  assertTomlError("a = 1__0\n", 1, /invalid value/);
  assertTomlError("a = 99999999999999999999\n", 1, /out of the supported range/);
  assertTomlError("[t\n", 1, /expected "\]"/);
  assertTomlError("a b = 1\n", 1, /expected "="/);
  assertTomlError("a = 1\rb = 2\n", 1, /carriage return|unexpected character/);
});

test("array of tables: each header appends a new table", () => {
  const text = '[[fruit]]\nname = "apple"\n\n[[fruit]]\n\n[[fruit]]\nname = "plum"\ncolor = "red"\n';
  assert.deepEqual(parseToml(text), { fruit: [{ name: "apple" }, {}, { name: "plum", color: "red" }] });
});

test("array of tables: sub-tables and nested arrays refer to the last element", () => {
  const text = [
    "[[fruit]]",
    'name = "apple"',
    "[fruit.physical]",
    'color = "red"',
    "[[fruit.variety]]",
    'name = "red delicious"',
    "[[fruit.variety]]",
    'name = "granny smith"',
    "[[fruit]]",
    'name = "banana"',
    "[fruit.physical]",
    'color = "yellow"',
    "[[fruit.variety]]",
    'name = "plantain"',
    "",
  ].join("\n");
  assert.deepEqual(parseToml(text), {
    fruit: [
      { name: "apple", physical: { color: "red" }, variety: [{ name: "red delicious" }, { name: "granny smith" }] },
      { name: "banana", physical: { color: "yellow" }, variety: [{ name: "plantain" }] },
    ],
  });
});

test("array of tables: dotted and quoted paths, implicit parents, spacing", () => {
  const text = '[a]\nx = 1\n[[a.b.c]]\ny = 2\n[[ a . b . c ]] # comment\ny = 3\n[["q.k"]]\nz = true\n';
  assert.deepEqual(parseToml(text), { a: { x: 1, b: { c: [{ y: 2 }, { y: 3 }] } }, "q.k": [{ z: true }] });
  assert.deepEqual(parseToml("[[a.b]]\nv = 1\n[a]\nw = 2\n"), { a: { b: [{ v: 1 }], w: 2 } });
});

test("array of tables errors", () => {
  assertTomlError("x = 1\n[[x]]\n", 2, /already defined as a value/);
  assertTomlError("x = [1, 2]\n[[x]]\n", 2, /already defined as a value/);
  assertTomlError("[x]\na = 1\n[[x]]\n", 3, /already defined as a table/);
  assertTomlError("[x.y]\n[[x]]\n", 2, /already defined as a table/);
  assertTomlError("x = { a = 1 }\n[[x]]\n", 2, /already defined as a table/);
  assertTomlError("[[x]]\na = 1\n[x]\n", 3, /already an array of tables/);
  assertTomlError("[[x]]\na = 1\na = 2\n", 3, /duplicate key "a"/);
  assertTomlError("[[x]]\n[x.y]\n[x.y]\n", 3, /duplicate table \[x\.y\]/);
  assertTomlError("x = [{ a = 1 }]\n[x.y]\n", 2, /not a table/);
  assertTomlError("[[x]\n", 1, /expected "\]\]"/);
  assertTomlError("[[x] ]\n", 1, /expected "\]\]"/);
  assertTomlError("[[]]\n", 1, /invalid character|expected a key/);
  assertTomlError("[[x]]]\n", 1, /unexpected character/);
});

test("parses a realistic Anchor.toml with [[test.validator.clone]] and [[test.genesis]]", () => {
  const text = [
    "[programs.localnet]",
    'my_program = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS"',
    "",
    "[test]",
    "startup_wait = 10000",
    "",
    "[test.validator]",
    'url = "https://api.mainnet-beta.solana.com"',
    "",
    "[[test.validator.clone]]",
    'address = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"',
    "",
    "[[test.validator.clone]]",
    'address = "PwDiXFxQsGra4sFFTT8r1QWRMd4vfumiWC1jfWNfdYT"',
    "",
    "[[test.genesis]]",
    'address = "srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX"',
    'program = "dex.so"',
    "",
  ].join("\r\n");
  const doc = parseToml(text);
  assert.deepEqual(doc["programs"], { localnet: { my_program: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS" } });
  assert.deepEqual(doc["test"], {
    startup_wait: 10000,
    validator: {
      url: "https://api.mainnet-beta.solana.com",
      clone: [
        { address: "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s" },
        { address: "PwDiXFxQsGra4sFFTT8r1QWRMd4vfumiWC1jfWNfdYT" },
      ],
    },
    genesis: [{ address: "srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX", program: "dex.so" }],
  });
});
