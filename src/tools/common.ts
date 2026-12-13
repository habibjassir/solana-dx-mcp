// Shared helpers for tool definitions (frozen for wave 2).
import { realpath } from "node:fs/promises";
import path from "node:path";
import { loadIdl } from "../anchor/idl.ts";
import type { Idl } from "../anchor/idl-types.ts";
import { isInside, PROGRAM_NAME_RE, resolveWorkspace } from "../anchor/workspace.ts";
import type { AnchorProgramRef, AnchorWorkspace } from "../anchor/workspace.ts";
import { ToolInputError } from "../mcp/types.ts";
import { createRpcClient, rpcUrlFromEnv } from "../rpc/client.ts";
import { RpcError } from "../rpc/types.ts";
import type { RpcClient } from "../rpc/types.ts";
import type { JsonSchema, ToolContext } from "../mcp/types.ts";

/** Optional `workspace` input shared by workspace-aware tools. */
export const workspaceProperty: JsonSchema = {
  type: "string",
  description: "Path to the Anchor workspace (defaults to SOLANA_DX_WORKSPACE, then the nearest Anchor.toml above the working directory).",
};

/** Runs core code and turns its plain Errors into ToolInputError (caller-fixable). */
export async function asInputErrors<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolInputError) throw err;
    throw new ToolInputError(err instanceof Error ? err.message : String(err));
  }
}

export function loadToolWorkspace(ctx: ToolContext, workspace?: string): Promise<AnchorWorkspace> {
  return asInputErrors(() => resolveWorkspace(ctx, workspace));
}

export interface LoadedProgram {
  workspace: AnchorWorkspace;
  program: AnchorProgramRef;
  idl: Idl;
  /** Program address: IDL address, else the provider cluster's address, else the first one in Anchor.toml. */
  address: string | undefined;
}

/** Finds a workspace program by name (case-insensitive, `-` and `_` equivalent) and loads its IDL. */
export async function loadProgram(ctx: ToolContext, name: string, workspace?: string): Promise<LoadedProgram> {
  const ws = await loadToolWorkspace(ctx, workspace);
  const key = (s: string) => s.toLowerCase().replaceAll("-", "_");
  const program = ws.programs.find((p) => key(p.name) === key(name));
  const available = ws.programs.map((p) => p.name).join(", ") || "none";
  if (!program) throw new ToolInputError(`Program "${name}" not found in the workspace. Available: ${available}.`);
  if (!program.idlPath) {
    throw new ToolInputError(`No IDL found for "${program.name}". Run \`anchor build\` to generate target/idl/${program.name}.json.`);
  }
  // Defense in depth: only ever open <root>/target/idl/<name>.json (loadWorkspace already checked
  // the name, symlinks and real paths).
  const idlPath = program.idlPath;
  const idlDir = path.join(ws.root, "target", "idl");
  if (!PROGRAM_NAME_RE.test(program.name) || path.dirname(path.resolve(idlPath)) !== path.resolve(idlDir) || !isInside(idlDir, idlPath)) {
    throw new ToolInputError(`Refusing to load the IDL for "${program.name}": it is not inside target/idl.`);
  }
  // Re-check the real path right before reading: target/idl may have been swapped for a link since loadWorkspace.
  let realIdl: string;
  try {
    realIdl = await realpath(idlPath);
  } catch {
    throw new ToolInputError(`Cannot read the IDL for "${program.name}".`);
  }
  const expectedDir = path.join(await realpath(ws.root), "target", "idl");
  if (path.dirname(realIdl) !== expectedDir) {
    throw new ToolInputError(`Refusing to load the IDL for "${program.name}": it is not inside target/idl.`);
  }
  const idl = await asInputErrors(() => loadIdl(idlPath));
  const cluster = ws.provider?.cluster?.toLowerCase();
  const address =
    idl.address ||
    (cluster ? program.addresses[cluster] : undefined) ||
    Object.values(program.addresses)[0];
  return { workspace: ws, program, idl, address };
}

/** Lists program names for guided-mode suggestions; never throws. */
export async function suggestPrograms(ctx: ToolContext): Promise<string[]> {
  try {
    return (await resolveWorkspace(ctx)).programs.map((p) => p.name);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// RPC helpers (increment 002, frozen for wave 2)

/** Optional `rpcUrl` input shared by RPC tools. */
export const rpcUrlProperty: JsonSchema = {
  type: "string",
  maxLength: 512,
  description:
    "JSON-RPC endpoint, local endpoints only (127.0.0.1, localhost, ::1); remote endpoints are configured with SOLANA_DX_RPC_URL. Defaults to SOLANA_DX_RPC_URL, then http://127.0.0.1:8899.",
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** True when the per-call URL is a loopback endpoint or exactly the one configured in SOLANA_DX_RPC_URL. */
function isAllowedCallUrl(candidate: string, env: ToolContext["env"]): boolean {
  const parsed = new URL(candidate);
  if (LOOPBACK_HOSTS.has(parsed.hostname)) return true;
  const configured = env["SOLANA_DX_RPC_URL"]?.trim();
  if (configured === undefined || configured === "") return false;
  try {
    return new URL(configured).href === parsed.href;
  } catch {
    return false;
  }
}

/**
 * Creates the read-only RPC client for a tool call; a bad URL becomes a ToolInputError.
 * A per-call rpcUrl must be a loopback endpoint or equal to SOLANA_DX_RPC_URL: remote hosts are never chosen by the caller.
 */
export function rpcFromContext(ctx: ToolContext, rpcUrl?: string, options?: { timeoutMs?: number }): Promise<RpcClient> {
  return asInputErrors(() => {
    let url: string;
    if (rpcUrl !== undefined && rpcUrl.trim() !== "") {
      url = rpcUrlFromEnv({ SOLANA_DX_RPC_URL: rpcUrl });
      if (!isAllowedCallUrl(url, ctx.env)) {
        throw new ToolInputError(
          "rpcUrl only accepts local endpoints (127.0.0.1, localhost, ::1) or the URL set in SOLANA_DX_RPC_URL; configure remote endpoints with the SOLANA_DX_RPC_URL environment variable.",
        );
      }
    } else {
      url = rpcUrlFromEnv(ctx.env);
    }
    return createRpcClient(url, options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs });
  });
}

/** Runs an RPC call and turns RpcError into ToolInputError (the caller can fix it: start the validator, check the URL). */
export async function rpcCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof RpcError) throw new ToolInputError(err.message);
    throw err;
  }
}

/**
 * Maps program addresses to loaded workspace IDLs. Never throws: programs whose IDL cannot be loaded,
 * or no workspace at all, simply have no entry.
 */
export async function loadWorkspaceIdls(ctx: ToolContext, workspace?: string): Promise<Map<string, LoadedProgram>> {
  const out = new Map<string, LoadedProgram>();
  let ws: AnchorWorkspace;
  try {
    ws = await resolveWorkspace(ctx, workspace);
  } catch {
    return out;
  }
  for (const program of ws.programs) {
    if (!program.idlPath) continue;
    try {
      const loaded = await loadProgram(ctx, program.name, ws.root);
      const addresses = new Set<string>([...Object.values(program.addresses), ...(loaded.idl.address ? [loaded.idl.address] : [])]);
      for (const address of addresses) if (!out.has(address)) out.set(address, loaded);
    } catch {
      // Skip programs whose IDL is unreadable; callers fall back to raw data.
    }
  }
  return out;
}
