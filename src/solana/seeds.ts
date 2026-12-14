// Typed PDA seeds encoded to bytes the same way Anchor programs do.

import { base58Decode } from "./base58.ts";
import { parsePubkey } from "./pubkey.ts";

export type SeedType =
  | "string"
  | "pubkey"
  | "bool"
  | "u8"
  | "u16"
  | "u32"
  | "u64"
  | "u128"
  | "i8"
  | "i16"
  | "i32"
  | "i64"
  | "i128"
  | "bytes_hex"
  | "bytes_base58";

export const SEED_TYPES: readonly SeedType[] = [
  "string",
  "pubkey",
  "bool",
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "bytes_hex",
  "bytes_base58",
];

/** Longest bytes_base58 text accepted; 32 bytes (the seed limit) never need more than 44 characters. */
export const MAX_BASE58_SEED_TEXT_LENGTH = 64;

const INTEGER_BYTES: Readonly<Record<string, number>> = {
  u8: 1, u16: 2, u32: 4, u64: 8, u128: 16,
  i8: 1, i16: 2, i32: 4, i64: 8, i128: 16,
};

function encodeInteger(type: SeedType, size: number, value: string): Uint8Array {
  const signed = type.startsWith("i");
  const text = value.trim();
  const pattern = signed ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(text)) {
    throw new Error(
      `Invalid ${type} seed ${JSON.stringify(value)}: expected a decimal integer${signed ? "" : " without sign"}.`,
    );
  }
  const n = BigInt(text);
  const bits = BigInt(size * 8);
  const min = signed ? -(1n << (bits - 1n)) : 0n;
  const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
  if (n < min || n > max) {
    throw new RangeError(`Invalid ${type} seed ${text}: out of range (${min} to ${max}).`);
  }
  let rest = BigInt.asUintN(size * 8, n); // two's complement for negatives
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function encodeHex(value: string): Uint8Array {
  let hex = value.trim();
  if (hex.startsWith("0x") || hex.startsWith("0X")) hex = hex.slice(2);
  if (hex.length % 2 !== 0) {
    throw new Error(`Invalid bytes_hex seed ${JSON.stringify(value)}: odd number of hex digits.`);
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(`Invalid bytes_hex seed ${JSON.stringify(value)}: only hex digits 0-9 and a-f are allowed.`);
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Encodes one typed seed value. Does not enforce the 32-byte seed limit. */
export function encodeSeed(type: SeedType, value: string): Uint8Array {
  switch (type) {
    case "string":
      return new TextEncoder().encode(value);
    case "pubkey":
      return parsePubkey(value);
    case "bool": {
      const text = value.trim();
      if (text === "true") return Uint8Array.of(1);
      if (text === "false") return Uint8Array.of(0);
      throw new Error(`Invalid bool seed ${JSON.stringify(value)}: expected "true" or "false".`);
    }
    case "bytes_hex":
      return encodeHex(value);
    case "bytes_base58": {
      const text = value.trim();
      if (text === "") return new Uint8Array(0);
      if (text.length > MAX_BASE58_SEED_TEXT_LENGTH) {
        throw new Error(
          `Invalid bytes_base58 seed: ${text.length} characters, at most ${MAX_BASE58_SEED_TEXT_LENGTH} are accepted (a seed is at most 32 bytes).`,
        );
      }
      try {
        return base58Decode(text);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Invalid bytes_base58 seed: ${reason}`);
      }
    }
    default: {
      const size = INTEGER_BYTES[type];
      if (size === undefined) {
        throw new Error(`Unknown seed type ${JSON.stringify(type)}. Valid types: ${SEED_TYPES.join(", ")}.`);
      }
      return encodeInteger(type, size, value);
    }
  }
}
