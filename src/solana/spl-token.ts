// SPL Token (and Token-2022 base) account layouts: Mint and Account.
//
// Fixed layouts from the upstream program interface (Pack implementations):
//   solana-program/token, interface/src/state.rs
//   https://github.com/solana-program/token/blob/main/interface/src/state.rs
// Token-2022 keeps the same base layouts and, when extensions are present, pads a mint to the
// account length (165) and writes an AccountType byte at offset 165 (1 = Mint, 2 = Account):
//   solana-program/token-2022, interface/src/extension/mod.rs
//
// Mint (82 bytes):
//   0  COption<Pubkey> mint_authority   (u32 LE tag + 32 bytes)
//   36 u64 supply
//   44 u8  decimals
//   45 bool is_initialized
//   46 COption<Pubkey> freeze_authority (u32 LE tag + 32 bytes)
// Account (165 bytes):
//   0   Pubkey mint
//   32  Pubkey owner
//   64  u64 amount
//   72  COption<Pubkey> delegate
//   108 u8 state (0 Uninitialized, 1 Initialized, 2 Frozen)
//   109 COption<u64> is_native (u32 LE tag + 8 bytes)
//   121 u64 delegated_amount
//   129 COption<Pubkey> close_authority

import { base58Encode } from "./base58.ts";

export const MINT_SIZE = 82;
export const TOKEN_ACCOUNT_SIZE = 165;
/** Offset of the Token-2022 AccountType byte in accounts that carry extensions. */
export const ACCOUNT_TYPE_OFFSET = 165;
export const ACCOUNT_TYPE_MINT = 1;
export const ACCOUNT_TYPE_ACCOUNT = 2;

export interface DecodedMint {
  mintAuthority: string | null;
  /** u64 as a decimal string. */
  supply: string;
  decimals: number;
  isInitialized: boolean;
  freezeAuthority: string | null;
  /** Bytes after the 82-byte base layout (Token-2022 padding, account type and extensions); 0 for a plain mint. */
  extensionBytes: number;
}

export type TokenAccountState = "uninitialized" | "initialized" | "frozen";

export interface DecodedTokenAccount {
  mint: string;
  owner: string;
  /** u64 as a decimal string. */
  amount: string;
  delegate: string | null;
  state: TokenAccountState;
  /** Rent-exempt reserve of a wrapped SOL account (u64 decimal string), null for other accounts. */
  isNative: string | null;
  delegatedAmount: string;
  closeAuthority: string | null;
  /** Bytes after the 165-byte base layout (Token-2022 account type and extensions); 0 for a plain account. */
  extensionBytes: number;
}

const STATES: readonly TokenAccountState[] = ["uninitialized", "initialized", "frozen"];

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function pubkeyAt(data: Uint8Array, offset: number): string {
  return base58Encode(data.subarray(offset, offset + 32));
}

function u64At(data: Uint8Array, offset: number): string {
  return view(data).getBigUint64(offset, true).toString();
}

/** COption tag: 0 None, 1 Some; anything else is not a valid layout. */
function tagAt(data: Uint8Array, offset: number): 0 | 1 | null {
  const tag = view(data).getUint32(offset, true);
  return tag === 0 || tag === 1 ? tag : null;
}

/** Undefined means the COption tag is invalid. */
function optionPubkeyAt(data: Uint8Array, offset: number): string | null | undefined {
  const tag = tagAt(data, offset);
  if (tag === null) return undefined;
  return tag === 1 ? pubkeyAt(data, offset + 4) : null;
}

/**
 * Decodes an SPL Token mint. Accepts the plain 82-byte layout, or a Token-2022 mint with extensions
 * (longer than 165 bytes with AccountType Mint at offset 165). Returns null when the bytes do not fit.
 */
export function decodeMint(data: Uint8Array): DecodedMint | null {
  const extended = data.length > ACCOUNT_TYPE_OFFSET && data[ACCOUNT_TYPE_OFFSET] === ACCOUNT_TYPE_MINT;
  if (data.length !== MINT_SIZE && !extended) return null;
  const mintAuthority = optionPubkeyAt(data, 0);
  const freezeAuthority = optionPubkeyAt(data, 46);
  const initialized = data[45];
  if (mintAuthority === undefined || freezeAuthority === undefined || (initialized !== 0 && initialized !== 1)) return null;
  return {
    mintAuthority,
    supply: u64At(data, 36),
    decimals: data[44] ?? 0,
    isInitialized: initialized === 1,
    freezeAuthority,
    extensionBytes: data.length - MINT_SIZE,
  };
}

/**
 * Decodes an SPL Token account. Accepts the plain 165-byte layout, or a Token-2022 account with
 * extensions (AccountType Account at offset 165). Returns null when the bytes do not fit.
 */
export function decodeTokenAccount(data: Uint8Array): DecodedTokenAccount | null {
  const extended = data.length > ACCOUNT_TYPE_OFFSET && data[ACCOUNT_TYPE_OFFSET] === ACCOUNT_TYPE_ACCOUNT;
  if (data.length !== TOKEN_ACCOUNT_SIZE && !extended) return null;
  const delegate = optionPubkeyAt(data, 72);
  const state = STATES[data[108] ?? 255];
  const nativeTag = tagAt(data, 109);
  const closeAuthority = optionPubkeyAt(data, 129);
  if (delegate === undefined || state === undefined || nativeTag === null || closeAuthority === undefined) return null;
  return {
    mint: pubkeyAt(data, 0),
    owner: pubkeyAt(data, 32),
    amount: u64At(data, 64),
    delegate,
    state,
    isNative: nativeTag === 1 ? u64At(data, 113) : null,
    delegatedAmount: u64At(data, 121),
    closeAuthority,
    extensionBytes: data.length - TOKEN_ACCOUNT_SIZE,
  };
}
