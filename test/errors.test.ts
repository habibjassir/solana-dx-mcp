import { test } from "node:test";
import assert from "node:assert/strict";
import { ANCHOR_ERRORS, ANCHOR_VERSION_SOURCE } from "../src/anchor/anchor-errors.ts";
import {
  ASSOCIATED_TOKEN_ERRORS,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  explainCustomError,
  KNOWN_PROGRAMS,
  SYSTEM_ERRORS,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_ERRORS,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_ERRORS,
  TOKEN_PROGRAM_ID,
} from "../src/solana/program-errors.ts";
import { parseTransactionError } from "../src/solana/tx-error.ts";

const UNKNOWN_PROGRAM = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";

// --- Anchor table (spot checks against anchor-lang 1.0.2 lang/src/error.rs) ---

test("ANCHOR_VERSION_SOURCE names version 1.0.2 and the error.rs URL", () => {
  assert.match(ANCHOR_VERSION_SOURCE, /1\.0\.2/);
  assert.match(ANCHOR_VERSION_SOURCE, /https:\/\/raw\.githubusercontent\.com\/solana-foundation\/anchor\/v1\.0\.2\/lang\/src\/error\.rs/);
});

test("ANCHOR_ERRORS spot checks", () => {
  assert.deepEqual(ANCHOR_ERRORS.get(100), { name: "InstructionMissing", message: "Instruction discriminator not provided" });
  assert.deepEqual(ANCHOR_ERRORS.get(1500), { name: "EventInstructionStub", message: "The program was compiled without `event-cpi` feature" });
  assert.deepEqual(ANCHOR_ERRORS.get(2000), { name: "ConstraintMut", message: "A mut constraint was violated" });
  assert.deepEqual(ANCHOR_ERRORS.get(2006), { name: "ConstraintSeeds", message: "A seeds constraint was violated" });
  assert.deepEqual(ANCHOR_ERRORS.get(2500), { name: "RequireViolated", message: "A require expression was violated" });
  assert.deepEqual(ANCHOR_ERRORS.get(3007), {
    name: "AccountOwnedByWrongProgram",
    message: "The given account is owned by a different program than expected",
  });
  assert.deepEqual(ANCHOR_ERRORS.get(3012), {
    name: "AccountNotInitialized",
    message: "The program expected this account to be already initialized",
  });
  assert.deepEqual(ANCHOR_ERRORS.get(4102), { name: "InvalidNumericConversion", message: "Error during numeric conversion" });
  assert.deepEqual(ANCHOR_ERRORS.get(5000), {
    name: "Deprecated",
    message: "The API being used is deprecated and should no longer be used",
  });
  assert.equal(ANCHOR_ERRORS.size, 77);
  assert.equal(ANCHOR_ERRORS.has(1000), false); // legacy IDL instruction errors were removed in 1.0
  assert.equal(ANCHOR_ERRORS.has(6000), false);
});

test("ANCHOR_ERRORS has no duplicate names and only codes below 6000", () => {
  const names = [...ANCHOR_ERRORS.values()].map((e) => e.name);
  assert.equal(new Set(names).size, names.length);
  for (const [code, entry] of ANCHOR_ERRORS) {
    assert.ok(code >= 100 && code < 6000, `code ${code}`);
    assert.ok(entry.message.length > 0);
  }
});

// --- Native tables ---

test("System, Token, Token-2022 and Associated Token tables spot checks", () => {
  assert.equal(SYSTEM_ERRORS.get(0)?.name, "AccountAlreadyInUse");
  assert.equal(SYSTEM_ERRORS.get(1)?.name, "ResultWithNegativeLamports");
  assert.equal(SYSTEM_ERRORS.get(8)?.name, "NonceUnexpectedBlockhashValue");
  assert.equal(SYSTEM_ERRORS.size, 9);

  assert.deepEqual(TOKEN_ERRORS.get(1), { name: "InsufficientFunds", message: "Insufficient funds" });
  assert.equal(TOKEN_ERRORS.get(0)?.name, "NotRentExempt");
  assert.equal(TOKEN_ERRORS.get(17)?.name, "AccountFrozen");
  assert.equal(TOKEN_ERRORS.get(19)?.name, "NonNativeNotSupported");
  assert.equal(TOKEN_ERRORS.size, 20);

  for (let code = 0; code < 20; code++) {
    assert.equal(TOKEN_2022_ERRORS.get(code)?.name, TOKEN_ERRORS.get(code)?.name, `Token-2022 code ${code}`);
  }
  assert.equal(TOKEN_2022_ERRORS.get(20)?.name, "ExtensionTypeMismatch");
  assert.equal(TOKEN_2022_ERRORS.get(36)?.name, "NoMemo");
  assert.equal(TOKEN_2022_ERRORS.get(37)?.name, "NonTransferable");
  assert.equal(TOKEN_2022_ERRORS.get(68)?.name, "PendingBalanceNonZero");
  assert.equal(TOKEN_2022_ERRORS.size, 69);

  assert.deepEqual(ASSOCIATED_TOKEN_ERRORS.get(0), {
    name: "InvalidOwner",
    message: "Associated token account owner does not match address derivation",
  });
  assert.equal(ASSOCIATED_TOKEN_ERRORS.size, 1);
});

test("tables have contiguous codes from 0", () => {
  for (const table of [SYSTEM_ERRORS, TOKEN_ERRORS, TOKEN_2022_ERRORS, ASSOCIATED_TOKEN_ERRORS]) {
    assert.deepEqual([...table.keys()], [...Array(table.size).keys()]);
  }
});

test("KNOWN_PROGRAMS has friendly names for core programs", () => {
  assert.equal(KNOWN_PROGRAMS.get(SYSTEM_PROGRAM_ID), "System Program");
  assert.equal(KNOWN_PROGRAMS.get(TOKEN_PROGRAM_ID), "Token Program");
  assert.equal(KNOWN_PROGRAMS.get(TOKEN_2022_PROGRAM_ID), "Token-2022 Program");
  assert.equal(KNOWN_PROGRAMS.get(ASSOCIATED_TOKEN_PROGRAM_ID), "Associated Token Program");
  assert.equal(KNOWN_PROGRAMS.get(COMPUTE_BUDGET_PROGRAM_ID), "Compute Budget Program");
  assert.ok(KNOWN_PROGRAMS.has("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"));
  assert.ok(KNOWN_PROGRAMS.has("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"));
  assert.ok(KNOWN_PROGRAMS.has("BPFLoaderUpgradeab1e11111111111111111111111"));
  assert.ok(KNOWN_PROGRAMS.has("AddressLookupTab1e1111111111111111111111111"));
  assert.ok(KNOWN_PROGRAMS.has("SysvarRent111111111111111111111111111111111"));
  assert.equal(KNOWN_PROGRAMS.has(UNKNOWN_PROGRAM), false);
});

// --- explainCustomError ---

const IDL_ERRORS = [
  { code: 6000, name: "Unauthorized", msg: "You are not allowed" },
  { code: 6001, name: "NoMessage" },
  { code: 2000, name: "Shadow", msg: "IDL wins over Anchor" },
];

test("explainCustomError: IDL errors first", () => {
  assert.deepEqual(explainCustomError(UNKNOWN_PROGRAM, 6000, IDL_ERRORS), {
    source: "idl",
    name: "Unauthorized",
    message: "You are not allowed",
  });
  assert.deepEqual(explainCustomError(UNKNOWN_PROGRAM, 6001, IDL_ERRORS), {
    source: "idl",
    name: "NoMessage",
    message: "NoMessage",
  });
  // IDL beats Anchor when both define the code.
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 2000, IDL_ERRORS)?.source, "idl");
});

test("explainCustomError: Anchor framework errors", () => {
  assert.deepEqual(explainCustomError(UNKNOWN_PROGRAM, 3012, IDL_ERRORS), {
    source: "anchor",
    name: "AccountNotInitialized",
    message: "The program expected this account to be already initialized",
  });
  // Unknown program without IDL: codes below 6000 still map to Anchor.
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 2000)?.name, "ConstraintMut");
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 2000)?.source, "anchor");
  // An empty IDL error list still marks the program as Anchor.
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 3007, [])?.name, "AccountOwnedByWrongProgram");
});

test("explainCustomError: native program tables", () => {
  assert.deepEqual(explainCustomError(SYSTEM_PROGRAM_ID, 0), {
    source: "system",
    name: "AccountAlreadyInUse",
    message: "An account with the same address already exists.",
  });
  assert.deepEqual(explainCustomError(TOKEN_PROGRAM_ID, 1), {
    source: "spl-token",
    name: "InsufficientFunds",
    message: "Insufficient funds",
  });
  assert.equal(explainCustomError(TOKEN_2022_PROGRAM_ID, 1)?.source, "spl-token-2022");
  assert.equal(explainCustomError(TOKEN_2022_PROGRAM_ID, 37)?.name, "NonTransferable");
  assert.equal(explainCustomError(ASSOCIATED_TOKEN_PROGRAM_ID, 0)?.name, "InvalidOwner");
});

test("explainCustomError: unknown codes return null", () => {
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 6000), null);
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 6123, IDL_ERRORS), null);
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 1), null);
  assert.equal(explainCustomError(TOKEN_PROGRAM_ID, 20), null); // extension codes are Token-2022 only
  assert.equal(explainCustomError(TOKEN_PROGRAM_ID, 2000), null); // native programs are not Anchor
  assert.equal(explainCustomError(SYSTEM_PROGRAM_ID, 9), null);
  assert.equal(explainCustomError(COMPUTE_BUDGET_PROGRAM_ID, 0), null);
  assert.equal(explainCustomError("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", 2000), null);
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, -1), null);
  assert.equal(explainCustomError(UNKNOWN_PROGRAM, 1.5), null);
});

// --- parseTransactionError ---

test("parseTransactionError: null and undefined", () => {
  assert.equal(parseTransactionError(null), null);
  assert.equal(parseTransactionError(undefined), null);
});

test("parseTransactionError: string variants", () => {
  assert.deepEqual(parseTransactionError("AccountNotFound"), {
    kind: "AccountNotFound",
    text: "Attempt to debit an account but found no record of a prior credit.",
  });
  assert.deepEqual(parseTransactionError("BlockhashNotFound"), { kind: "BlockhashNotFound", text: "Blockhash not found" });
  assert.deepEqual(parseTransactionError("SomeFutureError"), { kind: "SomeFutureError", text: "Transaction failed: SomeFutureError" });
});

test("parseTransactionError: InstructionError with Custom code", () => {
  assert.deepEqual(parseTransactionError({ InstructionError: [2, { Custom: 6000 }] }), {
    kind: "InstructionError",
    instructionIndex: 2,
    instructionError: "Custom",
    customCode: 6000,
    text: "Instruction 2 failed: custom program error 6000 (0x1770)",
  });
  assert.equal(parseTransactionError({ InstructionError: [0, { Custom: 0 }] })?.customCode, 0);
});

test("parseTransactionError: InstructionError with a unit variant", () => {
  assert.deepEqual(parseTransactionError({ InstructionError: [0, "InvalidAccountData"] }), {
    kind: "InstructionError",
    instructionIndex: 0,
    instructionError: "InvalidAccountData",
    text: "Instruction 0 failed: invalid account data for instruction",
  });
  assert.equal(
    parseTransactionError({ InstructionError: [3, "NewVariant"] })?.text,
    "Instruction 3 failed: NewVariant",
  );
});

test("parseTransactionError: InstructionError with a data variant (BorshIoError)", () => {
  const parsed = parseTransactionError({ InstructionError: [1, { BorshIoError: "Unexpected length of input" }] });
  assert.equal(parsed?.kind, "InstructionError");
  assert.equal(parsed?.instructionIndex, 1);
  assert.equal(parsed?.instructionError, "BorshIoError");
  assert.equal(parsed?.customCode, undefined);
  assert.equal(
    parsed?.text,
    "Instruction 1 failed: Failed to serialize or deserialize account data (Unexpected length of input)",
  );
  // Newer RPCs send BorshIoError as a unit variant.
  assert.equal(
    parseTransactionError({ InstructionError: [1, "BorshIoError"] })?.text,
    "Instruction 1 failed: Failed to serialize or deserialize account data",
  );
});

test("parseTransactionError: InsufficientFundsForRent and ProgramExecutionTemporarilyRestricted", () => {
  assert.deepEqual(parseTransactionError({ InsufficientFundsForRent: { account_index: 3 } }), {
    kind: "InsufficientFundsForRent",
    text: "Transaction results in an account (3) with insufficient funds for rent",
  });
  assert.deepEqual(parseTransactionError({ ProgramExecutionTemporarilyRestricted: { account_index: 4 } }), {
    kind: "ProgramExecutionTemporarilyRestricted",
    text: "Execution of the program referenced by account at index 4 is temporarily restricted.",
  });
});

test("parseTransactionError: DuplicateInstruction", () => {
  assert.deepEqual(parseTransactionError({ DuplicateInstruction: 1 }), {
    kind: "DuplicateInstruction",
    instructionIndex: 1,
    text: "Transaction contains a duplicate instruction (1) that is not allowed",
  });
});

test("parseTransactionError: unknown shapes never throw", () => {
  assert.deepEqual(parseTransactionError({ FutureError: { x: 1 } }), {
    kind: "FutureError",
    text: 'Transaction failed: FutureError ({"x":1})',
  });
  assert.equal(parseTransactionError({ a: 1, b: 2 })?.kind, "Unknown");
  assert.equal(parseTransactionError(42)?.kind, "Unknown");
  assert.equal(parseTransactionError([1, 2])?.kind, "Unknown");
  assert.equal(parseTransactionError({ InstructionError: "bad" })?.kind, "InstructionError");
  assert.equal(parseTransactionError({ InstructionError: [0, null] })?.text, "Instruction 0 failed: null");
});
