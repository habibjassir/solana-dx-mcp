import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_STORAGE_OVERHEAD,
  DEFAULT_RENT,
  lamportsToSol,
  MAX_PERMITTED_DATA_LENGTH,
  rentExemptMinimum,
} from "../src/solana/rent.ts";

test("constants", () => {
  assert.deepEqual(DEFAULT_RENT, { lamportsPerByteYear: 3480, exemptionThreshold: 2 });
  assert.equal(ACCOUNT_STORAGE_OVERHEAD, 128);
  assert.equal(MAX_PERMITTED_DATA_LENGTH, 10485760);
});

test("rentExemptMinimum matches known values", () => {
  assert.equal(rentExemptMinimum(0), 890880);
  assert.equal(rentExemptMinimum(165), 2039280); // SPL token account
  assert.equal(rentExemptMinimum(82), 1461600); // SPL mint
  assert.equal(rentExemptMinimum(MAX_PERMITTED_DATA_LENGTH), (128 + MAX_PERMITTED_DATA_LENGTH) * 6960);
});

test("rentExemptMinimum accepts custom params and floors", () => {
  assert.equal(rentExemptMinimum(0, { lamportsPerByteYear: 1, exemptionThreshold: 1 }), 128);
  assert.equal(rentExemptMinimum(1, { lamportsPerByteYear: 1, exemptionThreshold: 0.5 }), 64);
});

test("rentExemptMinimum rejects invalid sizes", () => {
  assert.throws(() => rentExemptMinimum(-1), RangeError);
  assert.throws(() => rentExemptMinimum(1.5), RangeError);
  assert.throws(() => rentExemptMinimum(Number.NaN), RangeError);
  assert.throws(() => rentExemptMinimum(MAX_PERMITTED_DATA_LENGTH + 1), /maximum account size/);
});

test("lamportsToSol is exact", () => {
  assert.equal(lamportsToSol(890880), "0.00089088");
  assert.equal(lamportsToSol(1_000_000_000), "1");
  assert.equal(lamportsToSol(0), "0");
  assert.equal(lamportsToSol(1), "0.000000001");
  assert.equal(lamportsToSol(2_039_280), "0.00203928");
  assert.equal(lamportsToSol(12_500_000_000), "12.5");
  assert.equal(lamportsToSol(Number.MAX_SAFE_INTEGER), "9007199.254740991");
});

test("lamportsToSol rejects invalid input", () => {
  assert.throws(() => lamportsToSol(-1), RangeError);
  assert.throws(() => lamportsToSol(0.5), RangeError);
});
