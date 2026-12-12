// Frozen contract: JSON-safe values produced by the Borsh decoder.
// Integers up to 32 bits and floats are numbers; 64-bit and wider integers are decimal strings;
// pubkeys are base58 strings; bytes (Vec<u8>, [u8; N], bytes) are lowercase hex strings;
// Option None is null; enums are "Variant" (unit), { Variant: {...} } (named) or { Variant: [...] } (tuple).
export type DecodedValue = null | boolean | number | string | DecodedValue[] | { [key: string]: DecodedValue };

export interface DecodedAccount {
  /** IDL account name, e.g. "Counter". */
  account: string;
  value: DecodedValue;
  /** Bytes left after the decoded value (allocated but unused space). */
  extraBytes: number;
  warnings: string[];
}

export interface DecodedInstruction {
  /** IDL instruction name. */
  instruction: string;
  args: Record<string, DecodedValue>;
  warnings: string[];
}

export interface DecodedEvent {
  event: string;
  value: DecodedValue;
}
