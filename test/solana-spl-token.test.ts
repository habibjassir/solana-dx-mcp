import { test } from "node:test";
import assert from "node:assert/strict";
import { base58Encode } from "../src/solana/base58.ts";
import { decodeMint, decodeTokenAccount, MINT_SIZE, TOKEN_ACCOUNT_SIZE } from "../src/solana/spl-token.ts";

const key = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

function u32(v: DataView, off: number, n: number): void {
  v.setUint32(off, n, true);
}

export function buildMint(opts: { authority?: Uint8Array; supply: bigint; decimals: number; initialized?: boolean; freeze?: Uint8Array; length?: number }): Uint8Array {
  const data = new Uint8Array(opts.length ?? MINT_SIZE);
  const v = new DataView(data.buffer);
  if (opts.authority) {
    u32(v, 0, 1);
    data.set(opts.authority, 4);
  }
  v.setBigUint64(36, opts.supply, true);
  data[44] = opts.decimals;
  data[45] = opts.initialized === false ? 0 : 1;
  if (opts.freeze) {
    u32(v, 46, 1);
    data.set(opts.freeze, 50);
  }
  return data;
}

export function buildTokenAccount(opts: {
  mint: Uint8Array;
  owner: Uint8Array;
  amount: bigint;
  delegate?: Uint8Array;
  state?: number;
  native?: bigint;
  delegated?: bigint;
  close?: Uint8Array;
  length?: number;
}): Uint8Array {
  const data = new Uint8Array(opts.length ?? TOKEN_ACCOUNT_SIZE);
  const v = new DataView(data.buffer);
  data.set(opts.mint, 0);
  data.set(opts.owner, 32);
  v.setBigUint64(64, opts.amount, true);
  if (opts.delegate) {
    u32(v, 72, 1);
    data.set(opts.delegate, 76);
  }
  data[108] = opts.state ?? 1;
  if (opts.native !== undefined) {
    u32(v, 109, 1);
    v.setBigUint64(113, opts.native, true);
  }
  v.setBigUint64(121, opts.delegated ?? 0n, true);
  if (opts.close) {
    u32(v, 129, 1);
    data.set(opts.close, 133);
  }
  return data;
}

test("decodeMint: full mint with both authorities and u64 supply beyond 2^53", () => {
  const data = buildMint({ authority: key(1), supply: 18446744073709551615n, decimals: 9, freeze: key(2) });
  assert.deepEqual(decodeMint(data), {
    mintAuthority: base58Encode(key(1)),
    supply: "18446744073709551615",
    decimals: 9,
    isInitialized: true,
    freezeAuthority: base58Encode(key(2)),
    extensionBytes: 0,
  });
});

test("decodeMint: no authorities, uninitialized", () => {
  const m = decodeMint(buildMint({ supply: 0n, decimals: 0, initialized: false }));
  assert.equal(m?.mintAuthority, null);
  assert.equal(m?.freezeAuthority, null);
  assert.equal(m?.isInitialized, false);
});

test("decodeMint: Token-2022 mint with extensions reports extension bytes", () => {
  const data = buildMint({ authority: key(3), supply: 5n, decimals: 6, length: 200 });
  data[165] = 1;
  const m = decodeMint(data);
  assert.equal(m?.supply, "5");
  assert.equal(m?.extensionBytes, 200 - 82);
  data[165] = 2;
  assert.equal(decodeMint(data), null);
});

test("decodeMint: wrong length or invalid tags/bools -> null", () => {
  assert.equal(decodeMint(new Uint8Array(81)), null);
  assert.equal(decodeMint(new Uint8Array(165)), null);
  const badTag = buildMint({ supply: 1n, decimals: 0 });
  badTag[0] = 2;
  assert.equal(decodeMint(badTag), null);
  const badBool = buildMint({ supply: 1n, decimals: 0 });
  badBool[45] = 7;
  assert.equal(decodeMint(badBool), null);
});

test("decodeTokenAccount: all optional fields set", () => {
  const data = buildTokenAccount({
    mint: key(4),
    owner: key(5),
    amount: 1_000_000n,
    delegate: key(6),
    state: 2,
    native: 2039280n,
    delegated: 500n,
    close: key(7),
  });
  assert.deepEqual(decodeTokenAccount(data), {
    mint: base58Encode(key(4)),
    owner: base58Encode(key(5)),
    amount: "1000000",
    delegate: base58Encode(key(6)),
    state: "frozen",
    isNative: "2039280",
    delegatedAmount: "500",
    closeAuthority: base58Encode(key(7)),
    extensionBytes: 0,
  });
});

test("decodeTokenAccount: minimal account and states", () => {
  const a = decodeTokenAccount(buildTokenAccount({ mint: key(4), owner: key(5), amount: 0n, state: 0 }));
  assert.equal(a?.state, "uninitialized");
  assert.equal(a?.delegate, null);
  assert.equal(a?.isNative, null);
  assert.equal(a?.closeAuthority, null);
  assert.equal(decodeTokenAccount(buildTokenAccount({ mint: key(4), owner: key(5), amount: 0n, state: 3 })), null);
});

test("decodeTokenAccount: Token-2022 extensions and wrong lengths", () => {
  const data = buildTokenAccount({ mint: key(4), owner: key(5), amount: 9n, length: 175 });
  data[165] = 2;
  assert.equal(decodeTokenAccount(data)?.extensionBytes, 10);
  data[165] = 1;
  assert.equal(decodeTokenAccount(data), null);
  assert.equal(decodeTokenAccount(new Uint8Array(82)), null);
  assert.equal(decodeTokenAccount(new Uint8Array(164)), null);
  const badTag = buildTokenAccount({ mint: key(4), owner: key(5), amount: 0n });
  badTag[109] = 9;
  assert.equal(decodeTokenAccount(badTag), null);
});
