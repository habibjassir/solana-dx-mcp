// Frozen contract: program log parsing (increment 002).

export interface AnchorErrorLog {
  /** e.g. "AccountNotInitialized" */
  name: string;
  code: number;
  message: string;
  /** Account name from "AnchorError caused by account: x". */
  account?: string;
  /** "programs/x/src/lib.rs:12" from "AnchorError thrown in ...". */
  location?: string;
  /** Values from the "Left:" / "Right:" lines that follow some constraint errors. */
  left?: string;
  right?: string;
}

export interface InvocationFrame {
  programId: string;
  /** 1 = top-level instruction, 2+ = CPI depth. */
  depth: number;
  /** Index among top-level instructions (depth 1 frames), in log order. */
  topLevelIndex: number;
  consumed?: number;
  /** Compute budget available when the frame ran ("consumed X of Y"). */
  limit?: number;
  result: "success" | "failed" | "unknown";
  /** Text after "failed: ". */
  failure?: string;
  /** "Program log: ..." messages, prefix removed. */
  logs: string[];
  /** "Program data: ..." base64 payloads (Anchor events). */
  data: string[];
  returnData?: string;
  anchorError?: AnchorErrorLog;
  children: InvocationFrame[];
}

export interface ParsedLogs {
  frames: InvocationFrame[];
  /** "Log truncated" was seen. */
  truncated: boolean;
  /** Lines that did not match any known pattern. */
  unparsed: string[];
}
