// `solana-dx validator`: runs a local solana-test-validator in Docker (ADR-002).
// CLI only, never an MCP tool: the MCP server stays read-only.
// Workspace programs are mounted one read-only .so file at a time; keypairs and target/deploy are never mounted or read.
import { spawn } from "node:child_process";
import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRAM_NAME_RE, isInside, resolveWorkspace } from "../anchor/workspace.ts";
import { ToolInputError } from "../mcp/types.ts";
import type { ToolContext } from "../mcp/types.ts";
import { EXIT_OK, EXIT_TOOL_ERROR, EXIT_USAGE } from "./run.ts";

export interface ValidatorOptions {
  image: string;
  port: number;
  workspace?: string;
  programs: boolean;
  detach: boolean;
  name: string;
  extraArgs: string[];
}

export interface ValidatorProgram {
  name: string;
  address: string;
  soPath: string;
}

export interface ValidatorIO {
  stdout(text: string): void;
  stderr(text: string): void;
}

export const DEFAULT_VALIDATOR_IMAGE = "ghcr.io/habibjassir/solana-dx-validator:4.5.0";
export const DEFAULT_VALIDATOR_PORT = 8899;
export const DEFAULT_VALIDATOR_NAME = "solana-dx-validator";
/** Faucet port inside and outside the container. */
export const FAUCET_PORT = 9900;

const CONTAINER_RPC_PORT = 8899;
const CONTAINER_WS_PORT = 8900;
const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const BASE58_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const VALIDATOR_USAGE = `Usage: solana-dx validator [options] [-- <solana-test-validator args>]

Runs solana-test-validator in Docker with the workspace programs preloaded.
RPC on http://127.0.0.1:<port>, WebSocket on <port>+1, faucet on ${FAUCET_PORT} (all bound to 127.0.0.1).
The ledger is reset on every start. Press Ctrl+C to stop; the container is removed.

Options:
  --image <ref>        Docker image (default: ${DEFAULT_VALIDATOR_IMAGE})
  --port <n>           Host RPC port (default: ${DEFAULT_VALIDATOR_PORT}); WebSocket uses <n>+1
  --workspace <path>   Anchor workspace (default: SOLANA_DX_WORKSPACE or the current directory)
  --no-programs        Do not load workspace programs
  --detach             Run in the background (stop with: docker stop <name>)
  --name <name>        Container name (default: ${DEFAULT_VALIDATOR_NAME})
  -h, --help           Show this help
`;

function takeValue(argv: string[], i: number, flag: string): string {
  const value = argv[i + 1];
  if (value === undefined || value === "--") throw new ToolInputError(`${flag} needs a value.`);
  return value;
}

/** Parses `solana-dx validator` arguments (without the "validator" word). Throws ToolInputError on bad input. */
export function parseValidatorArgs(argv: string[]): ValidatorOptions {
  const opts: ValidatorOptions = {
    image: DEFAULT_VALIDATOR_IMAGE,
    port: DEFAULT_VALIDATOR_PORT,
    programs: true,
    detach: false,
    name: DEFAULT_VALIDATOR_NAME,
    extraArgs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    if (raw === "--") {
      opts.extraArgs = argv.slice(i + 1);
      break;
    }
    // Accept both "--flag value" and "--flag=value".
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);
    const value = (): string => {
      if (inline !== undefined) {
        if (inline === "") throw new ToolInputError(`${flag} needs a value.`);
        return inline;
      }
      const v = takeValue(argv, i, flag);
      i++;
      return v;
    };
    const noValue = (): void => {
      if (inline !== undefined) throw new ToolInputError(`${flag} does not take a value.`);
    };
    switch (flag) {
      case "--image": {
        const image = value();
        if (image.startsWith("-") || /\s/.test(image)) throw new ToolInputError(`Invalid --image: ${JSON.stringify(image)}.`);
        opts.image = image;
        break;
      }
      case "--port": {
        const text = value();
        const port = /^\d+$/.test(text) ? Number(text) : Number.NaN;
        if (!Number.isInteger(port) || port < 1 || port > 65534) {
          throw new ToolInputError(`Invalid --port: ${JSON.stringify(text)}. Use an integer from 1 to 65534 (the WebSocket uses port + 1).`);
        }
        if (port === FAUCET_PORT || port + 1 === FAUCET_PORT) {
          throw new ToolInputError(`Invalid --port: ${port}. Ports ${port} and ${port + 1} must not overlap the faucet port ${FAUCET_PORT}.`);
        }
        opts.port = port;
        break;
      }
      case "--workspace": {
        const ws = value();
        opts.workspace = ws;
        break;
      }
      case "--name": {
        const name = value();
        if (!CONTAINER_NAME_RE.test(name)) {
          throw new ToolInputError(`Invalid --name: ${JSON.stringify(name)}. Use letters, digits, "_", "." and "-", starting with a letter or digit.`);
        }
        opts.name = name;
        break;
      }
      case "--no-programs":
        noValue();
        opts.programs = false;
        break;
      case "--detach":
      case "-d":
        noValue();
        opts.detach = true;
        break;
      default:
        throw new ToolInputError(
          raw.startsWith("-")
            ? `Unknown option: ${raw}. Pass solana-test-validator options after "--".`
            : `Unexpected argument: ${raw}. Pass solana-test-validator arguments after "--".`,
        );
    }
  }
  return opts;
}

/** Pure: the full `docker` argument list for `solana-dx validator`. */
export function buildDockerArgs(opts: ValidatorOptions, seccompPath: string, programs: ValidatorProgram[]): string[] {
  const args = ["run", "--rm", "--init"];
  if (opts.detach) args.push("--detach");
  args.push(
    "--name", opts.name,
    "-p", `127.0.0.1:${opts.port}:${CONTAINER_RPC_PORT}`,
    "-p", `127.0.0.1:${opts.port + 1}:${CONTAINER_WS_PORT}`,
    "-p", `127.0.0.1:${FAUCET_PORT}:${FAUCET_PORT}`,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--security-opt", `seccomp=${seccompPath}`,
  );
  for (const p of programs) args.push("--mount", `type=bind,source=${p.soPath},target=/programs/${p.name}.so,readonly`);
  args.push(opts.image);
  for (const p of programs) args.push("--bpf-program", p.address, `/programs/${p.name}.so`);
  args.push(...opts.extraArgs);
  return args;
}

/** True when `p` can be used as a `--mount source=` value: no "," or "=", and ":" only as a Windows drive-letter prefix. */
export function isMountSafePath(p: string): boolean {
  if (p.includes(",") || p.includes("=")) return false;
  const rest = /^[A-Za-z]:[\\/]/.test(p) ? p.slice(2) : p;
  return !rest.includes(":");
}

interface CollectedPrograms {
  programs: ValidatorProgram[];
  skipped: string[];
}

/** Returns the real path of `candidate` when it is a regular file (not a symlink) inside `realDeployDir`. */
async function safeProgramFile(deployDir: string, realDeployDir: string | null, candidate: string): Promise<string | null> {
  if (realDeployDir === null || path.dirname(candidate) !== deployDir) return null;
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    const real = await realpath(candidate);
    return isInside(realDeployDir, real) ? candidate : null;
  } catch {
    return null;
  }
}

async function collectWorkspacePrograms(ctx: ToolContext, workspace?: string): Promise<CollectedPrograms> {
  const ws = await resolveWorkspace(ctx, workspace);
  const deployDir = path.join(ws.root, "target", "deploy");
  // The directory is only resolved, never listed or mounted: each <name>.so is checked by name.
  let realDeployDir: string | null = null;
  try {
    const [realRoot, realDir] = await Promise.all([realpath(ws.root), realpath(deployDir)]);
    if ((await stat(realDir)).isDirectory() && isInside(realRoot, realDir)) realDeployDir = realDir;
  } catch {
    realDeployDir = null;
  }

  const programs: ValidatorProgram[] = [];
  const skipped: string[] = [];
  for (const program of ws.programs) {
    if (!PROGRAM_NAME_RE.test(program.name)) continue; // already filtered by loadWorkspace
    const distinct = [...new Set(Object.values(program.addresses))];
    const address = program.addresses["localnet"] ?? (distinct.length === 1 ? distinct[0] : undefined);
    if (address === undefined) {
      skipped.push(`${program.name}: no [programs.localnet] address in Anchor.toml.`);
      continue;
    }
    if (!BASE58_ADDRESS_RE.test(address)) {
      skipped.push(`${program.name}: invalid address ${JSON.stringify(address)}.`);
      continue;
    }
    const soPath = await safeProgramFile(deployDir, realDeployDir, path.join(deployDir, `${program.name}.so`));
    if (soPath === null) {
      skipped.push(`${program.name}: target/deploy/${program.name}.so not found (run "anchor build").`);
      continue;
    }
    if (!isMountSafePath(soPath)) {
      skipped.push(`${program.name}: the path of ${program.name}.so contains "," "=" or ":", which Docker mounts cannot express; move the workspace.`);
      continue;
    }
    programs.push({ name: program.name, address, soPath });
  }
  return { programs, skipped };
}

/**
 * Workspace programs that can be preloaded: localnet address (else the only address) and
 * <root>/target/deploy/<name>.so when it is a regular file. Never reads keypairs.
 */
export async function findWorkspacePrograms(ctx: ToolContext, workspace?: string): Promise<ValidatorProgram[]> {
  return (await collectWorkspacePrograms(ctx, workspace)).programs;
}

/** Path of the seccomp profile shipped with the package (works from src/cli and dist/cli). */
export function seccompProfilePath(): string {
  return fileURLToPath(new URL("../../docker/validator/seccomp.json", import.meta.url));
}

const EXIT_NOT_FOUND = 127;

/** Runs `docker <args>` with stdio inherited and no shell; resolves with the exit code (127 if docker cannot start). */
export function spawnDockerInherit(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    // Ctrl+C reaches docker too (same console); keep this process alive until docker exits.
    const ignore = (): void => {};
    process.on("SIGINT", ignore);
    process.on("SIGTERM", ignore);
    const done = (code: number): void => {
      process.off("SIGINT", ignore);
      process.off("SIGTERM", ignore);
      resolve(code);
    };
    let child;
    try {
      child = spawn("docker", args, { stdio: "inherit", shell: false, windowsHide: false });
    } catch {
      done(EXIT_NOT_FOUND);
      return;
    }
    child.once("error", () => done(EXIT_NOT_FOUND));
    child.once("exit", (code, signal) => done(code ?? (signal === null ? EXIT_TOOL_ERROR : 128 + 2)));
  });
}

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** `solana-dx validator`: returns the process exit code. */
export async function runValidator(
  argv: string[],
  ctx: ToolContext,
  io: ValidatorIO,
  spawnDocker: (args: string[]) => Promise<number> = spawnDockerInherit,
): Promise<number> {
  const beforeDashes = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  if (beforeDashes.includes("-h") || beforeDashes.includes("--help")) {
    io.stdout(VALIDATOR_USAGE);
    return EXIT_OK;
  }

  let opts: ValidatorOptions;
  try {
    opts = parseValidatorArgs(argv);
  } catch (err) {
    if (!(err instanceof ToolInputError)) throw err;
    io.stderr(`Error: ${err.message}\nRun "solana-dx validator --help" for usage.\n`);
    return EXIT_USAGE;
  }

  const seccompPath = seccompProfilePath();
  if (!(await fileExists(seccompPath))) {
    io.stderr(`Error: seccomp profile not found at ${seccompPath}. Reinstall solana-dx-mcp.\n`);
    return EXIT_TOOL_ERROR;
  }

  let programs: ValidatorProgram[] = [];
  if (opts.programs) {
    const envWorkspace = ctx.env["SOLANA_DX_WORKSPACE"];
    const explicit = (opts.workspace !== undefined && opts.workspace !== "") || (envWorkspace !== undefined && envWorkspace !== "");
    try {
      const found = await collectWorkspacePrograms(ctx, opts.workspace);
      programs = found.programs;
      for (const line of found.skipped) io.stderr(`Skipped ${line}\n`);
    } catch (err) {
      if (explicit) {
        io.stderr(`Error: ${(err as Error).message}\n`);
        return EXIT_TOOL_ERROR;
      }
      io.stdout("No Anchor workspace found: starting without workspace programs.\n");
    }
  }

  const check = await spawnDocker(["version", "--format", "Docker engine {{.Server.Version}}"]);
  if (check !== 0) {
    io.stderr(
      "Error: Docker is not available. Install Docker Desktop (Windows, macOS) or Docker Engine (Linux), " +
        "make sure it is running and that `docker` is on your PATH, then try again.\n",
    );
    return EXIT_TOOL_ERROR;
  }

  if (programs.length === 0) {
    if (opts.programs) io.stdout("Loading no workspace programs.\n");
  } else {
    io.stdout(`Loading ${programs.length} workspace program${programs.length === 1 ? "" : "s"}:\n`);
    for (const p of programs) io.stdout(`  ${p.name}  ${p.address}\n`);
  }
  io.stdout(
    `RPC http://127.0.0.1:${opts.port}  WebSocket ws://127.0.0.1:${opts.port + 1}  faucet 127.0.0.1:${FAUCET_PORT}\n` +
      (opts.detach ? `Stop it with: docker stop ${opts.name}\n` : "Press Ctrl+C to stop.\n"),
  );

  return spawnDocker(buildDockerArgs(opts, seccompPath, programs));
}
