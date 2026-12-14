// account_decode: fetch an account over RPC and decode it (workspace Anchor IDL, SPL Token, or raw bytes).
import { BorshDecodeError, BUDGET_WARNING, capText, decodeAccountData } from "../anchor/borsh.ts";
import type { DecodedValue } from "../anchor/decoded-types.ts";
import { ToolInputError, ok } from "../mcp/types.ts";
import type { ToolDefinition } from "../mcp/types.ts";
import { displayRpcUrl, getAccountInfo, getMinimumBalanceForRentExemption } from "../rpc/client.ts";
import type { RpcAccountInfo } from "../rpc/types.ts";
import { KNOWN_PROGRAMS, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../solana/program-errors.ts";
import { parsePubkey } from "../solana/pubkey.ts";
import { lamportsToSol } from "../solana/rent.ts";
import { decodeMint, decodeTokenAccount, MINT_SIZE, TOKEN_ACCOUNT_SIZE } from "../solana/spl-token.ts";
import { asInputErrors, loadWorkspaceIdls, rpcCall, rpcFromContext, rpcUrlProperty, workspaceProperty } from "./common.ts";

interface AccountDecodeInput {
  address: string;
  workspace?: string;
  rpcUrl?: string;
}

/** Bytes shown in the raw hex preview. */
export const RAW_PREVIEW_BYTES = 256;

type Decoded =
  | { kind: "anchor"; program: string; account: string; value: DecodedValue; extraBytes: number; warnings: string[] }
  | { kind: "spl-token-mint" | "spl-token-account"; value: Record<string, DecodedValue> };

function badResponse(why: string): never {
  throw new ToolInputError(`unexpected RPC response: ${why}`);
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Checks the shape of an account returned by RPC before any of it is trusted. */
export function validateAccountInfo(raw: unknown): RpcAccountInfo {
  if (typeof raw !== "object" || raw === null) return badResponse("account is not an object");
  const info = raw as Record<string, unknown>;
  const data = info["data"];
  if (!Array.isArray(data) || data.length !== 2 || typeof data[0] !== "string" || data[1] !== "base64") {
    return badResponse('account data is not a [base64 string, "base64"] pair');
  }
  if (!isCount(info["lamports"])) return badResponse("lamports is not a non-negative safe integer");
  if (info["space"] !== undefined && !isCount(info["space"])) return badResponse("space is not a non-negative safe integer");
  const owner = info["owner"];
  if (typeof owner !== "string") return badResponse("owner is not a string");
  try {
    parsePubkey(owner);
  } catch {
    return badResponse("owner is not a valid address");
  }
  if (typeof info["executable"] !== "boolean") return badResponse("executable is not a boolean");
  return raw as RpcAccountInfo;
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

function isScalar(v: DecodedValue): v is null | boolean | number | string {
  return v === null || typeof v !== "object";
}

function scalarText(v: null | boolean | number | string): string {
  return v === null ? "null" : String(v);
}

/** Indented "key: value" lines; nested objects and arrays go one level deeper. */
export function formatValue(value: DecodedValue, indent = "  "): string[] {
  if (isScalar(value)) return [`${indent}${scalarText(value)}`];
  const lines: string[] = [];
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}[]`];
    for (const item of value) {
      if (isScalar(item)) lines.push(`${indent}- ${scalarText(item)}`);
      else {
        lines.push(`${indent}-`);
        lines.push(...formatValue(item, `${indent}  `));
      }
    }
    return lines;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return [`${indent}{}`];
  for (const [key, item] of entries) {
    if (isScalar(item)) lines.push(`${indent}${key}: ${scalarText(item)}`);
    else if (Array.isArray(item) && item.length > 0 && item.every(isScalar)) {
      lines.push(`${indent}${key}: [${item.map((x) => scalarText(x as null | boolean | number | string)).join(", ")}]`);
    } else {
      lines.push(`${indent}${key}:`);
      lines.push(...formatValue(item, `${indent}  `));
    }
  }
  return lines;
}

function decodeSplToken(owner: string, data: Uint8Array): Decoded | null {
  if (owner !== TOKEN_PROGRAM_ID && owner !== TOKEN_2022_PROGRAM_ID) return null;
  // Classic Token accounts have exact sizes; Token-2022 may append extensions after the base layout.
  if (owner === TOKEN_PROGRAM_ID && data.length !== MINT_SIZE && data.length !== TOKEN_ACCOUNT_SIZE) return null;
  const mint = decodeMint(data);
  if (mint) return { kind: "spl-token-mint", value: { ...mint } };
  const account = decodeTokenAccount(data);
  if (account) return { kind: "spl-token-account", value: { ...account } };
  return null;
}

export const accountDecodeTool: ToolDefinition<AccountDecodeInput> = {
  name: "account_decode",
  title: "Decode an account",
  description:
    "Fetches one account over JSON-RPC (the local validator at http://127.0.0.1:8899 by default) and decodes its data: with the local " +
    "Anchor workspace IDL when the owner is a workspace program, as an SPL Token / Token-2022 mint or token account when owned by a token " +
    "program, otherwise as a raw hex preview. Also reports lamports, SOL, owner (with its program name), executable, data size and whether " +
    "the balance meets the rent-exempt minimum. A missing account is reported as exists: false. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      address: {
        type: "string",
        minLength: 32,
        maxLength: 44,
        description: "Base58 address of the account to fetch and decode.",
      },
      workspace: workspaceProperty,
      rpcUrl: rpcUrlProperty,
    },
    required: ["address"],
    additionalProperties: false,
  },
  cli: { command: "account", positional: ["address"] },
  async handler(input, ctx) {
    const address = input.address.trim();
    await asInputErrors(() => parsePubkey(address));
    const rpc = await rpcFromContext(ctx, input.rpcUrl);
    const { slot, value: rawInfo } = await rpcCall(() => getAccountInfo(rpc, address));
    const shownUrl = displayRpcUrl(rpc.url);
    const info = rawInfo === null ? null : validateAccountInfo(rawInfo);

    if (info === null) {
      const text = `Account ${address} not found at slot ${slot} (${shownUrl}).\n`;
      return ok(text, { address, slot, exists: false });
    }

    const data = new Uint8Array(Buffer.from(info.data[0], "base64"));
    const space = info.space ?? data.length;
    const rentExemptMinimum = await rpcCall(() => getMinimumBalanceForRentExemption(rpc, space));
    const rentExempt = info.lamports >= rentExemptMinimum;
    const sol = Number.isSafeInteger(info.lamports) && info.lamports >= 0 ? lamportsToSol(info.lamports) : null;

    const idls = await loadWorkspaceIdls(ctx, input.workspace);
    const workspaceProgram = idls.get(info.owner);
    const ownerName = workspaceProgram?.program.name ?? KNOWN_PROGRAMS.get(info.owner);

    const notes: string[] = [];
    let decoded: Decoded | null = null;
    if (!info.executable && workspaceProgram) {
      try {
        const result = decodeAccountData(workspaceProgram.idl, data);
        if (result) {
          decoded = {
            kind: "anchor",
            program: workspaceProgram.program.name,
            account: result.account,
            value: result.value,
            extraBytes: result.extraBytes,
            warnings: result.warnings,
          };
        } else {
          notes.push(`no account discriminator of the ${workspaceProgram.program.name} IDL matches the data`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const prefix = err instanceof BorshDecodeError ? "the data does not match" : "the data could not be decoded with";
        notes.push(`${prefix} the ${workspaceProgram.program.name} IDL layout: ${reason}`);
      }
    }
    if (!decoded && !info.executable) decoded = decodeSplToken(info.owner, data);

    const structured: Record<string, unknown> = {
      address,
      slot,
      exists: true,
      lamports: info.lamports,
    };
    if (sol !== null) structured["sol"] = sol;
    structured["owner"] = info.owner;
    if (ownerName !== undefined) structured["ownerName"] = ownerName;
    structured["executable"] = info.executable;
    structured["space"] = space;
    structured["rentExemptMinimum"] = rentExemptMinimum;
    structured["rentExempt"] = rentExempt;

    const lines: string[] = [`Account ${address} (slot ${slot})`];
    lines.push(`  lamports:   ${info.lamports}${sol !== null ? ` (${sol} SOL)` : ""}`);
    lines.push(`  owner:      ${info.owner}${ownerName !== undefined ? ` (${ownerName})` : ""}`);
    lines.push(`  executable: ${info.executable ? "yes" : "no"}`);
    lines.push(`  space:      ${space} bytes`);
    lines.push(
      `  rent:       ${rentExempt ? "rent-exempt" : "NOT rent-exempt"} (minimum ${rentExemptMinimum} lamports` +
        `${Number.isSafeInteger(rentExemptMinimum) && rentExemptMinimum >= 0 ? ` = ${lamportsToSol(rentExemptMinimum)} SOL` : ""})`,
    );

    if (decoded) {
      structured["decoded"] = decoded;
      if (decoded.kind === "anchor") {
        lines.push(`Decoded: ${decoded.program}::${decoded.account} (Anchor IDL)`);
        lines.push(...formatValue(decoded.value));
        if (decoded.extraBytes > 0) lines.push(`  (${decoded.extraBytes} unused byte(s) after the decoded value)`);
        for (const warning of decoded.warnings) lines.push(`warning: ${warning}`);
      } else {
        lines.push(`Decoded: ${decoded.kind === "spl-token-mint" ? "SPL Token mint" : "SPL Token account"}`);
        lines.push(...formatValue(decoded.value));
      }
    } else {
      const preview = data.subarray(0, RAW_PREVIEW_BYTES);
      const truncated = data.length > RAW_PREVIEW_BYTES;
      structured["raw"] = { length: data.length, hexPreview: toHex(preview), truncated };
      lines.push(`Raw data: ${data.length} bytes${truncated ? ` (first ${RAW_PREVIEW_BYTES} shown)` : ""}`);
      for (let i = 0; i < preview.length; i += 32) {
        lines.push(`  ${i.toString(16).padStart(4, "0")}  ${toHex(preview.subarray(i, i + 32))}`);
      }
      if (!info.executable && !workspaceProgram && info.owner !== TOKEN_PROGRAM_ID && info.owner !== TOKEN_2022_PROGRAM_ID) {
        notes.push("the owner is not a workspace program with an IDL nor a token program, so the data is shown raw");
      }
    }
    if (decoded?.kind === "anchor" && decoded.warnings.includes(BUDGET_WARNING)) structured["truncated"] = true;
    if (notes.length > 0) structured["notes"] = notes;
    for (const note of notes) lines.push(`note: ${note}`);
    const capped = capText(`${lines.join("\n")}\n`);
    if (capped.truncated) structured["textTruncated"] = true;
    return ok(capped.text, structured);
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const accountTools: ToolDefinition<any>[] = [accountDecodeTool];
