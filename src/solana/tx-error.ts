/**
 * Parses the JSON form of a `TransactionError` as returned by the RPC
 * (`meta.err` of `getTransaction`, `err` of `simulateTransaction`) into a
 * short, human-readable description.
 */

export interface ParsedTxError {
  kind: string;
  instructionIndex?: number;
  customCode?: number;
  instructionError?: string;
  text: string;
}

// Source: solana-transaction-error 4.1.0 (tag transaction-error@v4.1.0), `impl Display for TransactionError`
// https://raw.githubusercontent.com/anza-xyz/solana-sdk/transaction-error%40v4.1.0/transaction-error/src/lib.rs
// Variants with data (InstructionError, DuplicateInstruction, InsufficientFundsForRent,
// ProgramExecutionTemporarilyRestricted) are formatted in code below.
const TRANSACTION_ERROR_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["AccountInUse", "Account in use"],
  ["AccountLoadedTwice", "Account loaded twice"],
  ["AccountNotFound", "Attempt to debit an account but found no record of a prior credit."],
  ["ProgramAccountNotFound", "Attempt to load a program that does not exist"],
  ["InsufficientFundsForFee", "Insufficient funds for fee"],
  ["InvalidAccountForFee", "This account may not be used to pay transaction fees"],
  ["AlreadyProcessed", "This transaction has already been processed"],
  ["BlockhashNotFound", "Blockhash not found"],
  ["CallChainTooDeep", "Loader call chain is too deep"],
  ["MissingSignatureForFee", "Transaction requires a fee but has no signature present"],
  ["InvalidAccountIndex", "Transaction contains an invalid account reference"],
  ["SignatureFailure", "Transaction did not pass signature verification"],
  ["InvalidProgramForExecution", "This program may not be used for executing instructions"],
  ["SanitizeFailure", "Transaction failed to sanitize accounts offsets correctly"],
  ["ClusterMaintenance", "Transactions are currently disabled due to cluster maintenance"],
  ["AccountBorrowOutstanding", "Transaction processing left an account with an outstanding borrowed reference"],
  ["WouldExceedMaxBlockCostLimit", "Transaction would exceed max Block Cost Limit"],
  ["UnsupportedVersion", "Transaction version is unsupported"],
  ["InvalidWritableAccount", "Transaction loads a writable account that cannot be written"],
  ["WouldExceedMaxAccountCostLimit", "Transaction would exceed max account limit within the block"],
  ["WouldExceedAccountDataBlockLimit", "Transaction would exceed account data limit within the block"],
  ["TooManyAccountLocks", "Transaction locked too many accounts"],
  ["AddressLookupTableNotFound", "Transaction loads an address table account that doesn't exist"],
  ["InvalidAddressLookupTableOwner", "Transaction loads an address table account with an invalid owner"],
  ["InvalidAddressLookupTableData", "Transaction loads an address table account with invalid data"],
  ["InvalidAddressLookupTableIndex", "Transaction address table lookup uses an invalid index"],
  ["InvalidRentPayingAccount", "Transaction leaves an account with a lower balance than rent-exempt minimum"],
  ["WouldExceedMaxVoteCostLimit", "Transaction would exceed max Vote Cost Limit"],
  ["WouldExceedAccountDataTotalLimit", "Transaction would exceed total account data limit"],
  ["MaxLoadedAccountsDataSizeExceeded", "Transaction exceeded max loaded accounts data size cap"],
  ["InvalidLoadedAccountsDataSizeLimit", "LoadedAccountsDataSizeLimit set for transaction must be greater than 0."],
  ["ResanitizationNeeded", "ResanitizationNeeded"],
  ["UnbalancedTransaction", "Sum of account balances before and after transaction do not match"],
  ["ProgramCacheHitMaxLimit", "Program cache hit max limit"],
  ["CommitCancelled", "CommitCancelled"],
  ["BailOut", "BailOut"],
]);

// Source: solana-instruction-error 3.1.0 (tag instruction-error@v3.1.0), `impl Display for InstructionError`
// https://raw.githubusercontent.com/anza-xyz/solana-sdk/instruction-error%40v3.1.0/instruction-error/src/lib.rs
// `Custom(u32)` is formatted in code below.
const INSTRUCTION_ERROR_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["GenericError", "generic instruction error"],
  ["InvalidArgument", "invalid program argument"],
  ["InvalidInstructionData", "invalid instruction data"],
  ["InvalidAccountData", "invalid account data for instruction"],
  ["AccountDataTooSmall", "account data too small for instruction"],
  ["InsufficientFunds", "insufficient funds for instruction"],
  ["IncorrectProgramId", "incorrect program id for instruction"],
  ["MissingRequiredSignature", "missing required signature for instruction"],
  ["AccountAlreadyInitialized", "instruction requires an uninitialized account"],
  ["UninitializedAccount", "instruction requires an initialized account"],
  ["UnbalancedInstruction", "sum of account balances before and after instruction do not match"],
  ["ModifiedProgramId", "instruction illegally modified the program id of an account"],
  ["ExternalAccountLamportSpend", "instruction spent from the balance of an account it does not own"],
  ["ExternalAccountDataModified", "instruction modified data of an account it does not own"],
  ["ReadonlyLamportChange", "instruction changed the balance of a read-only account"],
  ["ReadonlyDataModified", "instruction modified data of a read-only account"],
  ["DuplicateAccountIndex", "instruction contains duplicate accounts"],
  ["ExecutableModified", "instruction changed executable bit of an account"],
  ["RentEpochModified", "instruction modified rent epoch of an account"],
  ["NotEnoughAccountKeys", "insufficient account keys for instruction"],
  ["AccountDataSizeChanged", "program other than the account's owner changed the size of the account data"],
  ["AccountNotExecutable", "instruction expected an executable account"],
  ["AccountBorrowFailed", "instruction tries to borrow reference for an account which is already borrowed"],
  ["AccountBorrowOutstanding", "instruction left account with an outstanding borrowed reference"],
  ["DuplicateAccountOutOfSync", "instruction modifications of multiply-passed account differ"],
  ["InvalidError", "program returned invalid error code"],
  ["ExecutableDataModified", "instruction changed executable accounts data"],
  ["ExecutableLamportChange", "instruction changed the balance of an executable account"],
  ["ExecutableAccountNotRentExempt", "executable accounts must be rent exempt"],
  ["UnsupportedProgramId", "Unsupported program id"],
  ["CallDepth", "Cross-program invocation call depth too deep"],
  ["MissingAccount", "An account required by the instruction is missing"],
  ["ReentrancyNotAllowed", "Cross-program invocation reentrancy not allowed for this instruction"],
  ["MaxSeedLengthExceeded", "Length of the seed is too long for address generation"],
  ["InvalidSeeds", "Provided seeds do not result in a valid address"],
  ["InvalidRealloc", "Failed to reallocate account data"],
  ["ComputationalBudgetExceeded", "Computational budget exceeded"],
  ["PrivilegeEscalation", "Cross-program invocation with unauthorized signer or writable account"],
  ["ProgramEnvironmentSetupFailure", "Failed to create program execution environment"],
  ["ProgramFailedToComplete", "Program failed to complete"],
  ["ProgramFailedToCompile", "Program failed to compile"],
  ["Immutable", "Account is immutable"],
  ["IncorrectAuthority", "Incorrect authority provided"],
  ["BorshIoError", "Failed to serialize or deserialize account data"],
  ["AccountNotRentExempt", "An account does not have enough lamports to be rent-exempt"],
  ["InvalidAccountOwner", "Invalid account owner"],
  ["ArithmeticOverflow", "Program arithmetic overflowed"],
  ["UnsupportedSysvar", "Unsupported sysvar"],
  ["IllegalOwner", "Provided owner is not allowed"],
  ["MaxAccountsDataAllocationsExceeded", "Accounts data allocations exceeded the maximum allowed per transaction"],
  ["MaxAccountsExceeded", "Max accounts exceeded"],
  ["MaxInstructionTraceLengthExceeded", "Max instruction trace length exceeded"],
  ["BuiltinProgramsMustConsumeComputeUnits", "Builtin programs must consume compute units"],
  ["BailOut", "Block production bailed out"],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function detail(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Single-key object -> [key, value]; anything else -> null. */
function singleEntry(value: unknown): [string, unknown] | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const key = keys[0] as string;
  return [key, value[key]];
}

function parseInstructionError(index: number, inner: unknown): ParsedTxError {
  const prefix = `Instruction ${index} failed`;
  if (typeof inner === "string") {
    const message = INSTRUCTION_ERROR_MESSAGES.get(inner) ?? inner;
    return { kind: "InstructionError", instructionIndex: index, instructionError: inner, text: `${prefix}: ${message}` };
  }
  const entry = singleEntry(inner);
  if (entry !== null) {
    const [name, value] = entry;
    if (name === "Custom" && isIndex(value)) {
      return {
        kind: "InstructionError",
        instructionIndex: index,
        instructionError: "Custom",
        customCode: value,
        text: `${prefix}: custom program error ${value} (0x${value.toString(16)})`,
      };
    }
    const message = INSTRUCTION_ERROR_MESSAGES.get(name) ?? name;
    const extra = value === null || value === undefined || value === "" ? "" : ` (${detail(value)})`;
    return { kind: "InstructionError", instructionIndex: index, instructionError: name, text: `${prefix}: ${message}${extra}` };
  }
  return { kind: "InstructionError", instructionIndex: index, text: `${prefix}: ${detail(inner)}` };
}

export function parseTransactionError(err: unknown): ParsedTxError | null {
  if (err === null || err === undefined) return null;

  if (typeof err === "string") {
    const message = TRANSACTION_ERROR_MESSAGES.get(err);
    return { kind: err, text: message ?? `Transaction failed: ${err}` };
  }

  const entry = singleEntry(err);
  if (entry === null) return { kind: "Unknown", text: `Transaction failed: ${detail(err)}` };
  const [kind, value] = entry;

  if (kind === "InstructionError" && Array.isArray(value) && value.length === 2 && isIndex(value[0])) {
    return parseInstructionError(value[0], value[1]);
  }
  if (kind === "DuplicateInstruction" && isIndex(value)) {
    return {
      kind,
      instructionIndex: value,
      text: `Transaction contains a duplicate instruction (${value}) that is not allowed`,
    };
  }
  if (isRecord(value) && isIndex(value["account_index"])) {
    const accountIndex = value["account_index"];
    if (kind === "InsufficientFundsForRent") {
      return { kind, text: `Transaction results in an account (${accountIndex}) with insufficient funds for rent` };
    }
    if (kind === "ProgramExecutionTemporarilyRestricted") {
      return {
        kind,
        text: `Execution of the program referenced by account at index ${accountIndex} is temporarily restricted.`,
      };
    }
  }

  const message = TRANSACTION_ERROR_MESSAGES.get(kind);
  return { kind, text: message !== undefined ? `${message} (${detail(value)})` : `Transaction failed: ${kind} (${detail(value)})` };
}
