// Shared helpers for tool definitions (frozen for wave 2).
import { loadIdl } from "../anchor/idl.ts";
import type { Idl } from "../anchor/idl-types.ts";
import { resolveWorkspace } from "../anchor/workspace.ts";
import type { AnchorProgramRef, AnchorWorkspace } from "../anchor/workspace.ts";
import { ToolInputError } from "../mcp/types.ts";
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
  const idl = await asInputErrors(() => loadIdl(program.idlPath as string));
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
