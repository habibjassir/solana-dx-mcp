import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadIdl, normalizeIdl } from "../src/anchor/idl.ts";
import { accountSpace } from "../src/anchor/idl-size.ts";
import type { Idl } from "../src/anchor/idl-types.ts";

const idlDir = path.join(import.meta.dirname, "fixtures", "workspace-basic", "target", "idl");

function idlWith(types: unknown[], accounts: string[]): Idl {
  return normalizeIdl({
    address: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
    metadata: { name: "t", version: "0.1.0", spec: "0.1.0" },
    instructions: [],
    accounts: accounts.map((name) => ({ name })),
    types,
  });
}

const struct = (name: string, fields: unknown[], extra: Record<string, unknown> = {}) => ({
  name,
  ...extra,
  type: { kind: "struct", fields },
});

test("Counter: fixed part plus a dynamic String", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  // 8 disc + 32 pubkey + 8 u64 + 1 bump + 4 String prefix + 9 Option<i64> + 4 [u8; 4]
  assert.deepEqual(accountSpace(idl, "Counter"), {
    account: "Counter",
    discriminator: 8,
    fixed: 66,
    total: null,
    dynamicFields: [{ path: "name", type: "String" }],
    warnings: [],
  });
});

test("Config: enum, generic type and const generic are fully fixed", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  // 8 + 32 admin + 2 fee_bps + 1 paused + 17 Mode (1 + 16) + 9 Wrapper<u64> + 13 Ring<u32, 3> (12 + 1)
  const report = accountSpace(idl, "Config");
  assert.equal(report.fixed, 82);
  assert.equal(report.total, 82);
  assert.deepEqual(report.dynamicFields, []);
  assert.deepEqual(report.warnings, []);
});

test("Registry: Vec of a defined type is dynamic", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const report = accountSpace(idl, "Registry");
  assert.equal(report.fixed, 8 + 32 + 4);
  assert.equal(report.total, null);
  assert.deepEqual(report.dynamicFields, [{ path: "items", type: "Vec<Item>" }]);
});

test("Oracle: zero-copy account is sized with its C layout", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  // 8 disc + u64 at 0 + i32 at 8 + [u8; 4] at 12 = 16 (align 8, no padding)
  assert.deepEqual(accountSpace(idl, "Oracle"), {
    account: "Oracle",
    discriminator: 8,
    fixed: 24,
    total: 24,
    dynamicFields: [],
    warnings: [],
  });
});

test("zero-copy account: alignment padding counts toward space", () => {
  const idl = idlWith(
    [struct("Pad", [{ name: "a", type: "u8" }, { name: "b", type: "u64" }, { name: "c", type: "u16" }], { serialization: "bytemuck", repr: { kind: "c" } })],
    ["Pad"],
  );
  // a at 0, b at 8, c at 16, size rounded up to 24
  const report = accountSpace(idl, "Pad");
  assert.equal(report.fixed, 8 + 24);
  assert.equal(report.total, 8 + 24);
  assert.deepEqual(report.warnings, []);
});

test("zero-copy account: layout warnings are passed through and invalid fields throw", () => {
  const noRepr = idlWith([struct("A", [{ name: "x", type: "u32" }], { serialization: "bytemuck" })], ["A"]);
  const report = accountSpace(noRepr, "A");
  assert.equal(report.total, 12);
  assert.match(report.warnings[0] ?? "", /no repr/);
  const bad = idlWith([struct("B", [{ name: "s", type: "string" }], { serialization: "bytemuckunsafe", repr: { kind: "c" } })], ["B"]);
  assert.throws(() => accountSpace(bad, "B"), /Field s has type String, which is not valid in a zero-copy account/);
});

test("legacy Vault: enum with tuple/struct variants and Vec<Pubkey>", async () => {
  const idl = await loadIdl(path.join(idlDir, "legacy_vault.json"));
  // 8 + 32 + 8 + 8 + 1 + VaultState (1 + max(0, 8, 32)) + 4
  const report = accountSpace(idl, "Vault");
  assert.equal(report.fixed, 94);
  assert.equal(report.total, null);
  assert.deepEqual(report.dynamicFields, [{ path: "delegates", type: "Vec<Pubkey>" }]);
});

test("primitive sizes, option, coption and arrays", () => {
  const idl = idlWith(
    [
      struct("All", [
        { name: "a", type: "bool" },
        { name: "b", type: "i8" },
        { name: "c", type: "u16" },
        { name: "d", type: "i32" },
        { name: "e", type: "f32" },
        { name: "f", type: "f64" },
        { name: "g", type: "i128" },
        { name: "h", type: "u256" },
        { name: "i", type: "i256" },
        { name: "j", type: { coption: "pubkey" } },
        { name: "k", type: { option: { array: ["u16", 3] } } },
        { name: "l", type: { array: [{ array: ["u8", 2] }, 3] } },
      ]),
    ],
    ["All"],
  );
  const expected = 8 + 1 + 1 + 2 + 4 + 4 + 8 + 16 + 32 + 32 + 36 + 7 + 6;
  assert.deepEqual(accountSpace(idl, "All"), {
    account: "All",
    discriminator: 8,
    fixed: expected,
    total: expected,
    dynamicFields: [],
    warnings: [],
  });
});

test("dynamic fields inside options, arrays, enums, nested structs and generics are reported with paths", () => {
  const idl = idlWith(
    [
      struct("Inner", [{ name: "label", type: "string" }, { name: "raw", type: "bytes" }]),
      { name: "Choice", type: { kind: "enum", variants: [{ name: "None" }, { name: "Text", fields: ["string"] }, { name: "Num", fields: [{ name: "n", type: "u64" }] }] } },
      struct("Box", [{ name: "item", type: { generic: "T" } }], { generics: [{ kind: "type", name: "T" }] }),
      struct("Acc", [
        { name: "memo", type: { option: "string" } },
        { name: "inner", type: { defined: { name: "Inner" } } },
        { name: "names", type: { array: ["string", 2] } },
        { name: "choice", type: { defined: { name: "Choice" } } },
        { name: "boxed", type: { defined: { name: "Box", generics: [{ kind: "type", type: { vec: "u16" } }] } } },
      ]),
    ],
    ["Acc"],
  );
  const report = accountSpace(idl, "Acc");
  // memo 1+4, inner 4+4, names 2*4, choice 1+max(0,4,8), boxed 4
  assert.equal(report.fixed, 8 + 5 + 8 + 8 + 9 + 4);
  assert.equal(report.total, null);
  assert.deepEqual(report.dynamicFields, [
    { path: "memo", type: "String" },
    { path: "inner.label", type: "String" },
    { path: "inner.raw", type: "Vec<u8>" },
    { path: "names[]", type: "String" },
    { path: "choice.Text.0", type: "String" },
    { path: "boxed.item", type: "Vec<u16>" },
  ]);
});

test("nested generics, aliases and tuple structs", () => {
  const idl = idlWith(
    [
      struct("Wrapper", [{ name: "value", type: { generic: "T" } }, { name: "flag", type: "bool" }], {
        generics: [{ kind: "type", name: "T" }],
      }),
      struct("Buf", [{ name: "data", type: { array: ["u8", { generic: "N" }] } }], {
        generics: [{ kind: "const", name: "N", type: "usize" }],
      }),
      { name: "Id", type: { kind: "type", alias: "pubkey" } },
      { name: "Pair", type: { kind: "struct", fields: ["u32", { defined: { name: "Id" } }] } },
      struct("Acc", [
        { name: "w", type: { defined: { name: "Wrapper", generics: [{ kind: "type", type: { defined: { name: "Wrapper", generics: [{ kind: "type", type: "u16" }] } } }] } } },
        { name: "b", type: { defined: { name: "Buf", generics: [{ kind: "const", value: "10" }] } } },
        { name: "p", type: { defined: { name: "Pair" } } },
        { name: "unit", type: { defined: { name: "Empty" } } },
      ]),
      { name: "Empty", type: { kind: "struct" } },
    ],
    ["Acc"],
  );
  // w: (2 + 1) + 1 = 4, b: 10, p: 4 + 32, unit: 0
  assert.equal(accountSpace(idl, "Acc").total, 8 + 4 + 10 + 36);
});

test("custom discriminator length is honored", () => {
  const idl = normalizeIdl({
    address: "x",
    metadata: { name: "t", version: "1", spec: "0.1.0" },
    instructions: [],
    accounts: [{ name: "Small", discriminator: [1] }],
    types: [struct("Small", [{ name: "v", type: "u8" }])],
  });
  const report = accountSpace(idl, "Small");
  assert.equal(report.discriminator, 1);
  assert.equal(report.total, 2);
});

test("errors: unknown account, unknown type, recursion, bad generics", () => {
  const idl = idlWith(
    [
      struct("Node", [{ name: "next", type: { option: { defined: { name: "Node" } } } }]),
      struct("Broken", [{ name: "x", type: { defined: { name: "Missing" } } }]),
      struct("G", [{ name: "v", type: { generic: "T" } }], { generics: [{ kind: "type", name: "T" }] }),
      struct("BadGeneric", [{ name: "g", type: { defined: { name: "G" } } }]),
      struct("Loose", [{ name: "v", type: { generic: "U" } }]),
    ],
    ["Node", "Broken", "BadGeneric", "Loose", "NoType"],
  );
  assert.throws(() => accountSpace(idl, "Nope"), /Unknown account "Nope"\. Available accounts: Node, Broken, BadGeneric, Loose, NoType/);
  assert.throws(() => accountSpace(idl, "Broken"), /Unknown type "Missing" at x\. Available types: Node, Broken, G, BadGeneric, Loose/);
  assert.throws(() => accountSpace(idl, "NoType"), /Unknown type "NoType"\. Available types:/);
  assert.throws(() => accountSpace(idl, "Node"), /Recursive type "Node" at next: Node -> Node/);
  assert.throws(() => accountSpace(idl, "BadGeneric"), /Type "G" expects 1 generic argument\(s\) but got 0 at g/);
  assert.throws(() => accountSpace(idl, "Loose"), /Unresolved generic type "U" at v/);
  const empty = normalizeIdl({ address: "x", metadata: { name: "t", version: "1", spec: "0.1.0" }, instructions: [] });
  assert.throws(() => accountSpace(empty, "A"), /Available accounts: \(none\)/);
});
