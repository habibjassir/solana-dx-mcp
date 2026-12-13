import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flattenDecoded,
  formatCode,
  formatCu,
  formatDateTime,
  formatInt,
  formatLamports,
  formatSol,
  isNearLimit,
  meterRatio,
  NO_VALUE,
  parseMissingInputs,
  relativeTime,
  shortAddress,
  toHex,
} from "../ui/js/format.js";

test("formatInt groups by locale", () => {
  assert.equal(formatInt(200000, "en"), "200,000");
  assert.equal(formatInt(200000, "es"), "200.000");
  assert.equal(formatInt(5443, "en"), "5,443");
  // Spanish would not group four digits by default; tabular columns need it.
  assert.equal(formatInt(5443, "es"), "5.443");
  assert.equal(formatInt(0), "0");
  assert.equal(formatInt(-1200, "en"), "-1,200");
});

test("formatInt keeps every digit of huge u64 strings and bigints", () => {
  assert.equal(formatInt("18446744073709551615", "en"), "18,446,744,073,709,551,615");
  assert.equal(formatInt(18446744073709551615n, "es"), "18.446.744.073.709.551.615");
});

test("formatInt guards invalid input", () => {
  assert.equal(formatInt(Number.NaN), NO_VALUE);
  assert.equal(formatInt(Number.POSITIVE_INFINITY), NO_VALUE);
  assert.equal(formatInt(null), NO_VALUE);
  assert.equal(formatInt(undefined), NO_VALUE);
  assert.equal(formatInt("12abc"), NO_VALUE);
  assert.equal(formatInt(3.9, "en"), "3");
});

test("formatLamports", () => {
  assert.equal(formatLamports(1002240, "en"), "1,002,240");
  assert.equal(formatLamports("1002240", "es"), "1.002.240");
  assert.equal(formatLamports(0), "0");
  assert.equal(formatLamports(-1), NO_VALUE);
  assert.equal(formatLamports(Number.NaN), NO_VALUE);
  assert.equal(formatLamports(null), NO_VALUE);
});

test("formatSol is exact and trims trailing zeros", () => {
  assert.equal(formatSol(1_500_000_000), "1.5");
  assert.equal(formatSol("1000000000"), "1");
  assert.equal(formatSol(0), "0");
  assert.equal(formatSol(1), "0.000000001");
  assert.equal(formatSol(2_039_280), "0.00203928");
  assert.equal(formatSol("18446744073709551615"), "18446744073.709551615");
  assert.equal(formatSol(-5), NO_VALUE);
  assert.equal(formatSol(Number.NaN), NO_VALUE);
  assert.equal(formatSol(null), NO_VALUE);
});

test("formatCu fills the template and handles a missing limit", () => {
  assert.equal(formatCu(5443, 200000, "en"), "5,443 of 200,000");
  assert.equal(formatCu(5443, 200000, "es", "{consumed} de {limit}"), "5.443 de 200.000");
  assert.equal(formatCu(5443, null, "en"), "5,443");
  assert.equal(formatCu(0, 200000, "en"), "0 of 200,000");
  assert.equal(formatCu(null, 200000, "en"), NO_VALUE);
  assert.equal(formatCu(-1, 200000, "en"), NO_VALUE);
  assert.equal(formatCu(5, -10, "en"), "5");
  assert.equal(formatCu("18446744073709551615", "18446744073709551615", "en"), "18,446,744,073,709,551,615 of 18,446,744,073,709,551,615");
});

test("shortAddress keeps four characters on each side", () => {
  assert.equal(shortAddress("11111111111111111111111111111111"), "1111…1111");
  assert.equal(shortAddress("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), "Toke…Q5DA");
  assert.equal(shortAddress("abc"), "abc");
  assert.equal(shortAddress("123456789"), "123456789");
  assert.equal(shortAddress("1234567890"), "1234…7890");
  assert.equal(shortAddress(""), "");
  assert.equal(shortAddress(null), "");
  assert.equal(shortAddress(undefined), "");
});

test("toHex formats error codes", () => {
  assert.equal(toHex(2006), "0x7d6");
  assert.equal(toHex(0), "0x0");
  assert.equal(toHex(6014), "0x177e");
  assert.equal(toHex("4294967295"), "0xffffffff");
  assert.equal(toHex(-1), "");
  assert.equal(toHex(1.5), "");
  assert.equal(toHex(Number.NaN), "");
  assert.equal(toHex(null), "");
});

test("meterRatio is clamped and null when undefined", () => {
  assert.equal(meterRatio(50, 200), 0.25);
  assert.equal(meterRatio(0, 200), 0);
  assert.equal(meterRatio(300, 200), 1);
  assert.equal(meterRatio(5, 0), null);
  assert.equal(meterRatio(5, null), null);
  assert.equal(meterRatio(null, 5), null);
  assert.equal(meterRatio(-1, 5), null);
  assert.equal(meterRatio(Number.NaN, 5), null);
  assert.equal(meterRatio(5, Number.POSITIVE_INFINITY), null);
});

test("isNearLimit starts at 90%", () => {
  assert.equal(isNearLimit(180000, 200000), true);
  assert.equal(isNearLimit(179999, 200000), false);
  assert.equal(isNearLimit(200000, 200000), true);
  assert.equal(isNearLimit(250000, 200000), true);
  assert.equal(isNearLimit(5443, 200000), false);
  assert.equal(isNearLimit(5, null), false);
  assert.equal(isNearLimit(5, 0), false);
  assert.equal(isNearLimit(null, 100), false);
});

test("relativeTime picks the unit and follows the locale", () => {
  const now = 1_700_000_000_000;
  const sec = now / 1000;
  assert.equal(relativeTime(sec - 120, now, "en"), "2 minutes ago");
  assert.equal(relativeTime(sec - 120, now, "es"), "hace 2 minutos");
  assert.equal(relativeTime(sec - 7200, now, "en"), "2 hours ago");
  assert.equal(relativeTime(sec - 3 * 86400, now, "en"), "3 days ago");
  assert.equal(relativeTime(sec + 90, now, "en"), "in 1 minute");
  assert.equal(relativeTime(sec, now, "en"), "now");
  assert.equal(relativeTime(sec - 10, now, "en"), "10 seconds ago");
  assert.equal(relativeTime(null, now, "en"), NO_VALUE);
  assert.equal(relativeTime(Number.NaN, now, "en"), NO_VALUE);
  assert.equal(relativeTime(sec, Number.NaN, "en"), NO_VALUE);
});

test("formatDateTime guards invalid input", () => {
  assert.equal(formatDateTime(null), NO_VALUE);
  assert.equal(formatDateTime(Number.NaN), NO_VALUE);
  assert.equal(formatDateTime(1e20), NO_VALUE);
  assert.match(formatDateTime(1_700_000_000, "en"), /2023/);
});

test("flattenDecoded flattens objects and arrays with paths", () => {
  const rows = flattenDecoded({ authority: "A1", count: "42", flags: [true, null], inner: { x: 1 } });
  assert.deepEqual(rows, [
    { path: "authority", value: "A1" },
    { path: "count", value: "42" },
    { path: "flags[0]", value: true },
    { path: "flags[1]", value: null },
    { path: "inner.x", value: 1 },
  ]);
});

test("flattenDecoded handles scalars, empty containers and root arrays", () => {
  assert.deepEqual(flattenDecoded(7), [{ path: "", value: 7 }]);
  assert.deepEqual(flattenDecoded(null), [{ path: "", value: null }]);
  assert.deepEqual(flattenDecoded({}), [{ path: "", value: "{}" }]);
  assert.deepEqual(flattenDecoded({ a: [] }), [{ path: "a", value: "[]" }]);
  assert.deepEqual(flattenDecoded(["x"]), [{ path: "[0]", value: "x" }]);
});

test("flattenDecoded marks containers beyond maxDepth as truncated", () => {
  const rows = flattenDecoded({ a: { b: { c: 1 } } }, 2);
  assert.deepEqual(rows, [{ path: "a.b", value: "{…}", truncated: true }]);
  assert.deepEqual(flattenDecoded({ a: [1] }, 0), [{ path: "", value: "{…}", truncated: true }]);
});

test("flattenDecoded keeps decoder truncation markers as rows", () => {
  const rows = flattenDecoded({ items: [1, 2, "… 3 more element(s)"] });
  assert.deepEqual(rows[rows.length - 1], { path: "items[2]", value: "… 3 more element(s)" });
});

test("flattenDecoded caps the number of rows", () => {
  const rows = flattenDecoded(Array.from({ length: 10 }, (_, i) => i), 6, 4);
  assert.equal(rows.length, 5);
  assert.equal(rows[4]?.truncated, true);
});

test("parseMissingInputs reads the pda_from_idl error list", () => {
  const text = [
    'Cannot derive "vault" of counter.deposit; missing inputs:',
    '- arg "vault_id" (u64): pass args: { "vault_id": "<value>" } (MCP) or --args vault_id=<value> (CLI)',
    '- account field "config.owner" (Config): needs on-chain account data; or pass its value',
    '- account "authority": pass accounts: { "authority": "<pubkey>" } (MCP)',
    '- account "pool" is ambiguous (a.pool, b.pool); pass accounts',
  ].join("\n");
  assert.deepEqual(parseMissingInputs(text), {
    args: [{ key: "vault_id", type: "u64" }],
    accounts: [
      { key: "config.owner", type: "Config" },
      { key: "authority", type: "" },
      { key: "pool", type: "" },
    ],
  });
});

test("parseMissingInputs returns null for other errors", () => {
  assert.equal(parseMissingInputs("Instruction \"x\" not found in counter."), null);
  assert.equal(parseMissingInputs("missing inputs:\nnothing parseable"), null);
  assert.equal(parseMissingInputs(""), null);
});

test("formatCode never groups digits", () => {
  assert.equal(formatCode(2006), "2006");
  assert.equal(formatCode(6000), "6000");
  assert.equal(formatCode("18446744073709551615"), "18446744073709551615");
  assert.equal(formatCode(-1), NO_VALUE);
  assert.equal(formatCode(null), NO_VALUE);
  assert.equal(formatCode("x"), NO_VALUE);
});
