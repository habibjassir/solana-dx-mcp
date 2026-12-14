/**
 * Known Solana programs and their custom error tables.
 *
 * Every table below is generated from the upstream source at a pinned
 * version (URL above each table). Messages are the upstream `#[error(...)]`
 * text where the enum has one, otherwise the variant's doc comment.
 */

import { ANCHOR_ERRORS } from "../anchor/anchor-errors.ts";

export interface KnownProgramError {
  source: "idl" | "anchor" | "system" | "spl-token" | "spl-token-2022" | "associated-token" | "compute-budget";
  name: string;
  message: string;
}

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

// Addresses:
// - native programs and sysvars: solana-sdk-ids 3.1.0 (tag sdk-ids@v3.1.0)
//   https://raw.githubusercontent.com/anza-xyz/solana-sdk/sdk-ids%40v3.1.0/sdk-ids/src/lib.rs
// - Token: spl-token-interface 3.0.0
//   https://raw.githubusercontent.com/solana-program/token/interface%40v3.0.0/interface/src/lib.rs
// - Token-2022: spl-token-2022-interface 4.0.0
//   https://raw.githubusercontent.com/solana-program/token-2022/interface%40v4.0.0/interface/src/lib.rs
// - Associated Token: spl-associated-token-account-interface 3.0.0
//   https://raw.githubusercontent.com/solana-program/associated-token-account/interface%40v3.0.0/interface/src/lib.rs
// - Memo: spl-memo-interface 2.1.0 (modules v1, v3 and v4)
//   https://raw.githubusercontent.com/solana-program/memo/interface%40v2.1.0/interface/src/lib.rs
export const KNOWN_PROGRAMS: ReadonlyMap<string, string> = new Map([
  [SYSTEM_PROGRAM_ID, "System Program"],
  [TOKEN_PROGRAM_ID, "Token Program"],
  [TOKEN_2022_PROGRAM_ID, "Token-2022 Program"],
  [ASSOCIATED_TOKEN_PROGRAM_ID, "Associated Token Program"],
  [COMPUTE_BUDGET_PROGRAM_ID, "Compute Budget Program"],
  ["Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", "Memo Program (v1)"],
  ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo Program"],
  ["Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH", "Memo Program (v4)"],
  ["BPFLoaderUpgradeab1e11111111111111111111111", "BPF Loader Upgradeable"],
  ["BPFLoader2111111111111111111111111111111111", "BPF Loader"],
  ["BPFLoader1111111111111111111111111111111111", "BPF Loader (deprecated)"],
  ["LoaderV411111111111111111111111111111111111", "Loader v4"],
  ["NativeLoader1111111111111111111111111111111", "Native Loader"],
  ["AddressLookupTab1e1111111111111111111111111", "Address Lookup Table Program"],
  ["Vote111111111111111111111111111111111111111", "Vote Program"],
  ["Stake11111111111111111111111111111111111111", "Stake Program"],
  ["StakeConfig11111111111111111111111111111111", "Stake Config (deprecated)"],
  ["Config1111111111111111111111111111111111111", "Config Program"],
  ["Feature111111111111111111111111111111111111", "Feature Program"],
  ["Ed25519SigVerify111111111111111111111111111", "Ed25519 Program"],
  ["KeccakSecp256k11111111111111111111111111111", "Secp256k1 Program"],
  ["Secp256r1SigVerify1111111111111111111111111", "Secp256r1 Program"],
  ["ZkE1Gama1Proof11111111111111111111111111111", "ZK ElGamal Proof Program"],
  ["1nc1nerator11111111111111111111111111111111", "Incinerator"],
  ["Sysvar1111111111111111111111111111111111111", "Sysvar Owner"],
  ["SysvarC1ock11111111111111111111111111111111", "Clock Sysvar"],
  ["SysvarEpochRewards1111111111111111111111111", "Epoch Rewards Sysvar"],
  ["SysvarEpochSchedu1e111111111111111111111111", "Epoch Schedule Sysvar"],
  ["SysvarFees111111111111111111111111111111111", "Fees Sysvar"],
  ["Sysvar1nstructions1111111111111111111111111", "Instructions Sysvar"],
  ["SysvarLastRestartS1ot1111111111111111111111", "Last Restart Slot Sysvar"],
  ["SysvarRecentB1ockHashes11111111111111111111", "Recent Blockhashes Sysvar"],
  ["SysvarRent111111111111111111111111111111111", "Rent Sysvar"],
  ["SysvarRewards111111111111111111111111111111", "Rewards Sysvar"],
  ["SysvarS1otHashes111111111111111111111111111", "Slot Hashes Sysvar"],
  ["SysvarS1otHistory11111111111111111111111111", "Slot History Sysvar"],
  ["SysvarStakeHistory1111111111111111111111111", "Stake History Sysvar"],
]);

type ErrorRow = readonly [number, string, string];

// Source: solana-system-interface 3.3.0 (tag system-interface@v3.3.0), enum SystemError (doc comments)
// https://raw.githubusercontent.com/anza-xyz/solana-sdk/system-interface%40v3.3.0/system-interface/src/error.rs
const SYSTEM_ERROR_ROWS: readonly ErrorRow[] = [
  [0, "AccountAlreadyInUse", "An account with the same address already exists."],
  [1, "ResultWithNegativeLamports", "Account does not have enough SOL to perform the operation."],
  [2, "InvalidProgramId", "Cannot assign account to this program id."],
  [3, "InvalidAccountDataLength", "Cannot allocate account data of this length."],
  [4, "MaxSeedLengthExceeded", "Length of requested seed is too long."],
  [5, "AddressWithSeedMismatch", "Provided address does not match addressed derived from seed."],
  [6, "NonceNoRecentBlockhashes", "Advancing stored nonce requires a populated RecentBlockhashes sysvar."],
  [7, "NonceBlockhashNotExpired", "Stored nonce is still in recent_blockhashes."],
  [8, "NonceUnexpectedBlockhashValue", "Specified nonce does not match stored nonce."],
];

// Source: spl-token-interface 3.0.0 (tag interface@v3.0.0), enum TokenError
// https://raw.githubusercontent.com/solana-program/token/interface%40v3.0.0/interface/src/error.rs
const TOKEN_ERROR_ROWS: readonly ErrorRow[] = [
  [0, "NotRentExempt", "Lamport balance below rent-exempt threshold"],
  [1, "InsufficientFunds", "Insufficient funds"],
  [2, "InvalidMint", "Invalid Mint"],
  [3, "MintMismatch", "Account not associated with this Mint"],
  [4, "OwnerMismatch", "Owner does not match"],
  [5, "FixedSupply", "Fixed supply"],
  [6, "AlreadyInUse", "Already in use"],
  [7, "InvalidNumberOfProvidedSigners", "Invalid number of provided signers"],
  [8, "InvalidNumberOfRequiredSigners", "Invalid number of required signers"],
  [9, "UninitializedState", "State is uninitialized"],
  [10, "NativeNotSupported", "Instruction does not support native tokens"],
  [11, "NonNativeHasBalance", "Non-native account can only be closed if its balance is zero"],
  [12, "InvalidInstruction", "Invalid instruction"],
  [13, "InvalidState", "State is invalid for requested operation"],
  [14, "Overflow", "Operation overflowed"],
  [15, "AuthorityTypeNotSupported", "Account does not support specified authority type"],
  [16, "MintCannotFreeze", "This token mint cannot freeze accounts"],
  [17, "AccountFrozen", "Account is frozen"],
  [18, "MintDecimalsMismatch", "The provided decimals value different from the Mint decimals"],
  [19, "NonNativeNotSupported", "Instruction does not support non-native tokens"],
];

// Source: spl-token-2022-interface 4.0.0 (tag interface@v4.0.0), enum TokenError
// https://raw.githubusercontent.com/solana-program/token-2022/interface%40v4.0.0/interface/src/error.rs
// (multi-line messages have their whitespace collapsed to single spaces)
const TOKEN_2022_ERROR_ROWS: readonly ErrorRow[] = [
  [0, "NotRentExempt", "Lamport balance below rent-exempt threshold"],
  [1, "InsufficientFunds", "Insufficient funds"],
  [2, "InvalidMint", "Invalid Mint"],
  [3, "MintMismatch", "Account not associated with this Mint"],
  [4, "OwnerMismatch", "Owner does not match"],
  [5, "FixedSupply", "Fixed supply"],
  [6, "AlreadyInUse", "Already in use"],
  [7, "InvalidNumberOfProvidedSigners", "Invalid number of provided signers"],
  [8, "InvalidNumberOfRequiredSigners", "Invalid number of required signers"],
  [9, "UninitializedState", "State is uninitialized"],
  [10, "NativeNotSupported", "Instruction does not support native tokens"],
  [11, "NonNativeHasBalance", "Non-native account can only be closed if its balance is zero"],
  [12, "InvalidInstruction", "Invalid instruction"],
  [13, "InvalidState", "State is invalid for requested operation"],
  [14, "Overflow", "Operation overflowed"],
  [15, "AuthorityTypeNotSupported", "Account does not support specified authority type"],
  [16, "MintCannotFreeze", "This token mint cannot freeze accounts"],
  [17, "AccountFrozen", "Account is frozen"],
  [18, "MintDecimalsMismatch", "The provided decimals value different from the Mint decimals"],
  [19, "NonNativeNotSupported", "Instruction does not support non-native tokens"],
  [20, "ExtensionTypeMismatch", "Extension type does not match already existing extensions"],
  [21, "ExtensionBaseMismatch", "Extension does not match the base type provided"],
  [22, "ExtensionAlreadyInitialized", "Extension already initialized on this account"],
  [23, "ConfidentialTransferAccountHasBalance", "An account can only be closed if its confidential balance is zero"],
  [24, "ConfidentialTransferAccountNotApproved", "Account not approved for confidential transfers"],
  [25, "ConfidentialTransferDepositsAndTransfersDisabled", "Account not accepting deposits or transfers"],
  [26, "ConfidentialTransferElGamalPubkeyMismatch", "ElGamal public key mismatch"],
  [27, "ConfidentialTransferBalanceMismatch", "Balance mismatch"],
  [28, "MintHasSupply", "Mint has non-zero supply. Burn all tokens before closing the mint"],
  [29, "NoAuthorityExists", "No authority exists to perform the desired operation"],
  [30, "TransferFeeExceedsMaximum", "Transfer fee exceeds maximum of 10,000 basis points"],
  [31, "MintRequiredForTransfer", "Mint required for this account to transfer tokens, use `transfer_checked` or `transfer_checked_with_fee`"],
  [32, "FeeMismatch", "Calculated fee does not match expected fee"],
  [33, "FeeParametersMismatch", "Fee parameters associated with zero-knowledge proofs do not match fee parameters in mint"],
  [34, "ImmutableOwner", "The owner authority cannot be changed"],
  [35, "AccountHasWithheldTransferFees", "An account can only be closed if its withheld fee balance is zero, harvest fees to the mint and try again"],
  [36, "NoMemo", "No memo in previous instruction; required for recipient to receive a transfer"],
  [37, "NonTransferable", "Transfer is disabled for this mint"],
  [38, "NonTransferableNeedsImmutableOwnership", "Non-transferable tokens can't be minted to an account without immutable ownership"],
  [39, "MaximumPendingBalanceCreditCounterExceeded", "The total number of `Deposit` and `Transfer` instructions to an account cannot exceed the associated `maximum_pending_balance_credit_counter`"],
  [40, "MaximumDepositAmountExceeded", "Deposit amount exceeds maximum limit"],
  [41, "CpiGuardSettingsLocked", "CPI Guard cannot be enabled or disabled in CPI"],
  [42, "CpiGuardTransferBlocked", "CPI Guard is enabled, and a program attempted to transfer user funds via CPI without using a delegate"],
  [43, "CpiGuardBurnBlocked", "CPI Guard is enabled, and a program attempted to burn user funds via CPI without using a delegate"],
  [44, "CpiGuardCloseAccountBlocked", "CPI Guard is enabled, and a program attempted to close an account via CPI without returning lamports to owner"],
  [45, "CpiGuardApproveBlocked", "CPI Guard is enabled, and a program attempted to approve a delegate via CPI"],
  [46, "CpiGuardSetAuthorityBlocked", "CPI Guard is enabled, and a program attempted to add or replace an authority via CPI"],
  [47, "CpiGuardOwnerChangeBlocked", "Account ownership cannot be changed while CPI Guard is enabled"],
  [48, "ExtensionNotFound", "Extension not found in account data"],
  [49, "NonConfidentialTransfersDisabled", "Non-confidential transfers disabled"],
  [50, "ConfidentialTransferFeeAccountHasWithheldFee", "An account can only be closed if the confidential withheld fee is zero"],
  [51, "InvalidExtensionCombination", "A mint or an account is initialized to an invalid combination of extensions"],
  [52, "InvalidLengthForAlloc", "Extension allocation with overwrite must use the same length"],
  [53, "AccountDecryption", "Failed to decrypt a confidential transfer account"],
  [54, "ProofGeneration", "Failed to generate proof"],
  [55, "InvalidProofInstructionOffset", "An invalid proof instruction offset was provided"],
  [56, "HarvestToMintDisabled", "Harvest of withheld tokens to mint is disabled"],
  [57, "SplitProofContextStateAccountsNotSupported", "Split proof context state accounts not supported for instruction"],
  [58, "NotEnoughProofContextStateAccounts", "Not enough proof context state accounts provided"],
  [59, "MalformedCiphertext", "Ciphertext is malformed"],
  [60, "CiphertextArithmeticFailed", "Ciphertext arithmetic failed"],
  [61, "PedersenCommitmentMismatch", "Pedersen commitment mismatch"],
  [62, "RangeProofLengthMismatch", "Range proof length mismatch"],
  [63, "IllegalBitLength", "Illegal transfer amount bit length"],
  [64, "FeeCalculation", "Fee calculation failed"],
  [65, "IllegalMintBurnConversion", "Withdraw / Deposit not allowed for confidential-mint-burn"],
  [66, "InvalidScale", "Invalid scale for scaled ui amount"],
  [67, "MintPaused", "Transferring, minting, and burning is paused on this mint"],
  [68, "PendingBalanceNonZero", "Key rotation attempted while pending balance is not zero"],
];

// Source: spl-associated-token-account-interface 3.0.0 (tag interface@v3.0.0), enum AssociatedTokenAccountError
// https://raw.githubusercontent.com/solana-program/associated-token-account/interface%40v3.0.0/interface/src/error.rs
const ASSOCIATED_TOKEN_ERROR_ROWS: readonly ErrorRow[] = [
  [0, "InvalidOwner", "Associated token account owner does not match address derivation"],
];

// Compute Budget defines no custom error enum (checked against
// https://raw.githubusercontent.com/anza-xyz/solana-sdk/master/compute-budget-interface/src/lib.rs);
// it fails with built-in InstructionError variants instead, so it has no table here.

function toTable(rows: readonly ErrorRow[]): ReadonlyMap<number, { name: string; message: string }> {
  return new Map(rows.map(([code, name, message]) => [code, { name, message }]));
}

export const SYSTEM_ERRORS = toTable(SYSTEM_ERROR_ROWS);
export const TOKEN_ERRORS = toTable(TOKEN_ERROR_ROWS);
export const TOKEN_2022_ERRORS = toTable(TOKEN_2022_ERROR_ROWS);
export const ASSOCIATED_TOKEN_ERRORS = toTable(ASSOCIATED_TOKEN_ERROR_ROWS);

const NATIVE_TABLES: ReadonlyMap<
  string,
  { source: KnownProgramError["source"]; table: ReadonlyMap<number, { name: string; message: string }> }
> = new Map([
  [SYSTEM_PROGRAM_ID, { source: "system", table: SYSTEM_ERRORS }],
  [TOKEN_PROGRAM_ID, { source: "spl-token", table: TOKEN_ERRORS }],
  [TOKEN_2022_PROGRAM_ID, { source: "spl-token-2022", table: TOKEN_2022_ERRORS }],
  [ASSOCIATED_TOKEN_PROGRAM_ID, { source: "associated-token", table: ASSOCIATED_TOKEN_ERRORS }],
] as const);

/**
 * Explains a `Custom(code)` instruction error returned by `programId`.
 *
 * Order: the program's IDL errors (when given) -> Anchor framework errors
 * (when the program is an Anchor program, i.e. `idlErrors` is given, or when
 * the program is not a known native program and the code is below 6000) ->
 * the native program's own table. Returns null when nothing matches.
 */
export function explainCustomError(
  programId: string,
  code: number,
  idlErrors?: readonly { code: number; name: string; msg?: string }[],
): KnownProgramError | null {
  if (!Number.isInteger(code) || code < 0) return null;

  if (idlErrors !== undefined) {
    const fromIdl = idlErrors.find((e) => e.code === code);
    if (fromIdl !== undefined) {
      return { source: "idl", name: fromIdl.name, message: fromIdl.msg ?? fromIdl.name };
    }
  }

  const isKnownProgram = KNOWN_PROGRAMS.has(programId);
  if (idlErrors !== undefined || (!isKnownProgram && code < 6000)) {
    const anchor = ANCHOR_ERRORS.get(code);
    if (anchor !== undefined) return { source: "anchor", name: anchor.name, message: anchor.message };
  }

  const native = NATIVE_TABLES.get(programId);
  const entry = native?.table.get(code);
  if (native !== undefined && entry !== undefined) {
    return { source: native.source, name: entry.name, message: entry.message };
  }
  return null;
}
