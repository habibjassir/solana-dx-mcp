import { test } from "node:test";
import assert from "node:assert/strict";
import { base58Decode, base58Encode } from "../src/solana/base58.ts";
import { isOnCurve, MAX_PUBKEY_TEXT_LENGTH, parsePubkey, PUBKEY_LENGTH } from "../src/solana/pubkey.ts";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const fromHex = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "hex"));

// Known vectors from the Bitcoin base58 test suite.
const VECTORS: [string, string][] = [
  ["", ""],
  ["61", "2g"],
  ["626262", "a3gV"],
  ["636363", "aPEr"],
  ["73696d706c792061206c6f6e6720737472696e67", "2cFupjhnEsSn59qHXstmK2ffpLv2"],
  ["00eb15231dfceb60925886b67d065299925915aeb172c06647", "1NS17iag9jJgTHD1VXjvLCEnZuQ3rJDE9L"],
  ["516b6fcd0f", "ABnLTmg"],
  ["bf4f89001e670274dd", "3SEo3LWLoPntC"],
  ["572e4794", "3EFU7m"],
  ["ecac89cad93923c02321", "EJDM8drfXA6uyA"],
  ["10c8511e", "Rt5zm"],
  ["00000000000000000000", "1111111111"],
];

test("base58Encode matches known vectors", () => {
  for (const [h, b58] of VECTORS) assert.equal(base58Encode(fromHex(h)), b58, h);
});

test("base58Decode matches known vectors", () => {
  for (const [h, b58] of VECTORS) {
    if (b58 === "") continue;
    assert.equal(hex(base58Decode(b58)), h, b58);
  }
});

test("leading zero bytes become leading 1s and round-trip", () => {
  assert.equal(base58Encode(Uint8Array.of(0, 0, 1)), "112");
  assert.deepEqual(base58Decode("112"), Uint8Array.of(0, 0, 1));
  assert.equal(base58Encode(new Uint8Array(32)), "1".repeat(32));
});

test("random round-trips", () => {
  let s = 7;
  for (let i = 0; i < 200; i++) {
    const len = 1 + (i % 40);
    const bytes = Uint8Array.from({ length: len }, () => (s = (s * 1103515245 + 12345) % 2 ** 31) & 0xff);
    if (i % 5 === 0) bytes[0] = 0;
    assert.deepEqual(base58Decode(base58Encode(bytes)), bytes);
  }
});

test("base58Decode rejects empty strings and invalid characters", () => {
  assert.throws(() => base58Decode(""), /empty/);
  for (const bad of ["0", "O", "I", "l", "abc!", "ab c"]) {
    assert.throws(() => base58Decode(bad), /not in the base58 alphabet/, bad);
  }
});

test("parsePubkey accepts 32-byte keys", () => {
  assert.equal(PUBKEY_LENGTH, 32);
  assert.deepEqual(parsePubkey("11111111111111111111111111111111"), new Uint8Array(32));
  const token = parsePubkey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  assert.equal(token.length, 32);
  assert.equal(base58Encode(token), "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
});

test("parsePubkey rejects wrong lengths and invalid text", () => {
  assert.throws(() => parsePubkey("1111"), /Invalid public key.*expected 32 bytes, got 4/);
  assert.throws(() => parsePubkey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DAA"), /Invalid public key/);
  assert.throws(() => parsePubkey("0OIl"), /Invalid public key/);
  assert.throws(() => parsePubkey(""), /Invalid public key/);
});

test("parsePubkey rejects text longer than 44 characters before decoding", () => {
  assert.equal(MAX_PUBKEY_TEXT_LENGTH, 44);
  assert.throws(() => parsePubkey("1".repeat(45)), /45 characters, a base58 public key has at most 44/);
  const started = performance.now();
  assert.throws(() => parsePubkey("z".repeat(50_000)), (e: unknown) => e instanceof Error && /at most 44/.test(e.message) && e.message.length < 300);
  assert.ok(performance.now() - started < 100, "long input is rejected without decoding");
  // Surrounding whitespace does not count.
  assert.equal(parsePubkey(`  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA  `).length, 32);
});

test("isOnCurve: ed25519 base point and small cases", () => {
  // Compressed ed25519 base point (y = 4/5).
  const base = fromHex("5866666666666666666666666666666666666666666666666666666666666666");
  assert.equal(isOnCurve(base), true);
  // Identity point (x = 0, y = 1) is on the curve.
  const identity = new Uint8Array(32);
  identity[0] = 1;
  assert.equal(isOnCurve(identity), true);
  // x = 0 with the sign bit set is rejected, as in @solana/kit.
  const negZero = identity.slice();
  negZero[31] = 0x80;
  assert.equal(isOnCurve(negZero), false);
  // y = 2 is not a valid y coordinate on ed25519.
  const two = new Uint8Array(32);
  two[0] = 2;
  assert.equal(isOnCurve(two), false);
  assert.equal(isOnCurve(new Uint8Array(31)), false);
});

test("base58Decode refuses overlong input quickly", () => {
  const started = Date.now();
  assert.throws(() => base58Decode("z".repeat(200_000)), /longer than 1024/);
  assert.ok(Date.now() - started < 100);
});
