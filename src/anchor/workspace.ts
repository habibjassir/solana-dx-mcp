// Anchor workspace discovery. Reads Anchor.toml and lists target/idl/*.json.
// Never opens keypair files (target/deploy/*-keypair.json) or the provider wallet.
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { parseToml } from "./toml.ts";
import type { TomlValue } from "./toml.ts";

export interface AnchorProgramRef {
  name: string;
  addresses: Record<string, string>;
  idlPath?: string;
}

export interface AnchorWorkspace {
  root: string;
  provider?: { cluster?: string; wallet?: string };
  programs: AnchorProgramRef[];
  /** Entries skipped for safety (invalid program names, IDL files that escape target/idl). Omitted when empty. */
  warnings?: string[];
}

const ANCHOR_TOML = "Anchor.toml";

/** Program names allowed as IDL file stems; anything else could traverse out of target/idl. */
export const PROGRAM_NAME_RE = /^[A-Za-z0-9_-]+$/;

/** Largest IDL file the server will open. */
export const MAX_IDL_BYTES = 16 * 1024 * 1024;

/** True when `child` is `parent` itself or lies below it (cross-platform, no `..` escape). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function safeRealpath(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

/**
 * Checks that `candidate` is a regular file (not a symlink) directly inside `idlDir`, whose real
 * location stays inside `realIdlDir`, and that it is not larger than MAX_IDL_BYTES.
 */
export async function isSafeIdlFile(idlDir: string, realIdlDir: string, candidate: string): Promise<boolean> {
  const resolved = path.resolve(candidate);
  if (path.dirname(resolved) !== path.resolve(idlDir) || !isInside(idlDir, resolved)) return false;
  try {
    const info = await lstat(resolved);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_IDL_BYTES) return false;
  } catch {
    return false;
  }
  const real = await safeRealpath(resolved);
  return real !== null && isInside(realIdlDir, real);
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function asTable(value: TomlValue | undefined): Record<string, TomlValue> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

export async function findWorkspaceRoot(startDir: string): Promise<string | null> {
  let dir = path.resolve(startDir);
  for (;;) {
    if (await isFile(path.join(dir, ANCHOR_TOML))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function loadWorkspace(root: string): Promise<AnchorWorkspace> {
  const absRoot = path.resolve(root);
  const tomlPath = path.join(absRoot, ANCHOR_TOML);
  let text: string;
  try {
    text = await readFile(tomlPath, "utf8");
  } catch {
    throw new Error(`Cannot read ${ANCHOR_TOML} in ${absRoot}.`);
  }
  let config: Record<string, TomlValue>;
  try {
    config = parseToml(text);
  } catch (err) {
    throw new Error(`Invalid ${ANCHOR_TOML}: ${(err as Error).message}`, { cause: err });
  }

  const workspace: AnchorWorkspace = { root: absRoot, programs: [] };

  const providerTable = asTable(config["provider"]);
  if (providerTable) {
    const provider: { cluster?: string; wallet?: string } = {};
    const cluster = providerTable["cluster"];
    const wallet = providerTable["wallet"];
    if (typeof cluster === "string") provider.cluster = cluster;
    if (typeof wallet === "string") provider.wallet = wallet; // reported only, never read
    workspace.provider = provider;
  }

  const warnings: string[] = [];
  const byName = new Map<string, AnchorProgramRef>();
  const ref = (name: string): AnchorProgramRef => {
    let r = byName.get(name);
    if (!r) {
      r = { name, addresses: {} };
      byName.set(name, r);
    }
    return r;
  };

  const programsTable = asTable(config["programs"]);
  if (programsTable) {
    for (const [cluster, entries] of Object.entries(programsTable)) {
      const table = asTable(entries);
      if (!table) continue;
      for (const [name, value] of Object.entries(table)) {
        if (!PROGRAM_NAME_RE.test(name)) {
          warnings.push(`Skipped program ${JSON.stringify(name)} in [programs.${cluster}]: names may only contain letters, digits, "_" and "-".`);
          continue;
        }
        // `name = "<address>"` or `name = { address = "<address>", idl = "..." }`.
        // An explicit `idl` path is never read: IDLs are only loaded from target/idl/<name>.json.
        const address = typeof value === "string" ? value : asTable(value)?.["address"];
        if (typeof address === "string") ref(name).addresses[cluster] = address;
      }
    }
  }

  const idlDir = path.join(absRoot, "target", "idl");
  // target/idl must really live inside the workspace (no symlinked directory pointing elsewhere).
  let realIdlDir: string | null = null;
  if (await isDirectory(idlDir)) {
    const realRoot = await safeRealpath(absRoot);
    const realDir = await safeRealpath(idlDir);
    if (realRoot !== null && realDir !== null && isInside(realRoot, realDir)) realIdlDir = realDir;
    else warnings.push("Ignored target/idl: it resolves outside the workspace.");
  }

  if (realIdlDir !== null) {
    const files = await readdir(idlDir);
    for (const file of files) {
      if (path.extname(file).toLowerCase() !== ".json") continue;
      const stem = path.basename(file, path.extname(file));
      if (!PROGRAM_NAME_RE.test(stem)) {
        warnings.push(`Skipped target/idl/${JSON.stringify(file)}: names may only contain letters, digits, "_" and "-".`);
        continue;
      }
      if (isKeypairStem(stem)) {
        warnings.push(`Skipped target/idl/${file}: keypair file names are never read.`);
        continue;
      }
      const full = path.join(idlDir, file);
      if (!(await isSafeIdlFile(idlDir, realIdlDir, full))) {
        if (await isFile(full)) warnings.push(`Skipped target/idl/${file}: not a regular file inside target/idl, or larger than 16 MiB.`);
        continue;
      }
      ref(stem);
    }

    for (const program of byName.values()) {
      const candidate = path.join(idlDir, `${program.name}.json`);
      if (!isKeypairStem(program.name) && await isSafeIdlFile(idlDir, realIdlDir, candidate)) program.idlPath = candidate;
    }
  }

  workspace.programs = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (warnings.length > 0) workspace.warnings = warnings;
  return workspace;
}

export async function resolveWorkspace(
  ctx: { cwd: string; env: Readonly<Record<string, string | undefined>> },
  override?: string,
): Promise<AnchorWorkspace> {
  const hint =
    "Hint: run from inside an Anchor project (a directory containing Anchor.toml), pass a workspace path, or set SOLANA_DX_WORKSPACE.";
  const envValue = ctx.env["SOLANA_DX_WORKSPACE"];
  const explicit = override !== undefined && override !== "" ? override : envValue !== undefined && envValue !== "" ? envValue : undefined;

  if (explicit !== undefined) {
    let start = path.resolve(ctx.cwd, explicit);
    if (await isFile(start)) start = path.dirname(start);
    const root = (await isDirectory(start)) ? await findWorkspaceRoot(start) : null;
    if (root === null) {
      const source = override !== undefined && override !== "" ? "the given workspace path" : "SOLANA_DX_WORKSPACE";
      throw new Error(`No Anchor workspace found at ${start} (from ${source}). ${hint}`);
    }
    return loadWorkspace(root);
  }

  const root = await findWorkspaceRoot(ctx.cwd);
  if (root === null) throw new Error(`No Anchor workspace found from ${path.resolve(ctx.cwd)} or its parent directories. ${hint}`);
  return loadWorkspace(root);
}

/** `id` and `*-keypair` are Solana keypair file names; such files are never opened. */
function isKeypairStem(stem: string): boolean {
  const lower = stem.toLowerCase();
  return lower === "id" || lower.endsWith("-keypair");
}
