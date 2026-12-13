// Transaction tools: explain one transaction and list recent failures of a program (read-only RPC).
import { capText } from "../anchor/borsh.ts";
import type { DecodedValue } from "../anchor/decoded-types.ts";
import { ToolInputError, ok } from "../mcp/types.ts";
import type { ToolDefinition } from "../mcp/types.ts";
import { displayRpcUrl, getSignaturesForAddress, getTransaction } from "../rpc/client.ts";
import { parsePubkey } from "../solana/pubkey.ts";
import { parseTransactionError } from "../solana/tx-error.ts";
import { explainTransaction } from "../solana/tx-explain.ts";
import type { TxExplanation, TxProgramInfo } from "../solana/tx-explain.ts";
import {
  loadProgram,
  loadWorkspaceIdls,
  rpcCall,
  rpcFromContext,
  rpcUrlProperty,
  suggestPrograms,
  workspaceProperty,
} from "./common.ts";

const BASE58_PATTERN = "^[1-9A-HJ-NP-Za-km-z]+$";
const LOG_TAIL_LINES = 30;
const SIGNATURE_SCAN = 200;

// ---------------------------------------------------------------------------------------------
// tx_explain

function formatValue(value: DecodedValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function programLabel(address: string, name: string | undefined): string {
  return name !== undefined ? `${name} (${address})` : address;
}

export function formatExplanation(x: TxExplanation): string {
  const lines: string[] = [];
  lines.push(`Transaction ${x.signature}`);
  const time = x.blockTime !== null ? `, ${new Date(x.blockTime * 1000).toISOString()}` : "";
  lines.push(`Status: ${x.status.toUpperCase()}  slot ${x.slot}${time}, version ${x.version}, fee ${x.fee} lamports`);

  if (x.error) {
    const e = x.error;
    lines.push("", "Error:");
    lines.push(`  ${e.text}`);
    if (e.instructionIndex !== undefined) {
      const program = e.program !== undefined ? ` in ${programLabel(e.program, e.programName)}` : "";
      lines.push(`  Instruction #${e.instructionIndex}${program}`);
    }
    if (e.customCode !== undefined) {
      const named = e.name !== undefined ? ` ${e.name}` : "";
      lines.push(`  Code ${e.customCode} (0x${e.customCode.toString(16)})${named}${e.source !== undefined ? ` [${e.source}]` : ""}`);
    } else if (e.name !== undefined) {
      lines.push(`  ${e.name}`);
    }
    if (e.message !== undefined) lines.push(`  Message: ${e.message}`);
    if (e.anchor) {
      if (e.anchor.account !== undefined) lines.push(`  Account: ${e.anchor.account}`);
      if (e.anchor.location !== undefined) lines.push(`  Thrown in: ${e.anchor.location}`);
      if (e.anchor.left !== undefined) lines.push(`  Left:  ${e.anchor.left}`);
      if (e.anchor.right !== undefined) lines.push(`  Right: ${e.anchor.right}`);
    }
  }

  lines.push("", `Instructions (${x.instructions.length}):`);
  for (const ix of x.instructions) {
    const name = ix.instruction !== undefined ? ` ${ix.instruction}` : "";
    lines.push(`  #${ix.index} ${programLabel(ix.program, ix.programName)}${name}: ${ix.result}`);
    for (const [key, value] of Object.entries(ix.args ?? {})) lines.push(`      arg ${key} = ${formatValue(value)}`);
    for (const acc of ix.accounts) {
      const flags = `${acc.writable ? "w" : "-"}${acc.signer ? "s" : "-"}`;
      lines.push(`      [${flags}] ${acc.name !== undefined ? `${acc.name} ` : ""}${acc.address}`);
    }
    const cu = x.computeUnits.perInstruction.find((c) => c.index === ix.index);
    if (cu && cu.consumed !== null) {
      const limit = cu.limit !== null ? ` of ${cu.limit}` : "";
      const pct = cu.limit !== null && cu.limit > 0 ? ` (${Math.round((cu.consumed / cu.limit) * 100)}%)` : "";
      lines.push(`      compute units: ${cu.consumed}${limit}${pct}${cu.nearLimit ? "  WARNING: at or above 90% of the limit" : ""}`);
    }
    for (const inner of ix.inner) {
      const innerName = inner.instruction !== undefined ? ` ${inner.instruction}` : "";
      lines.push(`      ${"  ".repeat(Math.max(0, inner.depth - 2))}-> CPI ${programLabel(inner.program, inner.programName)}${innerName}`);
    }
  }
  if (x.computeUnits.consumed !== null) lines.push(`Total compute units: ${x.computeUnits.consumed}`);

  if (x.events.length > 0) {
    lines.push("", `Events (${x.events.length}):`);
    for (const ev of x.events) lines.push(`  ${ev.event} ${JSON.stringify(ev.value)}`);
  }

  if (x.logs.length > 0) {
    const tail = x.logs.slice(-LOG_TAIL_LINES);
    const header = x.logs.length > tail.length ? `Logs (last ${tail.length} of ${x.logs.length} lines):` : `Logs (${tail.length} lines):`;
    lines.push("", header, ...tail.map((l) => `  ${l}`));
  }
  for (const warning of x.warnings) lines.push(`warning: ${warning}`);
  return lines.join("\n");
}

export const txExplainTool: ToolDefinition<{ signature: string; workspace?: string; rpcUrl?: string }> = {
  name: "tx_explain",
  title: "Explain a transaction",
  description:
    "Fetches a transaction by signature over read-only RPC and explains it: the error (instruction, program, custom code mapped to the IDL, Anchor or native program errors, Anchor account and Left/Right values), each instruction decoded with the workspace IDLs (arguments, named accounts with writable/signer flags, result, CPIs), compute units per instruction with a warning near the limit, Anchor events and the program log. Writable/signer flags are as declared in the message (the runtime may demote some accounts). Events are decoded from the program log and, for emit_cpi!, from inner instruction data (self-CPIs with the event authority), and marked accordingly. Large values and long outputs are cut and marked.",
  inputSchema: {
    type: "object",
    properties: {
      signature: {
        type: "string",
        minLength: 64,
        maxLength: 88,
        pattern: BASE58_PATTERN,
        description: "Transaction signature (base58).",
      },
      workspace: workspaceProperty,
      rpcUrl: rpcUrlProperty,
    },
    required: ["signature"],
    additionalProperties: false,
  },
  cli: { command: "tx", positional: ["signature"] },
  async handler(input, ctx) {
    const client = await rpcFromContext(ctx, input.rpcUrl);
    const tx = await rpcCall(() => getTransaction(client, input.signature));
    if (tx === null) {
      throw new ToolInputError(
        `Transaction not found: ${input.signature} at ${displayRpcUrl(client.url)} (local validators keep a limited history; it may have been reset)`,
      );
    }
    const loaded = await loadWorkspaceIdls(ctx, input.workspace);
    const programs = new Map<string, TxProgramInfo>();
    for (const [address, p] of loaded) programs.set(address, { name: p.program.name, idl: p.idl });
    const explanation = explainTransaction(tx, programs);
    if (explanation.signature === "") explanation.signature = input.signature;
    let text: string;
    try {
      text = formatExplanation(explanation);
    } catch (err) {
      explanation.warnings.push(`The text summary could not be built: ${err instanceof Error ? err.message : String(err)}`);
      text = `Transaction ${explanation.signature}\n${explanation.warnings.map((w) => `warning: ${w}`).join("\n")}`;
    }
    const capped = capText(text);
    if (capped.truncated) explanation.warnings.push("The text output was truncated; the structured result has the capped data");
    return ok(capped.text, explanation as unknown as Record<string, unknown>);
  },
};

// ---------------------------------------------------------------------------------------------
// tx_failures

function isAddress(text: string): boolean {
  try {
    parsePubkey(text);
    return true;
  } catch {
    return false;
  }
}

export const txFailuresTool: ToolDefinition<{ program: string; limit?: number; workspace?: string; rpcUrl?: string }> = {
  name: "tx_failures",
  title: "Recent failed transactions",
  description:
    "Lists the most recent failed transactions that involve a program (workspace program name or address), scanning its last 200 signatures over read-only RPC. Use tx_explain on a signature for details.",
  inputSchema: {
    type: "object",
    properties: {
      program: { type: "string", minLength: 1, maxLength: 64, description: "Workspace program name or program address (base58)." },
      limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "Maximum number of failures to list (1-50, default 10)." },
      workspace: workspaceProperty,
      rpcUrl: rpcUrlProperty,
    },
    required: ["program"],
    additionalProperties: false,
  },
  cli: { command: "failures", positional: ["program"], suggest: { program: suggestPrograms } },
  async handler(input, ctx) {
    const limit = input.limit ?? 10;
    let address: string;
    if (isAddress(input.program)) {
      address = input.program;
    } else {
      const loaded = await loadProgram(ctx, input.program, input.workspace);
      if (loaded.address === undefined) {
        throw new ToolInputError(`No address known for "${loaded.program.name}": add it to Anchor.toml or the IDL.`);
      }
      address = loaded.address;
    }
    const client = await rpcFromContext(ctx, input.rpcUrl);
    const signatures = await rpcCall(() => getSignaturesForAddress(client, address, SIGNATURE_SCAN));
    const list = Array.isArray(signatures) ? signatures : [];
    const failures = list
      .filter((s) => s !== null && typeof s === "object" && s.err !== null && s.err !== undefined)
      .slice(0, limit)
      .map((s) => ({
        signature: String(s.signature),
        slot: s.slot,
        blockTime: s.blockTime ?? null,
        error: parseTransactionError(s.err)?.text ?? "Unknown error",
      }));

    const lines: string[] = [];
    const label = input.program === address ? address : `${input.program} (${address})`;
    if (failures.length === 0) {
      lines.push(`No failed transactions for ${label} in the last ${list.length} signature(s).`);
    } else {
      lines.push(`Failed transactions for ${label} (${failures.length} of ${list.length} scanned, newest first):`);
      for (const f of failures) {
        const time = f.blockTime !== null ? ` ${new Date(f.blockTime * 1000).toISOString()}` : "";
        lines.push(`  ${f.signature}`, `    slot ${f.slot}${time}: ${f.error}`);
      }
      lines.push("", "Run `solana-dx tx <signature>` for details.");
    }
    return ok(lines.join("\n"), { program: input.program, address, scanned: list.length, failures });
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const txTools: ToolDefinition<any>[] = [txExplainTool, txFailuresTool];
