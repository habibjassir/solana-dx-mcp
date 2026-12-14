// Recent transactions of a program with a status filter (read-only RPC).
import { ToolInputError, ok } from "../mcp/types.ts";
import type { ToolDefinition } from "../mcp/types.ts";
import { getSignaturesForAddress } from "../rpc/client.ts";
import { parsePubkey } from "../solana/pubkey.ts";
import { parseTransactionError } from "../solana/tx-error.ts";
import { loadProgram, rpcCall, rpcFromContext, rpcUrlProperty, suggestPrograms, workspaceProperty } from "./common.ts";

const SIGNATURE_SCAN = 200;

type Status = "all" | "success" | "failed";

interface RecentTransaction {
  signature: string;
  slot: number;
  blockTime: number | null;
  status: "success" | "failed";
  error?: string;
}

function isAddress(text: string): boolean {
  try {
    parsePubkey(text);
    return true;
  } catch {
    return false;
  }
}

export const txRecentTool: ToolDefinition<{ program: string; status?: Status; limit?: number; workspace?: string; rpcUrl?: string }> = {
  name: "tx_recent",
  title: "Recent transactions",
  description:
    "Lists the most recent transactions that involve a program (workspace program name or address), newest first, scanning its last 200 signatures over read-only RPC. Filter by status: all, success or failed. Use tx_explain on a signature for details.",
  inputSchema: {
    type: "object",
    properties: {
      program: { type: "string", minLength: 1, maxLength: 64, description: "Workspace program name or program address (base58)." },
      status: { type: "string", enum: ["all", "success", "failed"], default: "all", description: "Which transactions to list (default all)." },
      limit: { type: "integer", minimum: 1, maximum: 50, default: 10, description: "Maximum number of transactions to list (1-50, default 10)." },
      workspace: workspaceProperty,
      rpcUrl: rpcUrlProperty,
    },
    required: ["program"],
    additionalProperties: false,
  },
  cli: { command: "recent", positional: ["program"], suggest: { program: suggestPrograms } },
  async handler(input, ctx) {
    const limit = input.limit ?? 10;
    const status: Status = input.status ?? "all";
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
    const transactions: RecentTransaction[] = [];
    for (const s of list) {
      if (s === null || typeof s !== "object") continue;
      const failed = s.err !== null && s.err !== undefined;
      if ((status === "success" && failed) || (status === "failed" && !failed)) continue;
      const tx: RecentTransaction = { signature: String(s.signature), slot: s.slot, blockTime: s.blockTime ?? null, status: failed ? "failed" : "success" };
      if (failed) tx.error = parseTransactionError(s.err)?.text ?? "Unknown error";
      transactions.push(tx);
      if (transactions.length >= limit) break;
    }

    const label = input.program === address ? address : `${input.program} (${address})`;
    const lines: string[] = [];
    if (transactions.length === 0) {
      const what = status === "all" ? "transactions" : status === "success" ? "successful transactions" : "failed transactions";
      lines.push(`No ${what} for ${label} in the last ${list.length} signature(s).`);
    } else {
      lines.push(`Recent transactions for ${label} (${transactions.length} of ${list.length} scanned, status ${status}, newest first):`);
      for (const t of transactions) {
        lines.push(`  ${t.status === "failed" ? "failed " : "success"} slot ${t.slot} ${t.signature}${t.error !== undefined ? `: ${t.error}` : ""}`);
      }
      lines.push("", "Run `solana-dx tx <signature>` for details.");
    }
    return ok(lines.join("\n"), { program: input.program, address, status, scanned: list.length, transactions });
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const recentTools: ToolDefinition<any>[] = [txRecentTool];
