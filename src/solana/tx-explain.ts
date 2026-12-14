// Transaction explanation: accounts, decoded instructions, error, compute units and events.
// Pure (no I/O) and never throws for malformed data: problems become warnings.
//
// Limits and caveats:
// - Writable/signer flags are derived from the message header as declared; the runtime may demote some
//   accounts (for example reserved keys or the loader), so they can differ from what was enforced.
// - Events come from "Program data:" logs (emit!, source "log") and from self-invoked inner instructions
//   (emit_cpi!, source "cpi"). A CPI event is only found when the validator recorded inner instructions.
// - Output is capped: events (MAX_EVENTS), warnings (MAX_WARNINGS) and log lines (MAX_LOG_LINES).

import { BUDGET_WARNING, CharBudget, decodeEventData, decodeInstructionData } from "../anchor/borsh.ts";
import type { DecodedValue } from "../anchor/decoded-types.ts";
import { flattenAccounts } from "../anchor/idl.ts";
import type { Idl } from "../anchor/idl-types.ts";
import type { RpcCompiledInstruction, RpcTransaction } from "../rpc/types.ts";
import { base58Decode, base58Encode } from "./base58.ts";
import { findProgramAddress } from "./pda.ts";
import type { AnchorErrorLog, InvocationFrame } from "./log-types.ts";
import { computeUnitsByInstruction, parseLogs } from "./logs.ts";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  explainCustomError,
  KNOWN_PROGRAMS,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "./program-errors.ts";
import { parseTransactionError } from "./tx-error.ts";

export interface TxProgramInfo {
  name: string;
  idl: Idl;
}

export interface TxExplanationError {
  kind: string;
  text: string;
  instructionIndex?: number;
  program?: string;
  programName?: string;
  customCode?: number;
  name?: string;
  message?: string;
  source?: string;
  anchor?: AnchorErrorLog;
}

export interface TxInstructionAccount {
  name?: string;
  address: string;
  writable: boolean;
  signer: boolean;
}

export interface TxInnerInstruction {
  depth: number;
  program: string;
  programName?: string;
  instruction?: string;
}

export interface TxInstruction {
  index: number;
  program: string;
  programName?: string;
  instruction?: string;
  args?: Record<string, DecodedValue>;
  accounts: TxInstructionAccount[];
  result: "success" | "failed" | "not run" | "unknown";
  inner: TxInnerInstruction[];
}

export interface TxComputeUnits {
  consumed: number | null;
  perInstruction: {
    index: number;
    program: string;
    programName?: string;
    consumed: number | null;
    limit: number | null;
    nearLimit: boolean;
  }[];
}

export interface TxEvent {
  program: string;
  event: string;
  value: DecodedValue;
  /** "cpi" for events from a self-CPI instruction (emit_cpi!); absent for "Program data:" log events (emit!). */
  source?: "log" | "cpi";
}

export interface TxExplanation {
  signature: string;
  slot: number;
  blockTime: number | null;
  version: "legacy" | 0;
  status: "success" | "failed";
  fee: number;
  error?: TxExplanationError;
  computeUnits: TxComputeUnits;
  instructions: TxInstruction[];
  /** Ordered by top-level instruction index; within one instruction, "Program data:" log events come first, then emit_cpi! events. */
  events: TxEvent[];
  /** Full log, capped at MAX_LOG_LINES with a marker line when cut. */
  logs: string[];
  warnings: string[];
}

/**
 * Tag that starts the data of an emit_cpi! self-invocation: EVENT_IX_TAG_LE = 0x1d9acb512ea545e4.to_le_bytes(),
 * where 0x1d9acb512ea545e4 is sha256("anchor:event")[..8] read big-endian.
 * Source: anchor-lang v1.0.2, lang/src/event.rs (https://github.com/solana-foundation/anchor/blob/v1.0.2/lang/src/event.rs).
 * The instruction data is this tag, then the 8-byte event discriminator, then the Borsh event fields.
 */
export const EVENT_IX_TAG_LE: Uint8Array = Uint8Array.of(0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d);
export const MAX_LOG_LINES = 400;
export const MAX_EVENTS = 100;
export const MAX_WARNINGS = 50;
/** A frame is "near the limit" when it consumed at least this share of its budget. */
export const NEAR_LIMIT_RATIO = 0.9;

// Instruction names of common native programs, by their leading tag.
// Sources: solana-compute-budget-interface (u8 tag), solana-system-interface (u32 LE tag),
// spl-token-interface (u8 tag).
const COMPUTE_BUDGET_IX = ["RequestUnitsDeprecated", "RequestHeapFrame", "SetComputeUnitLimit", "SetComputeUnitPrice", "SetLoadedAccountsDataSizeLimit"];
const SYSTEM_IX = [
  "CreateAccount",
  "Assign",
  "Transfer",
  "CreateAccountWithSeed",
  "AdvanceNonceAccount",
  "WithdrawNonceAccount",
  "InitializeNonceAccount",
  "AuthorizeNonceAccount",
  "Allocate",
  "AllocateWithSeed",
  "AssignWithSeed",
  "TransferWithSeed",
  "UpgradeNonceAccount",
];
const TOKEN_IX = [
  "InitializeMint",
  "InitializeAccount",
  "InitializeMultisig",
  "Transfer",
  "Approve",
  "Revoke",
  "SetAuthority",
  "MintTo",
  "Burn",
  "CloseAccount",
  "FreezeAccount",
  "ThawAccount",
  "TransferChecked",
  "ApproveChecked",
  "MintToChecked",
  "BurnChecked",
  "InitializeAccount2",
  "SyncNative",
  "InitializeAccount3",
  "InitializeMultisig2",
  "InitializeMint2",
  "GetAccountDataSize",
  "InitializeImmutableOwner",
  "AmountToUiAmount",
  "UiAmountToAmount",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function nonNegInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
}

function readUint(bytes: Uint8Array, offset: number, size: 4 | 8): number | string | undefined {
  if (bytes.length < offset + size) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return size === 4 ? view.getUint32(offset, true) : view.getBigUint64(offset, true).toString();
}

/** Names (and for Compute Budget, arguments) of instructions of well-known native programs. */
function decodeNative(program: string, data: Uint8Array): { instruction: string; args?: Record<string, DecodedValue> } | undefined {
  if (data.length === 0) return undefined;
  const tag = data[0] ?? 0;
  if (program === COMPUTE_BUDGET_PROGRAM_ID) {
    const instruction = COMPUTE_BUDGET_IX[tag];
    if (instruction === undefined) return undefined;
    if (tag === 2) {
      const units = readUint(data, 1, 4);
      return units === undefined ? { instruction } : { instruction, args: { units } };
    }
    if (tag === 3) {
      const microLamports = readUint(data, 1, 8);
      return microLamports === undefined ? { instruction } : { instruction, args: { microLamports } };
    }
    return { instruction };
  }
  if (program === SYSTEM_PROGRAM_ID) {
    const code = readUint(data, 0, 4);
    const instruction = typeof code === "number" ? SYSTEM_IX[code] : undefined;
    return instruction === undefined ? undefined : { instruction };
  }
  if (program === TOKEN_PROGRAM_ID || program === TOKEN_2022_PROGRAM_ID) {
    const instruction = TOKEN_IX[tag];
    return instruction === undefined ? undefined : { instruction };
  }
  return undefined;
}

function programNameOf(programs: ReadonlyMap<string, TxProgramInfo>, address: string): string | undefined {
  return programs.get(address)?.name ?? KNOWN_PROGRAMS.get(address);
}

function capLogs(logs: string[]): string[] {
  if (logs.length <= MAX_LOG_LINES) return logs;
  const head = 100;
  const tail = MAX_LOG_LINES - head - 1;
  const omitted = logs.length - head - tail;
  return [...logs.slice(0, head), `... ${omitted} log line(s) omitted ...`, ...logs.slice(logs.length - tail)];
}

/** Visits frames in pre-order without recursion (log input can nest arbitrarily). */
function walkFrames(frames: readonly InvocationFrame[], fn: (f: InvocationFrame) => void): void {
  const stack: InvocationFrame[] = [];
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (f) stack.push(f);
  }
  while (stack.length > 0) {
    const f = stack.pop();
    if (!f) break;
    fn(f);
    for (let i = f.children.length - 1; i >= 0; i--) {
      const c = f.children[i];
      if (c) stack.push(c);
    }
  }
}

/** Deepest failed frame inside `frame` (first failed frame in post-order; undefined when none failed). */
function deepestFailed(frame: InvocationFrame): InvocationFrame | undefined {
  const stack: { frame: InvocationFrame; next: number }[] = [{ frame, next: 0 }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (!top) break;
    const child = top.frame.children[top.next];
    if (child) {
      top.next++;
      stack.push({ frame: child, next: 0 });
      continue;
    }
    if (top.frame.result === "failed") return top.frame;
    stack.pop();
  }
  return undefined;
}

function findAnchorError(frame: InvocationFrame): AnchorErrorLog | undefined {
  const failed = deepestFailed(frame);
  if (failed?.anchorError) return failed.anchorError;
  let found: AnchorErrorLog | undefined;
  walkFrames([frame], (f) => {
    if (!found && f.anchorError) found = f.anchorError;
  });
  return found;
}

interface DecodeResult {
  instruction?: string;
  args?: Record<string, DecodedValue>;
  accountNames: string[];
}

function decodeIx(
  programs: ReadonlyMap<string, TxProgramInfo>,
  program: string,
  data: unknown,
  label: string,
  warnings: string[],
  budget: CharBudget,
): DecodeResult {
  const info = programs.get(program);
  const isNative = KNOWN_PROGRAMS.has(program);
  if (!info && !isNative) return { accountNames: [] };
  let bytes: Uint8Array;
  if (typeof data !== "string") {
    warnings.push(`${label}: instruction data is missing`);
    return { accountNames: [] };
  }
  if (data === "") {
    bytes = new Uint8Array(0);
  } else {
    try {
      bytes = base58Decode(data);
    } catch (err) {
      warnings.push(`${label}: cannot decode instruction data (${err instanceof Error ? err.message : String(err)})`);
      return { accountNames: [] };
    }
  }
  if (!info) {
    const native = decodeNative(program, bytes);
    if (!native) return { accountNames: [] };
    return native.args === undefined ? { instruction: native.instruction, accountNames: [] } : { ...native, accountNames: [] };
  }
  try {
    const decoded = decodeInstructionData(info.idl, bytes, budget);
    if (!decoded) {
      warnings.push(`${label}: data does not match any instruction of ${info.name}`);
      return { accountNames: [] };
    }
    for (const w of decoded.warnings) warnings.push(`${label}: ${w}`);
    const idlIx = info.idl.instructions.find((ix) => ix.name === decoded.instruction);
    const accountNames = idlIx ? flattenAccounts(idlIx.accounts).map((a) => a.path) : [];
    return { instruction: decoded.instruction, args: decoded.args, accountNames };
  } catch (err) {
    warnings.push(`${label}: cannot decode ${info.name} instruction (${err instanceof Error ? err.message : String(err)})`);
    return { accountNames: [] };
  }
}

function hasEventTag(bytes: Uint8Array): boolean {
  return bytes.length >= EVENT_IX_TAG_LE.length && EVENT_IX_TAG_LE.every((b, i) => bytes[i] === b);
}

/**
 * Recognizes an emit_cpi! inner instruction: the program has an IDL and the data starts with EVENT_IX_TAG_LE.
 * Returns undefined when it is not one. Otherwise returns { event } when the payload decodes, or {} after adding a
 * warning when it is malformed (the instruction is still an event instruction, never decoded as a normal one).
 */
function decodeCpiEvent(
  programs: ReadonlyMap<string, TxProgramInfo>,
  program: string,
  data: unknown,
  label: string,
  warnings: string[],
  firstAccount: string | undefined,
  parentProgram: string | undefined,
  budget: CharBudget,
): { event?: TxEvent } | undefined {
  const info = programs.get(program);
  if (!info || typeof data !== "string" || data === "") return undefined;
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(data);
  } catch {
    return undefined;
  }
  if (!hasEventTag(bytes)) return undefined;
  // Anchor's emit_cpi! is a self-CPI whose first account is the program's event authority PDA; anything else is forgeable.
  const authority = base58Encode(findProgramAddress([new TextEncoder().encode("__event_authority")], base58Decode(program)).address);
  if (parentProgram !== program || firstAccount !== authority) {
    warnings.push(`${label}: unverified event-like data from ${info.name}`);
    return undefined;
  }
  try {
    const decoded = decodeEventData(info.idl, bytes.slice(EVENT_IX_TAG_LE.length), budget);
    if (decoded) return { event: { program, event: decoded.event, value: decoded.value, source: "cpi" } };
    warnings.push(`${label}: emit_cpi data from ${info.name} does not match any event in its IDL`);
  } catch (err) {
    warnings.push(`${label}: cannot decode emit_cpi event from ${info.name} (${err instanceof Error ? err.message : String(err)})`);
  }
  return {};
}

/** Never throws: an unexpected failure becomes a minimal explanation with a warning. */
export function explainTransaction(tx: RpcTransaction, programs: ReadonlyMap<string, TxProgramInfo>): TxExplanation {
  let out: TxExplanation;
  try {
    out = explainUnchecked(tx, programs);
  } catch (err) {
    out = {
      signature: "",
      slot: 0,
      blockTime: null,
      version: "legacy",
      status: "success",
      fee: 0,
      computeUnits: { consumed: null, perInstruction: [] },
      instructions: [],
      events: [],
      logs: [],
      warnings: [`The transaction could not be explained: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  if (out.warnings.length > MAX_WARNINGS) {
    const extra = out.warnings.length - MAX_WARNINGS;
    out.warnings = [...out.warnings.slice(0, MAX_WARNINGS), `... ${extra} more warning(s) omitted`];
  }
  return out;
}

function explainUnchecked(tx: RpcTransaction, programs: ReadonlyMap<string, TxProgramInfo>): TxExplanation {
  const warnings: string[] = [];
  // One budget for all decoded instruction args and events; inner instruction args are not shown, so they get their own.
  const budget = new CharBudget();
  const root: Record<string, unknown> = isRecord(tx) ? (tx as unknown as Record<string, unknown>) : {};
  const transaction = isRecord(root["transaction"]) ? root["transaction"] : {};
  const message = isRecord(transaction["message"]) ? transaction["message"] : {};
  const header = isRecord(message["header"]) ? message["header"] : {};
  const meta = isRecord(root["meta"]) ? root["meta"] : null;
  if (!isRecord(root["transaction"]) || !isRecord(transaction["message"])) warnings.push("Transaction message is missing or malformed");
  if (!meta) warnings.push("Transaction has no status metadata (meta); result, logs and compute units are unknown");

  const signature = asArray<unknown>(transaction["signatures"]).find((s) => typeof s === "string");
  const version: "legacy" | 0 = root["version"] === 0 ? 0 : "legacy";

  // Account keys: static keys, then loaded writable, then loaded readonly (v0).
  const staticKeys = asArray<unknown>(message["accountKeys"]).map((k) => (typeof k === "string" ? k : String(k)));
  const loaded = meta && isRecord(meta["loadedAddresses"]) ? meta["loadedAddresses"] : {};
  const loadedWritable = asArray<unknown>(loaded["writable"]).map(String);
  const loadedReadonly = asArray<unknown>(loaded["readonly"]).map(String);
  if (asArray(message["addressTableLookups"]).length > 0 && !meta?.["loadedAddresses"]) {
    warnings.push("Transaction uses address lookup tables but loadedAddresses is missing; some accounts are unknown");
  }
  const keys = [...staticKeys, ...loadedWritable, ...loadedReadonly];
  const numSigners = nonNegInt(header["numRequiredSignatures"]) ?? 0;
  const roSigned = nonNegInt(header["numReadonlySignedAccounts"]) ?? 0;
  const roUnsigned = nonNegInt(header["numReadonlyUnsignedAccounts"]) ?? 0;
  const flagsOf = (i: number): { writable: boolean; signer: boolean } => {
    if (i < staticKeys.length) {
      const signer = i < numSigners;
      const writable = signer ? i < numSigners - roSigned : i < staticKeys.length - roUnsigned;
      return { writable, signer };
    }
    return { writable: i < staticKeys.length + loadedWritable.length, signer: false };
  };
  const keyAt = (i: unknown, label: string): string => {
    const n = nonNegInt(i);
    const key = n === undefined ? undefined : keys[n];
    if (key === undefined) {
      warnings.push(`${label}: account index ${String(i)} is out of range`);
      return `unknown (index ${String(i)})`;
    }
    return key;
  };

  // Logs.
  const rawLogs = meta ? asArray<unknown>(meta["logMessages"]).map((l) => (typeof l === "string" ? l : String(l))) : [];
  const parsed = parseLogs(rawLogs);
  for (const note of parsed.unparsed) if (/nested deeper than/.test(note)) warnings.push(note);
  if (parsed.truncated) warnings.push("Program log was truncated by the validator; later frames may be missing");
  const topFrames = parsed.frames.filter((f) => f.depth === 1);

  // Error.
  const parsedErr = meta ? parseTransactionError(meta["err"]) : null;
  const status: "success" | "failed" = parsedErr ? "failed" : "success";
  const failingIndex = parsedErr?.instructionIndex;

  // Instructions.
  const rawIxs = asArray<unknown>(message["instructions"]);
  const innerByIndex = new Map<number, RpcCompiledInstruction[]>();
  for (const entry of meta ? asArray<unknown>(meta["innerInstructions"]) : []) {
    if (!isRecord(entry)) continue;
    const idx = nonNegInt(entry["index"]);
    if (idx === undefined) continue;
    innerByIndex.set(idx, [...(innerByIndex.get(idx) ?? []), ...asArray<RpcCompiledInstruction>(entry["instructions"])]);
  }

  const cpiEvents: { index: number; event: TxEvent }[] = [];
  const instructions: TxInstruction[] = rawIxs.map((raw, index) => {
    const ix = isRecord(raw) ? raw : {};
    const label = `Instruction #${index}`;
    const program = keyAt(ix["programIdIndex"], label);
    const decoded = decodeIx(programs, program, ix["data"], label, warnings, budget);
    const accounts: TxInstructionAccount[] = asArray<unknown>(ix["accounts"]).map((a, pos) => {
      const address = keyAt(a, label);
      const n = nonNegInt(a);
      const flags = n !== undefined && n < keys.length ? flagsOf(n) : { writable: false, signer: false };
      const name = decoded.accountNames[pos];
      return name !== undefined ? { name, address, ...flags } : { address, ...flags };
    });

    let result: TxInstruction["result"];
    if (!meta) result = "unknown";
    else if (status === "success") result = "success";
    else if (failingIndex !== undefined) result = index < failingIndex ? "success" : index === failingIndex ? "failed" : "not run";
    else result = topFrames[index]?.result ?? "unknown";

    const innerList = innerByIndex.get(index) ?? [];
    const innerPrograms: string[] = [];
    const innerHeights: number[] = [];
    const inner: TxInnerInstruction[] = innerList.map((rawInner, j) => {
      const ii: Record<string, unknown> = isRecord(rawInner) ? (rawInner as unknown as Record<string, unknown>) : {};
      const innerLabel = `${label} inner #${j}`;
      const innerProgram = keyAt(ii["programIdIndex"], innerLabel);
      const height = nonNegInt(ii["stackHeight"]) ?? 2;
      innerPrograms.push(innerProgram);
      innerHeights.push(height);
      // The invoking frame: the top-level program at height 2, else the closest earlier inner instruction one level up.
      let parentProgram: string | undefined = height <= 2 ? program : undefined;
      for (let k = j - 1; parentProgram === undefined && k >= 0; k--) {
        if (innerHeights[k] === height - 1) parentProgram = innerPrograms[k];
        else if ((innerHeights[k] ?? 0) < height - 1) break;
      }
      const firstIdx = nonNegInt(asArray<unknown>(ii["accounts"])[0]);
      const firstAccount = firstIdx === undefined ? undefined : keys[firstIdx];
      const cpiEvent = decodeCpiEvent(programs, innerProgram, ii["data"], innerLabel, warnings, firstAccount, parentProgram, budget);
      if (cpiEvent) {
        if (cpiEvent.event) cpiEvents.push({ index, event: cpiEvent.event });
        const evOut: TxInnerInstruction = { depth: nonNegInt(ii["stackHeight"]) ?? 2, program: innerProgram, instruction: "emit_cpi event" };
        const evName = programNameOf(programs, innerProgram);
        if (evName !== undefined) evOut.programName = evName;
        return evOut;
      }
      const innerDecoded = decodeIx(programs, innerProgram, ii["data"], innerLabel, warnings, new CharBudget());
      const out: TxInnerInstruction = { depth: nonNegInt(ii["stackHeight"]) ?? 2, program: innerProgram };
      const name = programNameOf(programs, innerProgram);
      if (name !== undefined) out.programName = name;
      if (innerDecoded.instruction !== undefined) out.instruction = innerDecoded.instruction;
      return out;
    });

    const out: TxInstruction = { index, program, accounts, result, inner };
    const programName = programNameOf(programs, program);
    if (programName !== undefined) out.programName = programName;
    if (decoded.instruction !== undefined) out.instruction = decoded.instruction;
    if (decoded.args !== undefined) out.args = decoded.args;
    return out;
  });

  // Compute units per instruction: top-level frames appear in instruction order.
  const cuEntries = computeUnitsByInstruction(parsed);
  const perInstruction: TxComputeUnits["perInstruction"] = instructions.map((ix) => {
    const entry = cuEntries.find((e) => e.index === ix.index);
    let consumed: number | null = null;
    let limit: number | null = null;
    if (entry) {
      if (entry.programId === ix.program) {
        consumed = entry.consumed;
        limit = entry.limit;
      } else {
        warnings.push(`Instruction #${ix.index}: log frame belongs to ${entry.programId}, not ${ix.program}; compute units skipped`);
      }
    }
    const nearLimit = consumed !== null && limit !== null && limit > 0 && consumed >= NEAR_LIMIT_RATIO * limit;
    const row: TxComputeUnits["perInstruction"][number] = { index: ix.index, program: ix.program, consumed, limit, nearLimit };
    if (ix.programName !== undefined) row.programName = ix.programName;
    return row;
  });
  const totalConsumed = meta ? nonNegInt(meta["computeUnitsConsumed"]) ?? null : null;

  // Error details.
  let error: TxExplanationError | undefined;
  if (parsedErr) {
    error = { kind: parsedErr.kind, text: parsedErr.text };
    if (failingIndex !== undefined) {
      error.instructionIndex = failingIndex;
      const ix = instructions[failingIndex];
      const frame = topFrames[failingIndex];
      let program = ix?.program;
      if (frame) {
        const failed = deepestFailed(frame);
        if (failed && failed.programId !== frame.programId) program = failed.programId;
        const anchor = findAnchorError(frame);
        if (anchor) error.anchor = anchor;
      }
      if (program !== undefined) {
        error.program = program;
        const name = programNameOf(programs, program);
        if (name !== undefined) error.programName = name;
      }
      if (parsedErr.customCode !== undefined) {
        error.customCode = parsedErr.customCode;
        if (program !== undefined) {
          const info = programs.get(program);
          const idlErrors = info ? (info.idl.errors ?? []) : undefined;
          const known = explainCustomError(program, parsedErr.customCode, idlErrors);
          if (known) {
            error.name = known.name;
            error.message = known.message;
            error.source = known.source;
          }
        }
      }
      if (error.name === undefined && error.anchor) {
        error.name = error.anchor.name;
        error.message = error.anchor.message;
        error.source = "log";
      }
      // Agave reports running out of compute as ProgramFailedToComplete; the frame's failure text says why.
      const failure = frame ? (deepestFailed(frame) ?? frame).failure : undefined;
      if (error.name === undefined && failure !== undefined && /exceeded CUs meter/i.test(failure)) {
        const row = perInstruction[failingIndex];
        const used = row && row.consumed !== null && row.limit !== null ? ` (${row.consumed} of ${row.limit} compute units)` : "";
        error.name = "ComputeBudgetExceeded";
        error.message = `The instruction ran out of compute units${used}. Raise the limit with a Compute Budget SetComputeUnitLimit instruction or reduce the work per instruction.`;
        error.source = "runtime";
      }
    }
  }

  // Events: "Program data:" payloads of frames whose program has an IDL, then emit_cpi! events; sorted by instruction.
  const tagged: { index: number; event: TxEvent }[] = [];
  let omittedEvents = 0;
  topFrames.forEach((top, index) => {
    walkFrames([top], (frame) => {
      const info = programs.get(frame.programId);
      if (!info) return;
      for (const chunk of frame.data) {
        if (tagged.length >= MAX_EVENTS) {
          omittedEvents++;
          continue;
        }
        try {
          const bytes = Uint8Array.from(Buffer.from(chunk, "base64"));
          const decoded = decodeEventData(info.idl, bytes, budget);
          if (decoded) tagged.push({ index, event: { program: frame.programId, event: decoded.event, value: decoded.value } });
          else warnings.push(`Program data from ${info.name} does not match any event in its IDL`);
        } catch (err) {
          warnings.push(`Cannot decode event data from ${info.name} (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    });
  });

  for (const ev of cpiEvents) {
    if (tagged.length >= MAX_EVENTS) omittedEvents++;
    else tagged.push(ev);
  }
  const events: TxEvent[] = tagged.map((t, i) => ({ t, i })).sort((x, y) => x.t.index - y.t.index || x.i - y.i).map((x) => x.t.event);

  if (budget.exhausted && !warnings.some((w) => w.endsWith(BUDGET_WARNING))) warnings.push(BUDGET_WARNING);
  if (omittedEvents > 0) warnings.push(`${omittedEvents} more event payload(s) not decoded (limit ${MAX_EVENTS})`);

  const out: TxExplanation = {
    signature: typeof signature === "string" ? signature : "",
    slot: nonNegInt(root["slot"]) ?? 0,
    blockTime: typeof root["blockTime"] === "number" ? root["blockTime"] : null,
    version,
    status,
    fee: meta ? nonNegInt(meta["fee"]) ?? 0 : 0,
    computeUnits: { consumed: totalConsumed, perInstruction },
    instructions,
    events,
    logs: capLogs(rawLogs),
    warnings,
  };
  if (error) out.error = error;
  return out;
}
