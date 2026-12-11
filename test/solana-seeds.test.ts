import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeSeed, MAX_BASE58_SEED_TEXT_LENGTH, SEED_TYPES } from "../src/solana/seeds.ts";
import type { SeedType } from "../src/solana/seeds.ts";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const enc = (type: SeedType, value: string): string => hex(encodeSeed(type, value));

test("SEED_TYPES lists every type", () => {
  assert.equal(SEED_TYPES.length, 15);
  assert.equal(new Set(SEED_TYPES).size, 15);
});

test("string seeds are UTF-8", () => {
  assert.equal(enc("string", "vault"), "7661756c74");
  assert.equal(enc("string", ""), "");
  assert.equal(enc("string", "ñ"), "c3b1");
});

test("pubkey seeds are the 32 key bytes", () => {
  assert.equal(enc("pubkey", "11111111111111111111111111111111"), "00".repeat(32));
  assert.throws(() => encodeSeed("pubkey", "abc"), /Invalid public key/);
});

test("bool seeds", () => {
  assert.equal(enc("bool", "true"), "01");
  assert.equal(enc("bool", "false"), "00");
  assert.throws(() => encodeSeed("bool", "1"), /expected "true" or "false"/);
});

test("unsigned integers are little-endian", () => {
  assert.equal(enc("u8", "255"), "ff");
  assert.equal(enc("u16", "258"), "0201");
  assert.equal(enc("u32", "1"), "01000000");
  assert.equal(enc("u64", "1"), "0100000000000000");
  assert.equal(enc("u64", "18446744073709551615"), "ff".repeat(8));
  assert.equal(enc("u128", "340282366920938463463374607431768211455"), "ff".repeat(16));
  assert.equal(enc("u128", "0"), "00".repeat(16));
});

test("signed integers use two's complement", () => {
  assert.equal(enc("i8", "-1"), "ff");
  assert.equal(enc("i8", "-128"), "80");
  assert.equal(enc("i8", "127"), "7f");
  assert.equal(enc("i16", "-2"), "feff");
  assert.equal(enc("i32", "-1"), "ffffffff");
  assert.equal(enc("i64", "-9223372036854775808"), "0000000000000080");
  assert.equal(enc("i128", "-1"), "ff".repeat(16));
});

test("integers are range-checked", () => {
  assert.throws(() => encodeSeed("u8", "256"), RangeError);
  assert.throws(() => encodeSeed("i8", "128"), RangeError);
  assert.throws(() => encodeSeed("i8", "-129"), RangeError);
  assert.throws(() => encodeSeed("u64", "18446744073709551616"), RangeError);
  assert.throws(() => encodeSeed("i128", "170141183460469231731687303715884105728"), RangeError);
});

test("integers reject malformed text", () => {
  for (const bad of ["", "1.5", "abc", "0x10", "1e3", "+1"]) {
    assert.throws(() => encodeSeed("u32", bad), /decimal integer/, bad);
  }
  assert.throws(() => encodeSeed("u8", "-1"), /without sign/);
});

test("bytes_hex seeds", () => {
  assert.equal(enc("bytes_hex", "deadBEEF"), "deadbeef");
  assert.equal(enc("bytes_hex", "0x0102"), "0102");
  assert.equal(enc("bytes_hex", ""), "");
  assert.throws(() => encodeSeed("bytes_hex", "abc"), /odd number/);
  assert.throws(() => encodeSeed("bytes_hex", "zz"), /hex digits/);
});

test("bytes_base58 seeds", () => {
  assert.equal(enc("bytes_base58", "2g"), "61");
  assert.equal(enc("bytes_base58", "112"), "000001");
  assert.throws(() => encodeSeed("bytes_base58", "0"), /Invalid bytes_base58/);
});

test("bytes_base58 seeds longer than 64 characters are rejected before decoding", () => {
  assert.equal(MAX_BASE58_SEED_TEXT_LENGTH, 64);
  assert.equal(encodeSeed("bytes_base58", "1".repeat(64)).length, 64);
  assert.throws(() => encodeSeed("bytes_base58", "1".repeat(65)), /65 characters, at most 64/);
  const started = performance.now();
  assert.throws(() => encodeSeed("bytes_base58", "z".repeat(50_000)), /at most 64/);
  assert.ok(performance.now() - started < 100, "long input is rejected without decoding");
});

test("seeds longer than 32 bytes are not rejected here", () => {
  assert.equal(encodeSeed("string", "x".repeat(40)).length, 40);
});

test("unknown seed types are rejected", () => {
  assert.throws(() => encodeSeed("f64" as SeedType, "1"), /Unknown seed type/);
});
