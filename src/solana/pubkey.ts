// Solana public keys: 32-byte values written in base58.

import { ed25519 } from "@noble/curves/ed25519.js";
import { base58Decode } from "./base58.ts";

export const PUBKEY_LENGTH = 32;

/** Parses a base58 public key. Throws unless it decodes to exactly 32 bytes. */
export function parsePubkey(text: string): Uint8Array {
  const trimmed = text.trim();
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(trimmed);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid public key ${JSON.stringify(text)}: ${reason}`);
  }
  if (bytes.length !== PUBKEY_LENGTH) {
    throw new Error(
      `Invalid public key ${JSON.stringify(text)}: expected ${PUBKEY_LENGTH} bytes, got ${bytes.length}.`,
    );
  }
  return bytes;
}

/**
 * Returns true if the 32 bytes are a compressed ed25519 point.
 *
 * Matches @solana/kit: the y coordinate is taken modulo p (non-canonical
 * encodings are accepted, like ZIP-215), and x = 0 with the sign bit set is rejected.
 */
export function isOnCurve(pubkey: Uint8Array): boolean {
  if (pubkey.length !== PUBKEY_LENGTH) return false;
  try {
    const point = ed25519.Point.fromBytes(pubkey, true);
    const signBit = ((pubkey[PUBKEY_LENGTH - 1] ?? 0) & 0x80) !== 0;
    if (signBit && point.x === 0n) return false;
    return true;
  } catch {
    return false;
  }
}
