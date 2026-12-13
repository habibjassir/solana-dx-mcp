// Program log and compute-unit parser. Pure, never throws.
//
// Log line formats, checked against the upstream sources:
// - Agave `program-runtime/src/stable_log.rs` (anza-xyz/agave, master):
//     "Program {id} invoke [{depth}]", "Program {id} success", "Program {id} failed: {err}",
//     "Program log: {msg}", "Program data: {base64 chunks joined by ' '}",
//     "Program return: {id} {base64}".
// - Agave `program-runtime/src/vm.rs`: "Program {id} consumed {n} of {m} compute units"
//   (emitted for SBF programs only; builtins such as System or Compute Budget do not log it).
// - Agave `syscalls/src/logging.rs`: "Program consumption: {n} units remaining" (sol_log_compute_units),
//   and sol_log_pubkey, which logs the base58 key through "Program log: ".
// - Agave `svm-log-collector`: "Log truncated" when the log byte limit is reached.
// - anchor-lang 1.0.2 `lang/src/error.rs` (`AnchorError::log`):
//     "AnchorError occurred. Error Code: {name}. Error Number: {n}. Error Message: {msg}."
//     "AnchorError thrown in {file}:{line}. Error Code: ..."
//     "AnchorError caused by account: {account}. Error Code: ..."
//   followed by compared values: pubkeys as "Left:" / <pubkey> / "Right:" / <pubkey>,
//   other values as "Left: {value}" / "Right: {value}".

import type { AnchorErrorLog, InvocationFrame, ParsedLogs } from "./log-types.ts";

const ID = "([1-9A-HJ-NP-Za-km-z]{32,44})";
const INVOKE_RE = new RegExp(`^Program ${ID} invoke \\[(\\d+)\\]$`);
const SUCCESS_RE = new RegExp(`^Program ${ID} success$`);
const FAILED_RE = new RegExp(`^Program ${ID} failed: (.*)$`);
const CONSUMED_RE = new RegExp(`^Program ${ID} consumed (\\d+) of (\\d+) compute units$`);
const RETURN_RE = new RegExp(`^Program return: ${ID} ?(\\S*)$`);
const CONSUMPTION_RE = /^Program consumption: \d+ units remaining$/;
const LOG_PREFIX = "Program log: ";
const DATA_PREFIX = "Program data: ";

const ANCHOR_RE =
  /^AnchorError (?:occurred|thrown in (.+):(\d+)|caused by account: (.+?))\. Error Code: (.*?)\. Error Number: (\d+)\. Error Message: (.*)$/s;

/** Parses one "AnchorError ..." message (with or without the "Program log: " prefix). */
export function parseAnchorErrorLine(line: string): Partial<AnchorErrorLog> | null {
  if (typeof line !== "string") return null;
  let text = line.trim();
  if (text.startsWith(LOG_PREFIX)) text = text.slice(LOG_PREFIX.length);
  const m = ANCHOR_RE.exec(text);
  if (!m) return null;
  const [, file, lineNo, account, name, code, rawMessage] = m;
  const message = (rawMessage ?? "").replace(/\.$/, "");
  const out: Partial<AnchorErrorLog> = { name: name ?? "", code: Number(code), message };
  if (file !== undefined && lineNo !== undefined) out.location = `${file}:${lineNo}`;
  if (account !== undefined) out.account = account;
  return out;
}

/** Invocations nested deeper than this are not tracked (the runtime limit is 5; this only guards hostile input). */
export const MAX_INVOKE_DEPTH = 64;

interface FrameState {
  frame: InvocationFrame;
  /** Set after a bare "Left:" / "Right:" line: the next log message is that value. */
  pendingSide?: "left" | "right";
}

export function parseLogs(logs: readonly string[]): ParsedLogs {
  const frames: InvocationFrame[] = [];
  const unparsed: string[] = [];
  let truncated = false;
  const stack: FrameState[] = [];
  let topLevelCount = 0;
  // Program ids of invocations deeper than MAX_INVOKE_DEPTH, so their closing lines are not matched to ancestors.
  const overflow: string[] = [];
  let overflowMarker = -1;
  let overflowCount = 0;

  const findOpen = (programId: string): number => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]?.frame.programId === programId) return i;
    }
    return -1;
  };

  const list: readonly unknown[] = Array.isArray(logs) ? logs : [];
  for (const raw of list) {
    if (typeof raw !== "string") {
      unparsed.push(String(raw));
      continue;
    }
    const line = raw.replace(/\s+$/, "");

    if (line === "Log truncated") {
      truncated = true;
      continue;
    }

    if (line.startsWith(LOG_PREFIX)) {
      const top = stack[stack.length - 1];
      if (!top) {
        unparsed.push(raw);
        continue;
      }
      const msg = line.slice(LOG_PREFIX.length);
      top.frame.logs.push(msg);
      handleAnchorMessage(top, msg);
      continue;
    }

    if (line.startsWith(DATA_PREFIX)) {
      const top = stack[stack.length - 1];
      if (!top) {
        unparsed.push(raw);
        continue;
      }
      for (const chunk of line.slice(DATA_PREFIX.length).split(" ")) {
        if (chunk !== "") top.frame.data.push(chunk);
      }
      continue;
    }

    let m = RETURN_RE.exec(line);
    if (m) {
      if (overflow.length > 0 && overflow[overflow.length - 1] === m[1]) continue;
      const idx = findOpen(m[1] ?? "");
      const state = idx >= 0 ? stack[idx] : undefined;
      if (state) state.frame.returnData = m[2] ?? "";
      else unparsed.push(raw);
      continue;
    }

    if (CONSUMPTION_RE.test(line)) continue;

    m = INVOKE_RE.exec(line);
    if (m) {
      const programId = m[1] ?? "";
      const depth = Number(m[2]);
      if (depth > MAX_INVOKE_DEPTH) {
        overflow.push(programId);
        overflowCount++;
        if (overflowMarker < 0) {
          overflowMarker = unparsed.length;
          unparsed.push("");
        }
        continue;
      }
      overflow.length = 0;
      // Frames left open at the same or deeper level never logged their closing line.
      while (stack.length > 0 && (stack[stack.length - 1]?.frame.depth ?? 0) >= depth) stack.pop();
      const parent = stack[stack.length - 1];
      let topLevelIndex: number;
      if (depth === 1 || !parent) {
        // A depth > 1 frame with no open parent (logs cut at the start) becomes a root frame
        // attached to the latest top-level instruction, or -1 when none was seen.
        topLevelIndex = depth === 1 ? topLevelCount++ : topLevelCount - 1;
      } else {
        topLevelIndex = parent.frame.topLevelIndex;
      }
      const frame: InvocationFrame = {
        programId,
        depth,
        topLevelIndex,
        result: "unknown",
        logs: [],
        data: [],
        children: [],
      };
      if (parent && depth > 1) parent.frame.children.push(frame);
      else frames.push(frame);
      stack.push({ frame });
      continue;
    }

    m = CONSUMED_RE.exec(line);
    if (m) {
      if (overflow.length > 0 && overflow[overflow.length - 1] === m[1]) continue;
      const idx = findOpen(m[1] ?? "");
      const state = idx >= 0 ? stack[idx] : undefined;
      if (state) {
        state.frame.consumed = Number(m[2]);
        state.frame.limit = Number(m[3]);
      } else {
        unparsed.push(raw);
      }
      continue;
    }

    m = SUCCESS_RE.exec(line);
    if (m) {
      if (overflow.length > 0 && overflow[overflow.length - 1] === m[1]) {
        overflow.pop();
        continue;
      }
      const idx = findOpen(m[1] ?? "");
      const state = idx >= 0 ? stack[idx] : undefined;
      if (state) {
        state.frame.result = "success";
        stack.length = idx;
      } else {
        unparsed.push(raw);
      }
      continue;
    }

    m = FAILED_RE.exec(line);
    if (m) {
      if (overflow.length > 0 && overflow[overflow.length - 1] === m[1]) {
        overflow.pop();
        continue;
      }
      const idx = findOpen(m[1] ?? "");
      const state = idx >= 0 ? stack[idx] : undefined;
      if (state) {
        state.frame.result = "failed";
        state.frame.failure = m[2] ?? "";
        stack.length = idx;
      } else {
        unparsed.push(raw);
      }
      continue;
    }

    unparsed.push(raw);
  }

  if (overflowMarker >= 0) {
    unparsed[overflowMarker] = `${overflowCount} invocation(s) nested deeper than ${MAX_INVOKE_DEPTH} levels were ignored`;
  }
  return { frames, truncated, unparsed };
}

function handleAnchorMessage(state: FrameState, msg: string): void {
  const parsed = parseAnchorErrorLine(msg);
  if (parsed) {
    const error: AnchorErrorLog = {
      name: parsed.name ?? "",
      code: parsed.code ?? 0,
      message: parsed.message ?? "",
    };
    if (parsed.account !== undefined) error.account = parsed.account;
    if (parsed.location !== undefined) error.location = parsed.location;
    state.frame.anchorError = error;
    delete state.pendingSide;
    return;
  }
  const error = state.frame.anchorError;
  if (!error) return;
  if (state.pendingSide) {
    error[state.pendingSide] = msg;
    delete state.pendingSide;
    return;
  }
  const side = /^(Left|Right):(?: (.*))?$/s.exec(msg);
  if (!side) return;
  const key = side[1] === "Left" ? "left" : "right";
  if (side[2] === undefined || side[2] === "") state.pendingSide = key;
  else error[key] = side[2];
}

/** One entry per top-level (depth 1) frame, in log order. */
export function computeUnitsByInstruction(
  parsed: ParsedLogs,
): { index: number; programId: string; consumed: number | null; limit: number | null }[] {
  return parsed.frames
    .filter((f) => f.depth === 1)
    .map((f) => ({
      index: f.topLevelIndex,
      programId: f.programId,
      consumed: f.consumed ?? null,
      limit: f.limit ?? null,
    }));
}
