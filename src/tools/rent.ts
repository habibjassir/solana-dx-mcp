// Rent-exempt minimum, from a byte count or from an IDL account's estimated space.
import { accountSpace } from "../anchor/idl-size.ts";
import type { SpaceReport } from "../anchor/idl-size.ts";
import { DEFAULT_RENT, lamportsToSol, MAX_PERMITTED_DATA_LENGTH, rentExemptMinimum } from "../solana/rent.ts";
import { ok, ToolInputError } from "../mcp/types.ts";
import type { ToolContext, ToolDefinition } from "../mcp/types.ts";
import { createRpcClient, getMinimumBalanceForRentExemption, rpcUrlFromEnv } from "../rpc/client.ts";
import { RpcError } from "../rpc/types.ts";
import type { RpcClient } from "../rpc/types.ts";
import { asInputErrors, loadProgram, rpcUrlProperty, suggestPrograms, workspaceProperty } from "./common.ts";

type RentSource = "auto" | "rpc" | "estimate";

/** Short timeout for source "auto": a missing validator must not slow the answer down. */
export const AUTO_RPC_TIMEOUT_MS = 1500;

interface RentInput {
  bytes?: number;
  program?: string;
  account?: string;
  dynamicBytes?: number;
  workspace?: string;
  source?: RentSource;
  rpcUrl?: string;
}

/** Builds the RPC client like rpcFromContext, with an optional timeout; a bad URL becomes a ToolInputError. */
function rentRpcClient(ctx: ToolContext, rpcUrl: string | undefined, timeoutMs?: number): Promise<RpcClient> {
  return asInputErrors(() => {
    const url = rpcUrl !== undefined && rpcUrl.trim() !== "" ? rpcUrlFromEnv({ SOLANA_DX_RPC_URL: rpcUrl }) : rpcUrlFromEnv(ctx.env);
    return createRpcClient(url, timeoutMs === undefined ? {} : { timeoutMs });
  });
}

/** Asks the validator for the rent-exempt minimum; rejects with RpcError on failure or an unexpected answer. */
async function rpcRent(client: RpcClient, dataLen: number): Promise<number> {
  const value = await getMinimumBalanceForRentExemption(client, dataLen);
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RpcError(`RPC endpoint at ${client.url} returned an unexpected rent value`);
  }
  return value;
}

const accountKey = (s: string): string => s.toLowerCase().replace(/[-_\s]/g, "");

export const rentTool: ToolDefinition<RentInput> = {
  name: "rent_calculate",
  title: "Rent-exempt minimum",
  description:
    "Computes the rent-exempt minimum balance (lamports and SOL) for an account, either from a data length in bytes or from an Anchor IDL account's " +
    "estimated space. By default asks the local validator (getMinimumBalanceForRentExemption) and falls back to an offline estimate with the " +
    "default rent parameters when no validator answers; source picks rpc only or estimate only.",
  inputSchema: {
    type: "object",
    properties: {
      bytes: {
        type: "integer",
        minimum: 0,
        maximum: MAX_PERMITTED_DATA_LENGTH,
        description: "Account data length in bytes (without the 128-byte storage overhead). Use this or program + account, not both.",
      },
      program: { type: "string", minLength: 1, description: "Workspace program whose IDL defines the account (use together with account)." },
      account: { type: "string", minLength: 1, description: "Account type name from the IDL, e.g. Counter (use together with program)." },
      dynamicBytes: {
        type: "integer",
        minimum: 0,
        maximum: MAX_PERMITTED_DATA_LENGTH,
        description:
          "Extra bytes to add to the fixed size for dynamic fields (String, Vec, bytes), e.g. the expected string length; account mode only. Defaults to 0.",
      },
      workspace: workspaceProperty,
      source: {
        type: "string",
        enum: ["auto", "rpc", "estimate"],
        description:
          "Where the value comes from: auto (default) asks the RPC and falls back to the estimate if it is unreachable; rpc fails if the RPC does not answer; estimate never calls the RPC.",
      },
      rpcUrl: rpcUrlProperty,
    },
    additionalProperties: false,
  },
  cli: {
    command: "rent",
    positional: ["bytes"],
    suggest: { program: suggestPrograms },
  },
  async handler(input, ctx) {
    const byBytes = input.bytes !== undefined;
    const byAccount = input.program !== undefined || input.account !== undefined;
    if (byBytes && byAccount) {
      throw new ToolInputError("Pass either bytes, or program and account, not both.");
    }
    if (!byBytes && !byAccount) {
      throw new ToolInputError("Pass bytes (e.g. 165), or program and account (e.g. program counter, account Counter).");
    }

    const notes: string[] = [];
    let dataLen: number;
    let space: SpaceReport | undefined;

    if (byBytes) {
      if (input.dynamicBytes !== undefined) {
        throw new ToolInputError("dynamicBytes only applies with program and account; with bytes, include those bytes in bytes.");
      }
      dataLen = input.bytes as number;
    } else {
      if (input.program === undefined || input.account === undefined) {
        throw new ToolInputError(`Pass both program and account (missing ${input.program === undefined ? "program" : "account"}).`);
      }
      const loaded = await loadProgram(ctx, input.program, input.workspace);
      const wanted = input.account;
      const known = loaded.idl.accounts ?? [];
      const match = known.find((a) => a.name === wanted) ?? known.find((a) => accountKey(a.name) === accountKey(wanted));
      const report = await asInputErrors(() => accountSpace(loaded.idl, match?.name ?? wanted));
      space = report;
      if (report.total !== null) {
        dataLen = report.total;
        if (input.dynamicBytes !== undefined) notes.push(`${report.account} has a fixed size, so dynamicBytes was ignored.`);
      } else {
        dataLen = report.fixed + (input.dynamicBytes ?? 0);
        if (report.dynamicFields.length > 0) {
          const fields = report.dynamicFields.map((f) => `${f.path}: ${f.type}`).join(", ");
          notes.push(
            `${report.account} has dynamic fields (${fields}); the size is the fixed ${report.fixed} bytes (including 4-byte length prefixes) ` +
              `plus dynamicBytes=${input.dynamicBytes ?? 0}. Pass dynamicBytes with the expected content length to include them.`,
          );
        }
      }
      notes.push(...report.warnings);
    }

    const estimate = await asInputErrors(() => rentExemptMinimum(dataLen));
    const mode: RentSource = input.source ?? "auto";
    let fromRpc: { lamports: number; url: string } | undefined;
    if (mode === "rpc") {
      const client = await rentRpcClient(ctx, input.rpcUrl);
      try {
        fromRpc = { lamports: await rpcRent(client, dataLen), url: client.url };
      } catch (err) {
        if (err instanceof RpcError) throw new ToolInputError(err.message);
        throw err;
      }
    } else if (mode === "auto") {
      const client = await rentRpcClient(ctx, input.rpcUrl, AUTO_RPC_TIMEOUT_MS);
      try {
        fromRpc = { lamports: await rpcRent(client, dataLen), url: client.url };
      } catch (err) {
        if (!(err instanceof RpcError)) throw err;
        // No validator (or an unusable answer): fall back to the estimate.
      }
    }
    if (fromRpc && fromRpc.lamports !== estimate) {
      notes.push(
        `The validator reports ${fromRpc.lamports} lamports, the default-parameter estimate is ${estimate} lamports: ` +
          "the cluster's rent parameters differ from the defaults.",
      );
    }

    const lamports = fromRpc ? fromRpc.lamports : estimate;
    const sol = lamportsToSol(lamports);
    const origin = fromRpc ? `(from the validator at ${fromRpc.url})` : "(estimated with default rent parameters)";
    const lines = [`${lamports} lamports (${sol} SOL) for ${dataLen} bytes of data ${origin}`];
    if (space) {
      lines.push(
        `account ${space.account}: discriminator ${space.discriminator} + fields = fixed ${space.fixed} bytes` +
          (space.total === null ? `, plus ${input.dynamicBytes ?? 0} dynamic bytes` : ""),
      );
    }
    if (!fromRpc) lines.push(`rent: ${DEFAULT_RENT.lamportsPerByteYear} lamports/byte-year x ${DEFAULT_RENT.exemptionThreshold} years, 128-byte overhead`);
    for (const note of notes) lines.push(`note: ${note}`);

    const structured: Record<string, unknown> = {
      dataLen,
      lamports,
      sol,
      estimated: !fromRpc,
      source: fromRpc ? "rpc" : "estimate",
      rentParams: { lamportsPerByteYear: DEFAULT_RENT.lamportsPerByteYear, exemptionThreshold: DEFAULT_RENT.exemptionThreshold },
    };
    if (fromRpc) structured["rpcUrl"] = fromRpc.url;
    if (space) structured["space"] = space;
    structured["notes"] = notes;
    return ok(`${lines.join("\n")}\n`, structured);
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const rentTools: ToolDefinition<any>[] = [rentTool];
