import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadIdl, normalizeIdl } from "../src/anchor/idl.ts";
import {
  BorshDecodeError,
  BUDGET_MARKER,
  BUDGET_WARNING,
  CharBudget,
  MAX_DECODED_CHARS,
  decodeAccountData,
  decodeEventData,
  decodeInstructionData,
  decodeType,
} from "../src/anchor/borsh.ts";
import { base58Encode } from "../src/solana/base58.ts";
import type { Idl, IdlType } from "../src/anchor/idl-types.ts";

const idlDir = path.join(import.meta.dirname, "fixtures", "workspace-basic", "target", "idl");

// --- tiny Borsh encoder -------------------------------------------------------------------------

class Enc {
  private readonly parts: number[] = [];
  raw(bytes: Iterable<number>): this {
    for (const b of bytes) this.parts.push(b);
    return this;
  }
  u8(n: number): this {
    return this.raw([n & 0xff]);
  }
  uint(n: bigint | number, size: number): this {
    let v = BigInt(n);
    if (v < 0n) v += 1n << BigInt(size * 8);
    for (let i = 0; i < size; i++) {
      this.parts.push(Number(v & 0xffn));
      v >>= 8n;
    }
    return this;
  }
  u16(n: number): this {
    return this.uint(n, 2);
  }
  u32(n: number): this {
    return this.uint(n, 4);
  }
  u64(n: bigint | number): this {
    return this.uint(n, 8);
  }
  f32(n: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, n, true);
    return this.raw(b);
  }
  f64(n: number): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, n, true);
    return this.raw(b);
  }
  bool(b: boolean): this {
    return this.u8(b ? 1 : 0);
  }
  str(s: string): this {
    const b = new TextEncoder().encode(s);
    return this.u32(b.length).raw(b);
  }
  key(fill: number): this {
    return this.raw(new Uint8Array(32).fill(fill));
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

const enc = () => new Enc();
const keyOf = (fill: number) => base58Encode(new Uint8Array(32).fill(fill));

function idlWith(types: unknown[], extra: Record<string, unknown> = {}): Idl {
  return normalizeIdl({
    address: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
    metadata: { name: "t", version: "0.1.0", spec: "0.1.0" },
    instructions: [],
    types,
    ...extra,
  });
}

const EMPTY = idlWith([]);

function dec(type: IdlType, bytes: Uint8Array, idl: Idl = EMPTY) {
  return decodeType(idl, type, bytes);
}

function throwsDecode(fn: () => unknown, pattern: RegExp, pathValue?: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BorshDecodeError, `expected BorshDecodeError, got ${String(err)}`);
    assert.match(err.message, pattern);
    assert.match(err.message, /byte offset \d+/);
    if (pathValue !== undefined) assert.equal(err.path, pathValue);
    return true;
  });
}

function roundTrip(value: unknown): void {
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
}

// --- primitives ---------------------------------------------------------------------------------

test("bool, small integers and offsets", () => {
  assert.deepEqual(dec("bool", enc().u8(1).done()), { value: true, offset: 1 });
  assert.deepEqual(dec("bool", enc().u8(0).done()), { value: false, offset: 1 });
  assert.equal(dec("u8", enc().u8(255).done()).value, 255);
  assert.equal(dec("i8", enc().u8(0x80).done()).value, -128);
  assert.equal(dec("u16", enc().u16(0xbeef).done()).value, 0xbeef);
  assert.equal(dec("i16", enc().uint(-2, 2).done()).value, -2);
  assert.equal(dec("u32", enc().u32(0xffffffff).done()).value, 4294967295);
  assert.equal(dec("i32", enc().uint(-123456, 4).done()).value, -123456);
  assert.deepEqual(decodeType(EMPTY, "u16", enc().u8(9).u16(7).done(), 1), { value: 7, offset: 3 });
});

test("wide integers are decimal strings with two's complement for signed", () => {
  assert.equal(dec("u64", enc().u64(2n ** 64n - 1n).done()).value, "18446744073709551615");
  assert.equal(dec("i64", enc().uint(-1n, 8).done()).value, "-1");
  assert.equal(dec("i64", enc().uint(-(2n ** 63n), 8).done()).value, "-9223372036854775808");
  assert.equal(dec("u128", enc().uint(2n ** 100n + 5n, 16).done()).value, (2n ** 100n + 5n).toString());
  assert.equal(dec("i128", enc().uint(-42n, 16).done()).value, "-42");
  assert.equal(dec("u256", enc().uint(2n ** 255n, 32).done()).value, (2n ** 255n).toString());
  assert.equal(dec("i256", enc().uint(-(2n ** 255n), 32).done()).value, (-(2n ** 255n)).toString());
  assert.equal(dec("u64", enc().u64(1234).done()).value, "1234");
});

test("floats are numbers; non-finite values become strings", () => {
  assert.equal(dec("f32", enc().f32(1.5).done()).value, 1.5);
  assert.equal(dec("f64", enc().f64(-0.1).done()).value, -0.1);
  assert.equal(dec("f64", enc().f64(Number.NaN).done()).value, "NaN");
  assert.equal(dec("f32", enc().f32(Number.NEGATIVE_INFINITY).done()).value, "-Infinity");
});

test("string, bytes, pubkey", () => {
  assert.deepEqual(dec("string", enc().str("héllo").done()), { value: "héllo", offset: 4 + 6 });
  assert.equal(dec("string", enc().str("").done()).value, "");
  assert.equal(dec("bytes", enc().u32(3).raw([0, 0xab, 0xff]).done()).value, "00abff");
  assert.equal(dec("pubkey", enc().key(7).done()).value, keyOf(7));
  assert.equal(dec("pubkey", enc().key(0).done()).value, "11111111111111111111111111111111");
});

// --- containers ---------------------------------------------------------------------------------

test("Vec, arrays, Option and COption", () => {
  assert.deepEqual(dec({ vec: "u16" }, enc().u32(2).u16(1).u16(2).done()).value, [1, 2]);
  assert.deepEqual(dec({ vec: "string" }, enc().u32(0).done()), { value: [], offset: 4 });
  assert.equal(dec({ vec: "u8" }, enc().u32(2).raw([1, 2]).done()).value, "0102");
  assert.equal(dec({ array: ["u8", 3] }, enc().raw([0xde, 0xad, 0x01]).done()).value, "dead01");
  assert.deepEqual(dec({ array: ["u32", 2] }, enc().u32(5).u32(6).done()).value, [5, 6]);
  assert.deepEqual(dec({ array: [{ vec: "bool" }, 2] }, enc().u32(1).bool(true).u32(0).done()).value, [[true], []]);
  assert.deepEqual(dec({ option: "u64" }, enc().u8(0).done()), { value: null, offset: 1 });
  assert.deepEqual(dec({ option: "u64" }, enc().u8(1).u64(9).done()), { value: "9", offset: 9 });
  assert.deepEqual(dec({ coption: "pubkey" }, enc().u32(0).done()), { value: null, offset: 4 });
  assert.deepEqual(dec({ coption: "pubkey" }, enc().u32(1).key(3).done()), { value: keyOf(3), offset: 36 });
  assert.deepEqual(dec({ option: { option: "u8" } }, enc().u8(1).u8(0).done()).value, null);
});

test("invalid Option / COption tags fail", () => {
  throwsDecode(() => dec({ option: "u8" }, enc().u8(2).u8(0).done()), /Invalid Option tag 2/);
  throwsDecode(() => dec({ coption: "u8" }, enc().u32(7).u8(0).done()), /Invalid COption tag 7/);
});

// --- defined types ------------------------------------------------------------------------------

const DEFINED = idlWith([
  { name: "Point", type: { kind: "struct", fields: [{ name: "x", type: "i32" }, { name: "y", type: "i32" }] } },
  { name: "Pair", type: { kind: "struct", fields: ["u8", "string"] } },
  { name: "Unit", type: { kind: "struct" } },
  {
    name: "Shape",
    type: {
      kind: "enum",
      variants: [
        { name: "Empty" },
        { name: "Circle", fields: ["u32"] },
        { name: "Rect", fields: [{ name: "w", type: "u16" }, { name: "h", type: "u16" }] },
      ],
    },
  },
  { name: "Points", type: { kind: "type", alias: { vec: { defined: { name: "Point" } } } } },
  {
    name: "Boxed",
    generics: [{ kind: "type", name: "T" }, { kind: "const", name: "N", type: "usize" }],
    type: { kind: "struct", fields: [{ name: "items", type: { array: [{ generic: "T" }, { generic: "N" }] } }] },
  },
  {
    name: "Maybe",
    generics: [{ kind: "type", name: "T" }],
    type: { kind: "enum", variants: [{ name: "Nothing" }, { name: "Just", fields: [{ generic: "T" }] }] },
  },
]);

test("named structs, tuple structs, empty structs and aliases", () => {
  const p = enc().uint(-1, 4).u32(2).done();
  assert.deepEqual(dec({ defined: { name: "Point" } }, p, DEFINED).value, { x: -1, y: 2 });
  assert.deepEqual(dec({ defined: { name: "Pair" } }, enc().u8(4).str("ab").done(), DEFINED).value, [4, "ab"]);
  assert.deepEqual(dec({ defined: { name: "Unit" } }, new Uint8Array(0), DEFINED), { value: {}, offset: 0 });
  assert.deepEqual(
    dec({ defined: { name: "Points" } }, enc().u32(1).u32(3).u32(4).done(), DEFINED).value,
    [{ x: 3, y: 4 }],
  );
});

test("enums: unit, tuple and named variants", () => {
  const shape = { defined: { name: "Shape" } } as const;
  assert.equal(dec(shape, enc().u8(0).done(), DEFINED).value, "Empty");
  assert.deepEqual(dec(shape, enc().u8(1).u32(10).done(), DEFINED).value, { Circle: [10] });
  assert.deepEqual(dec(shape, enc().u8(2).u16(3).u16(4).done(), DEFINED).value, { Rect: { w: 3, h: 4 } });
  throwsDecode(() => dec(shape, enc().u8(3).done(), DEFINED), /Invalid variant index 3 for enum "Shape"/, "Shape");
});

test("nested type and const generics are substituted", () => {
  const t: IdlType = {
    defined: {
      name: "Boxed",
      generics: [
        { kind: "type", type: { defined: { name: "Maybe", generics: [{ kind: "type", type: "u64" }] } } },
        { kind: "const", value: "2" },
      ],
    },
  };
  const bytes = enc().u8(1).u64(77).u8(0).done();
  assert.deepEqual(dec(t, bytes, DEFINED), { value: { items: [{ Just: ["77"] }, "Nothing"] }, offset: 10 });
  const u8s: IdlType = { defined: { name: "Boxed", generics: [{ kind: "type", type: "u8" }, { kind: "const", value: "3" }] } };
  assert.deepEqual(dec(u8s, enc().raw([1, 2, 3]).done(), DEFINED).value, { items: "010203" });
});

// --- fixture IDLs ------------------------------------------------------------------------------

test("counter.json: Counter account with discriminator, option, [u8; 4] and extra bytes", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const data = enc()
    .raw([255, 176, 4, 245, 188, 253, 124, 25])
    .key(9)
    .u64(42)
    .u8(254)
    .str("main")
    .u8(1)
    .uint(-5, 8)
    .raw([1, 2, 3, 4])
    .raw([0, 0, 0])
    .done();
  const out = decodeAccountData(idl, data);
  assert.deepEqual(out, {
    account: "Counter",
    value: { authority: keyOf(9), count: "42", bump: 254, name: "main", last_reset: "-5", tag: "01020304" },
    extraBytes: 3,
    warnings: [],
  });
  roundTrip(out);
});

test("counter.json: Config account with enum, Wrapper<u64> and Ring<u32, 3>", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const data = enc()
    .raw([155, 12, 170, 224, 30, 250, 204, 130])
    .key(1)
    .u16(250)
    .bool(false)
    .u8(2).u64(10).u64(20)
    .u64(500).bool(true)
    .u32(7).u32(8).u32(9).u8(1)
    .done();
  const out = decodeAccountData(idl, data);
  assert.deepEqual(out?.value, {
    admin: keyOf(1),
    fee_bps: 250,
    paused: false,
    mode: { Ranged: { min: "10", max: "20" } },
    limit: { value: "500", enabled: true },
    history: { items: [7, 8, 9], head: 1 },
  });
  assert.equal(out?.extraBytes, 0);
  roundTrip(out);
});

test("counter.json: Registry with Vec<Item>; error paths name the element", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const disc = [47, 174, 110, 246, 184, 182, 252, 218];
  const ok = enc().raw(disc).key(2).u32(2).u32(1).str("a").u32(2).str("b").done();
  assert.deepEqual(decodeAccountData(idl, ok)?.value, {
    owner: keyOf(2),
    items: [{ id: 1, label: "a" }, { id: 2, label: "b" }],
  });
  const bad = enc().raw(disc).key(2).u32(2).u32(1).str("a").u32(2).u32(1).raw([0xff]).done();
  throwsDecode(() => decodeAccountData(idl, bad), /Invalid UTF-8/, "Registry.items[1].label");
});

test("counter.json: zero-copy Oracle is decoded with its C layout", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const data = enc().raw([139, 194, 131, 179, 140, 179, 229, 244]).u64(1).u32(-2 >>> 0).raw([1, 2, 3, 4]).done();
  assert.deepEqual(decodeAccountData(idl, data), {
    account: "Oracle",
    value: { price: "1", expo: -2, padding: "01020304" },
    extraBytes: 0,
    warnings: [],
  });
  // Allocated space beyond the struct is reported as extra bytes.
  const padded = enc().raw(data).raw([0, 0, 0]).done();
  assert.equal(decodeAccountData(idl, padded)?.extraBytes, 3);
  // Short data: unread fields are null and a warning names them.
  const short = decodeAccountData(idl, data.subarray(0, 8 + 10));
  assert.deepEqual(short?.value, { price: "1", expo: null, padding: null });
  assert.equal(short?.extraBytes, 0);
  assert.match(short?.warnings[0] ?? "", /data is 10 byte\(s\) but Oracle needs 16; 2 value\(s\) not read/);
});

test("counter.json: unknown or short discriminators return null", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  assert.equal(decodeAccountData(idl, enc().raw([1, 2, 3, 4, 5, 6, 7, 8, 9]).done()), null);
  assert.equal(decodeAccountData(idl, enc().raw([255, 176, 4]).done()), null);
  assert.equal(decodeAccountData(idl, new Uint8Array(0)), null);
  assert.equal(decodeInstructionData(idl, enc().raw([0, 0, 0, 0, 0, 0, 0, 0]).done()), null);
  assert.equal(decodeEventData(idl, enc().raw([155, 12, 170, 224, 30, 250, 204, 130]).done()), null);
});

test("counter.json: instructions decode args in order; trailing bytes warn", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const setMode = enc().raw([159, 47, 147, 247, 85, 53, 84, 230]).u8(1).u64(3).u8(9).bool(true).done();
  const out = decodeInstructionData(idl, setMode);
  assert.deepEqual(out, {
    instruction: "set_mode",
    args: { mode: { Fixed: ["3"] }, limit: { value: 9, enabled: true } },
    warnings: [],
  });
  roundTrip(out);
  const dep = enc().raw([18, 62, 110, 8, 26, 106, 248, 151]).u64(1).u64(2).raw([0, 0]).done();
  assert.deepEqual(decodeInstructionData(idl, dep), {
    instruction: "deposit_to_vault",
    args: { vault_id: "1", amount: "2" },
    warnings: ["2 trailing byte(s) after instruction arguments"],
  });
  const truncated = enc().raw([11, 18, 104, 9, 104, 174, 59, 33]).raw([1, 2, 3]).done();
  throwsDecode(() => decodeInstructionData(idl, truncated), /Unexpected end of data: u64 needs 8/, "increment.amount");
});

test("counter.json: events decode the type named like the event", async () => {
  const idl = await loadIdl(path.join(idlDir, "counter.json"));
  const data = enc().raw([219, 181, 183, 220, 88, 58, 114, 198]).key(4).u64(5).u64(6).done();
  const out = decodeEventData(idl, data);
  assert.deepEqual(out, { event: "CounterIncremented", value: { counter: keyOf(4), amount: "5", new_count: "6" } });
  roundTrip(out);
});

test("legacy IDL: account, instruction and event decode after normalization", async () => {
  const idl = await loadIdl(path.join(idlDir, "legacy_vault.json"));
  const vaultDisc = idl.accounts?.find((a) => a.name === "Vault")?.discriminator ?? [];
  const vault = enc().raw(vaultDisc).key(1).u64(7).u64(1000).u8(255).u8(2).key(5).u32(1).key(6).done();
  assert.deepEqual(decodeAccountData(idl, vault), {
    account: "Vault",
    value: {
      owner: keyOf(1),
      vaultId: "7",
      balance: "1000",
      bump: 255,
      state: { Closing: { by: keyOf(5) } },
      delegates: [keyOf(6)],
    },
    extraBytes: 0,
    warnings: [],
  });
  const withdrawDisc = idl.instructions.find((i) => i.name === "withdraw")?.discriminator ?? [];
  assert.deepEqual(decodeInstructionData(idl, enc().raw(withdrawDisc).u64(3).u8(1).str("hi").done())?.args, {
    amount: "3",
    memo: "hi",
  });
  const evDisc = idl.events?.find((e) => e.name === "Withdrawn")?.discriminator ?? [];
  assert.deepEqual(decodeEventData(idl, enc().raw(evDisc).key(8).u64(11).done()), {
    event: "Withdrawn",
    value: { vault: keyOf(8), amount: "11" },
  });
});

test("longest matching discriminator wins", () => {
  const idl = idlWith(
    [
      { name: "Short", type: { kind: "struct", fields: [{ name: "a", type: "u8" }] } },
      { name: "Long", type: { kind: "struct", fields: [{ name: "b", type: "u8" }] } },
    ],
    { accounts: [{ name: "Short", discriminator: [1] }, { name: "Long", discriminator: [1, 2] }] },
  );
  assert.equal(decodeAccountData(idl, Uint8Array.from([1, 2, 3]))?.account, "Long");
  assert.deepEqual(decodeAccountData(idl, Uint8Array.from([1, 5]))?.value, { a: 5 });
});

// --- failures and safety -----------------------------------------------------------------------

test("truncated buffers fail with path and offset", () => {
  throwsDecode(() => dec("u64", enc().raw([1, 2]).done()), /needs 8 byte\(s\) but only 2 remain/, "u64");
  throwsDecode(() => dec("pubkey", enc().key(1).done().subarray(0, 31)), /pubkey needs 32/);
  throwsDecode(() => dec({ defined: { name: "Point" } }, enc().u32(1).raw([1]).done(), DEFINED), /i32/, "Point.y");
  assert.throws(() => dec("u8", new Uint8Array(0)), (e: unknown) => e instanceof BorshDecodeError && /offset 0/.test(e.message));
});

test("invalid bool and invalid UTF-8 fail", () => {
  throwsDecode(() => dec("bool", enc().u8(2).done()), /Invalid bool value 2/, "bool");
  throwsDecode(() => dec("string", enc().u32(2).raw([0xc3, 0x28]).done()), /Invalid UTF-8/);
});

test("absurd length prefixes fail fast without allocating", () => {
  const huge = enc().u32(0xffffffff).done();
  throwsDecode(() => dec("string", huge), /String length 4294967295 exceeds the 0 remaining/);
  throwsDecode(() => dec("bytes", huge), /Bytes length 4294967295/);
  throwsDecode(() => dec({ vec: "u8" }, huge), /Vec<u8> length 4294967295/);
  throwsDecode(() => dec({ vec: { defined: { name: "Unit" } } }, huge, DEFINED), /Vec length 4294967295 cannot fit/);
  // Each Point needs 8 bytes: 2 elements cannot fit in 9 bytes.
  throwsDecode(() => dec({ vec: { defined: { name: "Point" } } }, enc().u32(2).raw(new Uint8Array(9)).done(), DEFINED), /cannot fit/);
  throwsDecode(() => dec({ array: ["u64", 1_000_000_000] }, enc().u64(1).done()), /Array of 1000000000 element\(s\) cannot fit/);
  throwsDecode(() => dec({ array: ["u8", 1_000_000_000] }, enc().u64(1).done()), /needs 1000000000 byte/);
});

test("recursion depth is limited to 64", () => {
  const nested = idlWith([
    { name: "Node", type: { kind: "struct", fields: [{ name: "next", type: { option: { defined: { name: "Node" } } } }] } },
  ]);
  const shallow = enc().u8(1).u8(1).u8(0).done();
  assert.deepEqual(dec({ defined: { name: "Node" } }, shallow, nested).value, { next: { next: { next: null } } });
  const deep = new Uint8Array(200).fill(1);
  throwsDecode(() => dec({ defined: { name: "Node" } }, deep, nested), /Maximum nesting depth 64/);
  let t: IdlType = "u8";
  for (let i = 0; i < 70; i++) t = { vec: t };
  const ones = enc();
  for (let i = 0; i < 80; i++) ones.u32(1);
  throwsDecode(() => dec(t, ones.done()), /Maximum nesting depth 64/);
});

test("IDL problems surface as decode errors", () => {
  throwsDecode(() => dec({ defined: { name: "Missing" } }, new Uint8Array(4), DEFINED), /Unknown type "Missing"/);
  throwsDecode(() => dec({ defined: { name: "Maybe" } }, new Uint8Array(4), DEFINED), /expects 1 generic argument/);
  throwsDecode(() => decodeType(EMPTY, "u8", new Uint8Array(1), 5), /Offset 5 is outside/);
});

test("decoded values survive a JSON round-trip", () => {
  const t: IdlType = { vec: { defined: { name: "Shape" } } };
  const bytes = enc().u32(3).u8(0).u8(1).u32(5).u8(2).u16(1).u16(2).done();
  const { value } = dec(t, bytes, DEFINED);
  assert.deepEqual(value, ["Empty", { Circle: [5] }, { Rect: { w: 1, h: 2 } }]);
  roundTrip(value);
  roundTrip(dec("i128", enc().uint(-1n, 16).done()).value);
});

// --- remediation: output caps, recursion, prototype keys ----------------------------------------

const RECURSIVE = idlWith([
  {
    name: "E",
    type: {
      kind: "enum",
      variants: [
        { name: "Lit", fields: ["u64"] },
        { name: "Add", fields: [{ defined: { name: "E" } }, { defined: { name: "E" } }] },
      ],
    },
  },
]);

test("recursive enum inside Vec decodes valid nested data", () => {
  const bytes = enc()
    .u32(2)
    .u8(1).u8(0).u64(1).u8(0).u64(2) // Add(Lit(1), Lit(2))
    .u8(0).u64(3) // Lit(3)
    .done();
  const { value } = dec({ vec: { defined: { name: "E" } } }, bytes, RECURSIVE);
  assert.deepEqual(value, [{ Add: [{ Lit: ["1"] }, { Lit: ["2"] }] }, { Lit: ["3"] }]);
});

test("recursive enum keeps the hostile-length protection", () => {
  const bytes = enc().u32(0xffffffff).u8(0).u64(1).done();
  throwsDecode(() => dec({ vec: { defined: { name: "E" } } }, bytes, RECURSIVE), /cannot fit/);
});

test("Vec elements are capped with a marker and a warning-free decode of the rest", () => {
  const e = enc().u32(1500);
  for (let i = 0; i < 1500; i++) e.u32(i);
  const { value, offset } = dec({ vec: "u32" }, e.done());
  assert.ok(Array.isArray(value));
  assert.equal(value.length, 1001);
  assert.equal(value[999], 999);
  assert.equal(value[1000], "\u2026 500 more element(s)");
  assert.equal(offset, 4 + 1500 * 4);
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
});

test("long strings and byte vectors are cut with a marker", () => {
  const long = "x".repeat(12_000);
  const s = dec("string", enc().str(long).done()).value as string;
  assert.equal(s.length, 10_000 + "\u2026 2000 more character(s)".length);
  assert.ok(s.endsWith("\u2026 2000 more character(s)"));
  const bytes = enc().u32(5000).raw(new Uint8Array(5000)).done();
  const hex = dec("bytes", bytes).value as string;
  assert.ok(hex.endsWith("\u2026 904 more byte(s)"));
  assert.equal(hex.indexOf("\u2026"), 8192);
});

test("truncation is reported as a warning for instructions and accounts", () => {
  const idl = idlWith([], {
    instructions: [{ name: "big", discriminator: [1], accounts: [], args: [{ name: "v", type: { vec: "u32" } }] }],
  });
  const e = enc().u8(1).u32(1200);
  for (let i = 0; i < 1200; i++) e.u32(i);
  const r = decodeInstructionData(idl, e.done());
  assert.ok(r);
  assert.ok(r.warnings.some((w) => /cut/.test(w)));
});

test("a field named __proto__ is kept as an own key without touching the prototype", () => {
  const idl = idlWith([{ name: "P", type: { kind: "struct", fields: [{ name: "__proto__", type: "u8" }, { name: "x", type: "u8" }] } }]);
  const { value } = dec({ defined: { name: "P" } }, Uint8Array.from([7, 8]), idl);
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(Object.keys(value), ["__proto__", "x"]);
  assert.equal(JSON.stringify(value), '{"__proto__":7,"x":8}');
  const ixIdl = idlWith([], {
    instructions: [{ name: "go", discriminator: [9], accounts: [], args: [{ name: "__proto__", type: "u8" }] }],
  });
  const ix = decodeInstructionData(ixIdl, Uint8Array.from([9, 5]));
  assert.ok(ix);
  assert.equal(JSON.stringify(ix.args), '{"__proto__":5}');
});

// --- total output budget (RF-020) ---------------------------------------------------------------

test("budget: a 10 MB Vec<String> account stays under ~600 KB of JSON and decodes quickly", () => {
  const idl = idlWith(
    [{ name: "Big", type: { kind: "struct", fields: [{ name: "items", type: { vec: { vec: "string" } } }] } }],
    { accounts: [{ name: "Big", discriminator: [1, 2, 3, 4, 5, 6, 7, 8] }] },
  );
  // 10 outer vectors, each with 1000 strings of ~1 KB (=> 10 MB would need more; use 9 KB strings to fill the data)
  const e = enc().raw([1, 2, 3, 4, 5, 6, 7, 8]).u32(1000);
  const text = "x".repeat(9_000);
  for (let o = 0; o < 1000; o++) e.u32(1).str(text);
  const data = e.done();
  assert.ok(data.length > 9_000_000);
  const t0 = Date.now();
  const result = decodeAccountData(idl, data);
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(result);
  assert.ok(JSON.stringify(result.value).length <= 600_000);
  assert.ok(JSON.stringify(result.value).includes(BUDGET_MARKER));
  assert.deepEqual(result.warnings, [BUDGET_WARNING]);
  assert.equal(result.extraBytes, 0);
});

test("budget: strings, hex, decimals and keys are counted; the marker replaces values once it runs out", () => {
  const budget = new CharBudget(10);
  const idl = idlWith([]);
  const bytes = enc().str("abcdef").str("ghijkl").u64(5).done();
  const a = decodeType(idl, "string", bytes, 0, budget);
  assert.equal(a.value, "abcdef");
  const b = decodeType(idl, "string", bytes, a.offset, budget);
  assert.equal(b.value, BUDGET_MARKER);
  assert.equal(b.offset, 4 + 6 + 4 + 6);
  const c = decodeType(idl, "u64", bytes, b.offset, budget);
  assert.equal(c.value, BUDGET_MARKER);
  assert.equal(c.offset, bytes.length);
  assert.equal(budget.exhausted, true);
});

test("budget: normal values do not touch it and MAX_DECODED_CHARS is 512 KiB", () => {
  assert.equal(MAX_DECODED_CHARS, 524288);
  const budget = new CharBudget();
  decodeType(EMPTY, "pubkey", enc().key(1).done(), 0, budget);
  assert.equal(budget.used, 44);
  assert.equal(budget.exhausted, false);
});

test("budget: enum variant keys with fields are charged like field names", () => {
  const idl = idlWith([
    { name: "E", type: { kind: "enum", variants: [{ name: "LongVariantName", fields: [{ name: "x", type: "u8" }] }] } },
  ]);
  const budget = new CharBudget(1000);
  decodeType(idl, { defined: { name: "E" } } as IdlType, new Uint8Array([0, 7]), 0, budget);
  // "LongVariantName" (15) + "x" (1); small ints are not charged
  assert.equal(budget.used, 16);
});
