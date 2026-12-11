// Base58 encoding with the Bitcoin alphabet, as used by Solana for keys and signatures.

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX: ReadonlyMap<string, number> = new Map(
  Array.from(ALPHABET, (char, i) => [char, i] as const),
);

/** Encodes bytes as base58. Each leading zero byte becomes a leading "1". */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;

  // Little-endian base58 digits of the non-zero part.
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i] ?? 0;
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] ?? 0) << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = "1".repeat(zeros);
  for (let k = digits.length - 1; k >= 0; k--) out += ALPHABET[digits[k] ?? 0];
  return out;
}

/** Decodes a base58 string. Throws on an empty string or characters outside the alphabet. */
/** Longest input base58Decode accepts; decoding is quadratic and Solana values are far shorter. */
export const MAX_BASE58_TEXT_LENGTH = 1024;

export function base58Decode(text: string): Uint8Array {
  if (text.length === 0) throw new Error("Invalid base58: empty string.");
  if (text.length > MAX_BASE58_TEXT_LENGTH) {
    throw new Error(`Invalid base58: input is longer than ${MAX_BASE58_TEXT_LENGTH} characters.`);
  }

  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;

  // Little-endian bytes of the non-zero part.
  const bytes: number[] = [];
  for (let i = zeros; i < text.length; i++) {
    const char = text[i] ?? "";
    const value = INDEX.get(char);
    if (value === undefined) {
      throw new Error(
        `Invalid base58: character ${JSON.stringify(char)} at position ${i} is not in the base58 alphabet.`,
      );
    }
    let carry = value;
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] ?? 0) * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = new Uint8Array(zeros + bytes.length);
  for (let k = 0; k < bytes.length; k++) out[zeros + k] = bytes[bytes.length - 1 - k] ?? 0;
  return out;
}
