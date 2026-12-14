import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadIdl, normalizeIdl } from "../src/anchor/idl.ts";
import { BUDGET_WARNING, decodeAccountData, MAX_SHOWN_ELEMENTS, TRUNCATED_WARNING } from "../src/anchor/borsh.ts";
import { decodeZeroCopy, SBF_ALIGN, zeroCopyLayout } from "../src/anchor/zero-copy.ts";
import { base58Encode } from "../src/solana/base58.ts";
import type { Idl } from "../src/anchor/idl-types.ts";

const idlDir = path.join(import.meta.dirname, "fixtures", "workspace-basic", "target", "idl");

const C = { serialization: "bytemuck", repr: { kind: "c" } };

const struct = (name: string, fields: unknown[], extra: Record<string, unknown> = C) => ({
  name,
  ...extra,
  type: { kind: "struct", fields },
});

function idlWith(types: unknown[], accounts: { name: string; discriminator: number[] }[] = []): Idl {
  return normalizeIdl({
    address: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
    metadata: { name: "t", version: "0.1.0", spec: "0.1.0" },
    instructions: [],
    accounts,
    types,
  });
}

const f = (name: string, type: unknown) => ({ name, type });

// The struct used to check the SBF layout against a real validator.
const SAMPLE_FIELDS = [
  f("kind", "u8"),
  f("big", "u128"),
  f("flags", "u16"),
  f("total", "u64"),
  f("owner", "pubkey"),
  f("samples", { array: ["u32", 5] }),
  f("last", "i64"),
];

const offsets = (idl: Idl, name: string) =>
  Object.fromEntries(zeroCopyLayout(idl, name).fields.map((x) => [x.path, x.offset]));

test("SBF_ALIGN: primitives align to their size, wide ints to 8, pubkey to 1", () => {
  assert.deepEqual(SBF_ALIGN, {
    bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4,
    u64: 8, i64: 8, f64: 8, u128: 8, i128: 8, pubkey: 1,
  });
  assert.ok(Object.isFrozen(SBF_ALIGN));
});

test("C layout: sample struct in declaration order gets padding", () => {
  const idl = idlWith([struct("Sample", SAMPLE_FIELDS)]);
  const layout = zeroCopyLayout(idl, "Sample");
  // kind 0, big 8, flags 24, total 32, owner 40, samples 72, last 96 -> 104 (with u128 aligned to 16 it would be 112)
  assert.deepEqual(layout.fields, [
    { path: "kind", offset: 0, size: 1, type: "u8" },
    { path: "big", offset: 8, size: 16, type: "u128" },
    { path: "flags", offset: 24, size: 2, type: "u16" },
    { path: "total", offset: 32, size: 8, type: "u64" },
    { path: "owner", offset: 40, size: 32, type: "Pubkey" },
    { path: "samples", offset: 72, size: 20, type: "[u32; 5]" },
    { path: "last", offset: 96, size: 8, type: "i64" },
  ]);
  assert.equal(layout.size, 104);
  assert.equal(layout.align, 8);
  assert.equal(layout.packed, false);
  assert.equal(layout.padding, 104 - 87);
  assert.deepEqual(layout.warnings, []);
});

test("C layout: the same fields sorted by alignment leave only tail padding", () => {
  const order = ["big", "total", "last", "owner", "samples", "flags", "kind"];
  const fields = order.map((n) => SAMPLE_FIELDS.find((x) => x.name === n));
  const idl = idlWith([struct("Sorted", fields)]);
  const layout = zeroCopyLayout(idl, "Sorted");
  assert.deepEqual(offsets(idl, "Sorted"), { big: 0, total: 16, last: 24, owner: 32, samples: 64, flags: 84, kind: 86 });
  assert.equal(layout.size, 88);
  assert.equal(layout.padding, 1);
});

test("packed layout: no padding, alignment 1", () => {
  const idl = idlWith([struct("Packed", SAMPLE_FIELDS, { serialization: "bytemuckunsafe", repr: { kind: "c", packed: true } })]);
  const layout = zeroCopyLayout(idl, "Packed");
  assert.deepEqual(offsets(idl, "Packed"), { kind: 0, big: 1, flags: 17, total: 19, owner: 27, samples: 59, last: 79 });
  assert.equal(layout.size, 87);
  assert.equal(layout.align, 1);
  assert.equal(layout.packed, true);
  assert.equal(layout.padding, 0);
});

test("nested structs are aligned as a unit and flattened in fields", () => {
  const idl = idlWith([
    struct("Inner", [f("a", "u8"), f("b", "u32")]),
    struct("Outer", [f("x", "u8"), f("inner", { defined: { name: "Inner" } }), f("y", "u16")]),
  ]);
  const layout = zeroCopyLayout(idl, "Outer");
  assert.deepEqual(layout.fields, [
    { path: "x", offset: 0, size: 1, type: "u8" },
    { path: "inner", offset: 4, size: 8, type: "Inner" },
    { path: "inner.a", offset: 4, size: 1, type: "u8" },
    { path: "inner.b", offset: 8, size: 4, type: "u32" },
    { path: "y", offset: 12, size: 2, type: "u16" },
  ]);
  assert.equal(layout.size, 16);
  assert.equal(layout.align, 4);
  // 3 after x, 3 inside Inner, 2 at the tail
  assert.equal(layout.padding, 8);
});

test("a packed struct nested in a C struct has alignment 1", () => {
  const idl = idlWith([
    struct("P", [f("a", "u8"), f("b", "u32")], { serialization: "bytemuck", repr: { kind: "c", packed: true } }),
    struct("Q", [f("x", "u8"), f("p", { defined: { name: "P" } }), f("y", "u32")]),
  ]);
  assert.deepEqual(offsets(idl, "Q"), { x: 0, p: 1, "p.a": 1, "p.b": 2, y: 8 });
  assert.equal(zeroCopyLayout(idl, "Q").size, 12);
});

test("arrays of structs use the element stride", () => {
  const idl = idlWith([
    struct("Inner", [f("a", "u8"), f("b", "u32")]),
    struct("List", [f("flag", "u8"), f("items", { array: [{ defined: { name: "Inner" } }, 3] })]),
  ]);
  const layout = zeroCopyLayout(idl, "List");
  assert.deepEqual(layout.fields, [
    { path: "flag", offset: 0, size: 1, type: "u8" },
    { path: "items", offset: 4, size: 24, type: "[Inner; 3]" },
  ]);
  assert.equal(layout.size, 28);
  assert.equal(layout.padding, 3 + 3 * 3);
});

test("repr align raises the struct alignment but never lowers it", () => {
  const idl = idlWith([
    struct("Wide", [f("a", "u8")], { serialization: "bytemuck", repr: { kind: "c", align: 16 } }),
    struct("Low", [f("b", "u64")], { serialization: "bytemuck", repr: { kind: "c", align: 4 } }),
    struct("Holder", [f("x", "u8"), f("w", { defined: { name: "Wide" } })]),
  ]);
  assert.deepEqual({ size: zeroCopyLayout(idl, "Wide").size, align: zeroCopyLayout(idl, "Wide").align }, { size: 16, align: 16 });
  assert.equal(zeroCopyLayout(idl, "Low").align, 8);
  assert.deepEqual(offsets(idl, "Holder"), { x: 0, w: 16, "w.a": 16 });
  assert.equal(zeroCopyLayout(idl, "Holder").size, 32);
});

test("type aliases and tuple structs are laid out", () => {
  const idl = idlWith([
    { name: "Amount", type: { kind: "type", alias: "u64" } },
    struct("Pair", ["u8", { defined: { name: "Amount" } }]),
  ]);
  const layout = zeroCopyLayout(idl, "Pair");
  assert.deepEqual(offsets(idl, "Pair"), { 0: 0, 1: 8 });
  assert.equal(layout.size, 16);
});

test("missing or Rust repr is assumed C with a warning", () => {
  const idl = idlWith([
    struct("NoRepr", [f("a", "u8")], { serialization: "bytemuck" }),
    struct("RustRepr", [f("a", "u8")], { serialization: "bytemuck", repr: { kind: "rust" } }),
  ]);
  assert.match(zeroCopyLayout(idl, "NoRepr").warnings[0] ?? "", /no repr in the IDL; assuming repr\(C\)/);
  assert.match(zeroCopyLayout(idl, "RustRepr").warnings[0] ?? "", /repr\(Rust\)/);
});

test("types that are not valid in zero-copy throw and name the field", () => {
  const idl = idlWith([
    { name: "Mode", type: { kind: "enum", variants: [{ name: "A" }, { name: "B" }] } },
    struct("V", [f("ok", "u8"), f("list", { vec: "u8" })]),
    struct("S", [f("name", "string")]),
    struct("B", [f("raw", "bytes")]),
    struct("O", [f("maybe", { option: "u64" })]),
    struct("E", [f("mode", { defined: { name: "Mode" } })]),
    struct("AE", [f("modes", { array: [{ defined: { name: "Mode" } }, 2] })]),
    struct("W", [f("huge", "u256")]),
    struct("U", [f("x", { defined: { name: "Nope" } })]),
  ]);
  assert.throws(() => zeroCopyLayout(idl, "V"), /Field list has type Vec<u8>, which is not valid in a zero-copy account/);
  assert.throws(() => zeroCopyLayout(idl, "S"), /Field name has type String.*variable length/);
  assert.throws(() => zeroCopyLayout(idl, "B"), /Field raw has type/);
  assert.throws(() => zeroCopyLayout(idl, "O"), /Field maybe has type Option<u64>/);
  assert.throws(() => zeroCopyLayout(idl, "E"), /Field mode has type Mode.*enums/);
  assert.throws(() => zeroCopyLayout(idl, "AE"), /Field modes\[\] has type Mode/);
  assert.throws(() => zeroCopyLayout(idl, "W"), /Field huge has type u256/);
  assert.throws(() => zeroCopyLayout(idl, "U"), /Unknown type "Nope" at x/);
  assert.throws(() => zeroCopyLayout(idl, "Mode"), /enums have no fixed C layout/);
});

test("recursive struct references are rejected", () => {
  const idl = idlWith([struct("R", [f("next", { array: [{ defined: { name: "R" } }, 1] })])]);
  assert.throws(() => zeroCopyLayout(idl, "R"), /Recursive type "R"/);
});

// --- decoding -----------------------------------------------------------------------------------

class Buf {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  constructor(size: number) {
    this.bytes = new Uint8Array(size).fill(0xee); // padding filler that must be ignored
    this.view = new DataView(this.bytes.buffer);
  }
  int(at: number, value: bigint | number, size: number): this {
    let v = BigInt(value);
    if (v < 0n) v += 1n << BigInt(size * 8);
    for (let i = 0; i < size; i++) {
      this.view.setUint8(at + i, Number(v & 0xffn));
      v >>= 8n;
    }
    return this;
  }
  raw(at: number, bytes: number[] | Uint8Array): this {
    this.bytes.set(bytes, at);
    return this;
  }
}

const key = (fill: number) => new Uint8Array(32).fill(fill);

test("decode: sample struct round-trip, padding ignored", () => {
  const idl = idlWith([struct("Sample", SAMPLE_FIELDS)]);
  const big = (1n << 127n) + 12345n;
  const b = new Buf(104)
    .int(0, 7, 1)
    .int(8, big, 16)
    .int(24, 0xbeef, 2)
    .int(32, 2n ** 64n - 1n, 8)
    .raw(40, key(9));
  [1, 2, 3, 4, 0xffffffff].forEach((v, i) => b.int(72 + i * 4, v, 4));
  b.int(96, -42, 8);
  assert.deepEqual(decodeZeroCopy(idl, "Sample", b.bytes), {
    value: {
      kind: 7,
      big: big.toString(),
      flags: 0xbeef,
      total: "18446744073709551615",
      owner: base58Encode(key(9)),
      samples: [1, 2, 3, 4, 4294967295],
      last: "-42",
    },
    warnings: [],
  });
});

test("decode: signed and float primitives, bool, tuple and nested arrays", () => {
  const idl = idlWith([
    struct("Inner", [f("on", "bool"), f("v", "i16")]),
    struct("Mix", [
      f("a", "i8"),
      f("b", "i32"),
      f("c", "f32"),
      f("d", "f64"),
      f("e", "i128"),
      f("tag", { array: ["u8", 3] }),
      f("pairs", { array: [{ defined: { name: "Inner" } }, 2] }),
      f("grid", { array: [{ array: ["u16", 2] }, 2] }),
    ]),
  ]);
  const layout = zeroCopyLayout(idl, "Mix");
  // a 0, b 4, c 8, d 16, e 24, tag 40, pairs 44 (stride 4), grid 52, size 64
  assert.deepEqual(offsets(idl, "Mix"), { a: 0, b: 4, c: 8, d: 16, e: 24, tag: 40, pairs: 44, grid: 52 });
  assert.equal(layout.size, 64);
  const b = new Buf(64)
    .int(0, -1, 1)
    .int(4, -100000, 4)
    .raw(40, [0xab, 0xcd, 0x01])
    .int(44, 1, 1)
    .int(46, -3, 2)
    .int(48, 0, 1)
    .int(50, 300, 2)
    .int(52, 1, 2)
    .int(54, 2, 2)
    .int(56, 3, 2)
    .int(58, 4, 2)
    .int(24, -(2n ** 100n), 16);
  new DataView(b.bytes.buffer).setFloat32(8, 1.5, true);
  new DataView(b.bytes.buffer).setFloat64(16, -0.25, true);
  assert.deepEqual(decodeZeroCopy(idl, "Mix", b.bytes).value, {
    a: -1,
    b: -100000,
    c: 1.5,
    d: -0.25,
    e: (-(2n ** 100n)).toString(),
    tag: "abcd01",
    pairs: [{ on: true, v: -3 }, { on: false, v: 300 }],
    grid: [[1, 2], [3, 4]],
  });
});

test("decode: invalid bool bytes become null with a warning", () => {
  const idl = idlWith([struct("F", [f("on", "bool")])]);
  const out = decodeZeroCopy(idl, "F", new Uint8Array([2]));
  assert.deepEqual(out.value, { on: null });
  assert.match(out.warnings[0] ?? "", /invalid bool value\(s\) shown as null: on \(byte 2\)/);
});

test("decode: short data leaves unread fields null and warns", () => {
  const idl = idlWith([struct("Sample", SAMPLE_FIELDS)]);
  const b = new Buf(76).int(0, 1, 1).int(8, 5, 16).int(24, 2, 2).int(32, 3, 8).raw(40, key(1)).int(72, 11, 4);
  const out = decodeZeroCopy(idl, "Sample", b.bytes);
  assert.deepEqual(out.value, {
    kind: 1,
    big: "5",
    flags: 2,
    total: "3",
    owner: base58Encode(key(1)),
    samples: [11, null, null, null, null],
    last: null,
  });
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0] ?? "", /data is 76 byte\(s\) but Sample needs 104; 5 value\(s\) not read \(null\): samples\[1\], samples\[2\]/);
  assert.deepEqual(decodeZeroCopy(idl, "Sample", new Uint8Array(0)).value, {
    kind: null, big: null, flags: null, total: null, owner: null, samples: [null, null, null, null, null], last: null,
  });
});

test("decode: large arrays are cut to the shown-element limit", () => {
  const n = MAX_SHOWN_ELEMENTS + 5;
  const idl = idlWith([struct("Big", [f("xs", { array: ["u16", n] })])]);
  const out = decodeZeroCopy(idl, "Big", new Uint8Array(n * 2));
  const xs = (out.value as { xs: unknown[] }).xs;
  assert.equal(xs.length, MAX_SHOWN_ELEMENTS + 1);
  assert.equal(xs.at(-1), "… 5 more element(s)");
  assert.deepEqual(out.warnings, [TRUNCATED_WARNING]);
});

test("decodeAccountData: zero-copy account with padding and extra bytes", () => {
  const disc = [1, 2, 3, 4, 5, 6, 7, 8];
  const idl = idlWith([struct("Sample", SAMPLE_FIELDS)], [{ name: "Sample", discriminator: disc }]);
  const body = new Buf(104 + 6).int(0, 3, 1).int(8, 0, 16).int(24, 0, 2).int(32, 0, 8).raw(40, key(0));
  for (let i = 0; i < 5; i++) body.int(72 + i * 4, 0, 4);
  body.int(96, 0, 8);
  const data = new Uint8Array([...disc, ...body.bytes]);
  const out = decodeAccountData(idl, data);
  assert.equal(out?.account, "Sample");
  assert.equal(out?.extraBytes, 6);
  assert.equal((out?.value as { kind: number }).kind, 3);
  assert.deepEqual(out?.warnings, []);
});

test("Oracle fixture: layout and decode", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const layout = zeroCopyLayout(idl, "Oracle");
  assert.deepEqual(layout, {
    size: 16,
    align: 8,
    packed: false,
    fields: [
      { path: "price", offset: 0, size: 8, type: "u64" },
      { path: "expo", offset: 8, size: 4, type: "i32" },
      { path: "padding", offset: 12, size: 4, type: "[u8; 4]" },
    ],
    padding: 0,
    warnings: [],
  });
  const b = new Buf(16).int(0, 123456789012n, 8).int(8, -8, 4).raw(12, [0, 0, 0, 0]);
  assert.deepEqual(decodeZeroCopy(idl, "Oracle", b.bytes), {
    value: { price: "123456789012", expo: -8, padding: "00000000" },
    warnings: [],
  });
});

test("hostile array lengths return quickly or are rejected", () => {
  const huge = idlWith([struct("H", [f("a", { array: ["u64", 1e15] })])]);
  const t0 = Date.now();
  assert.throws(() => zeroCopyLayout(huge, "H"), /H|a|limit/);
  assert.throws(() => decodeZeroCopy(huge, "H", new Uint8Array(16)), /account data limit/);
  const nested = idlWith([struct("N", [f("a", { array: [{ array: ["u64", 1e9] }, 1e9] })])]);
  assert.throws(() => decodeZeroCopy(nested, "N", new Uint8Array(16)), /account data limit/);
  assert.ok(Date.now() - t0 < 200);
});

test("size overflow names the field", () => {
  const idl = idlWith([struct("S", [f("big", { array: ["u8", 11 * 1024 * 1024] })])]);
  assert.throws(() => zeroCopyLayout(idl, "S"), /Field big .*account data limit/);
  const inf = idlWith([struct("S", [f("big", { array: [{ array: ["u64", 1e300] }, 1e300] })])]);
  assert.throws(() => zeroCopyLayout(inf, "S"), /Field big/);
});

test("large valid array with short data stops reading and warns", () => {
  const idl = idlWith([struct("A", [f("xs", { array: ["u64", 1000000] })])]);
  const r = decodeZeroCopy(idl, "A", new Uint8Array(16));
  const xs = (r.value as { xs: unknown[] }).xs;
  assert.equal(xs[0], "0");
  assert.equal(xs[2], null);
  assert.ok(r.warnings.some((w) => w.includes("not read")));
  assert.ok(r.warnings.includes(TRUNCATED_WARNING));
});

test("alias cycles are reported as recursive types", () => {
  const a = { name: "A", type: { kind: "type", alias: { defined: { name: "A" } } } };
  const wrap = struct("R", [f("x", { defined: { name: "A" } })]);
  assert.throws(() => zeroCopyLayout(idlWith([a, wrap]), "R"), /Recursive type "A"/);
  const arr = { name: "A", type: { kind: "type", alias: { array: [{ defined: { name: "A" } }, 2] } } };
  assert.throws(() => zeroCopyLayout(idlWith([arr, wrap]), "R"), /Recursive type "A"/);
  assert.throws(() => decodeZeroCopy(idlWith([arr, wrap]), "R", new Uint8Array(64)), /Recursive type "A"/);
});

test("budget: a large zero-copy account stays under ~600 KB of JSON and decodes quickly", () => {
  const idl = idlWith(
    [
      struct("Big", [f("keys", { array: [{ array: ["pubkey", 1000] }, 15] }), f("blob", { array: ["u8", 5_000_000] })]),
    ],
    [{ name: "Big", discriminator: [1, 2, 3, 4, 5, 6, 7, 8] }],
  );
  const data = new Uint8Array(8 + 15 * 1000 * 32 + 5_000_000);
  data.set([1, 2, 3, 4, 5, 6, 7, 8]);
  data.fill(7, 8);
  const t0 = Date.now();
  const result = decodeAccountData(idl, data);
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(result);
  const json = JSON.stringify(result.value);
  assert.ok(json.length <= 600_000, `${json.length}`);
  assert.ok(json.includes("output truncated (budget of 524288 characters reached)"));
  assert.deepEqual(result.warnings, [BUDGET_WARNING]);
});

test("budget: a big [u8; N] alone only shows the capped hex and the plain truncation warning", () => {
  const idl = idlWith([struct("Blob", [f("blob", { array: ["u8", 5_000_000] })])], [{ name: "Blob", discriminator: [1, 2, 3, 4, 5, 6, 7, 8] }]);
  const data = new Uint8Array(8 + 5_000_000);
  data.set([1, 2, 3, 4, 5, 6, 7, 8]);
  const result = decodeAccountData(idl, data);
  assert.ok(result);
  assert.deepEqual(result.warnings, [TRUNCATED_WARNING]);
});
