// Program-derived addresses, following the Solana runtime and @solana/kit.

import { sha256 } from "@noble/hashes/sha2.js";
import { isOnCurve, PUBKEY_LENGTH } from "./pubkey.ts";

export const MAX_SEEDS = 16;
export const MAX_SEED_LENGTH = 32;

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

function checkInputs(seeds: Uint8Array[], programId: Uint8Array, maxSeeds: number): void {
  if (programId.length !== PUBKEY_LENGTH) {
    throw new Error(`Invalid program id: expected ${PUBKEY_LENGTH} bytes, got ${programId.length}.`);
  }
  if (seeds.length > maxSeeds) {
    throw new Error(`Too many seeds: got ${seeds.length}, the maximum is ${maxSeeds}.`);
  }
  seeds.forEach((seed, index) => {
    if (seed.length > MAX_SEED_LENGTH) {
      throw new Error(
        `Seed ${index} is too long: ${seed.length} bytes, the maximum is ${MAX_SEED_LENGTH}.`,
      );
    }
  });
}

function hashAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  const parts = [...seeds, programId, PDA_MARKER];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  return sha256(buffer);
}

/**
 * sha256(seed_0 ‖ … ‖ seed_n ‖ programId ‖ "ProgramDerivedAddress").
 * Throws if the result is on the ed25519 curve or the inputs break the limits.
 */
export function createProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  checkInputs(seeds, programId, MAX_SEEDS);
  const address = hashAddress(seeds, programId);
  if (isOnCurve(address)) {
    throw new Error("Invalid seeds: the derived address is on the ed25519 curve, so it is not a valid PDA.");
  }
  return address;
}

/** Finds the canonical PDA: the highest bump in 255..0 that yields an off-curve address. */
export function findProgramAddress(
  seeds: Uint8Array[],
  programId: Uint8Array,
): { address: Uint8Array; bump: number } {
  // The bump is appended as one more seed, so only MAX_SEEDS - 1 user seeds fit.
  checkInputs(seeds, programId, MAX_SEEDS - 1);
  for (let bump = 255; bump >= 0; bump--) {
    const address = hashAddress([...seeds, Uint8Array.of(bump)], programId);
    if (!isOnCurve(address)) return { address, bump };
  }
  throw new Error("Unable to find a valid program address: every bump from 255 to 0 is on the curve.");
}
