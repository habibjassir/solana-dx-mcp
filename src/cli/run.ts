// Generic CLI driver: serves any ToolDefinition[] as subcommands.
import { ToolInputError } from "../mcp/types.ts";
import type { AnyToolDefinition, ToolContext } from "../mcp/types.ts";
import { validateInput } from "../mcp/validate.ts";
import { GLOBAL_FLAGS, booleanFlagsOf, buildInput, matchCommand, parseArgv } from "./args.ts";
import { closestCommand, colors, commandHelp, executeTool, globalHelp, reportError } from "./format.ts";
import { runGuided } from "./guided.ts";

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
  /** stdin and stdout are TTYs. */
  isTTY: boolean;
  /** Asks one question; null when the user ended input (Ctrl+D). */
  prompt?(question: string): Promise<string | null>;
  /** ANSI colors allowed (the caller decides from isTTY and NO_COLOR). */
  color?: boolean;
}

export interface CliInfo {
  /** Binary name, e.g. "solana-dx". */
  name: string;
  version: string;
}

export const EXIT_OK = 0;
export const EXIT_TOOL_ERROR = 1;
export const EXIT_USAGE = 2;

/** Runs one CLI invocation; returns the exit code (0 success, 1 tool error, 2 usage error). */
export async function runCli(
  argv: string[],
  tools: AnyToolDefinition[],
  ctx: ToolContext,
  io: CliIO,
  info: CliInfo,
): Promise<number> {
  const c = colors(io.color === true);

  if (argv.length === 0) {
    const prompt = io.prompt;
    if (io.isTTY && prompt !== undefined) {
      return runGuided(tools, ctx, { ...io, prompt: (q: string) => prompt.call(io, q) }, info);
    }
    io.stdout(globalHelp(tools, info, c));
    return EXIT_OK;
  }

  const { tool, words, rest } = matchCommand(argv, tools);

  if (tool === undefined) {
    const json = argv.includes("--json");
    if (argv.includes("-V") || argv.includes("--version")) {
      io.stdout(`${info.name} ${info.version}\n`);
      return EXIT_OK;
    }
    if (words.length === 0) {
      const unknown = argv.find((t) => !GLOBAL_FLAGS.has(t));
      if (unknown === undefined) {
        io.stdout(globalHelp(tools, info, c));
        return EXIT_OK;
      }
      return reportError(io, `Unknown option: ${unknown}`, json, EXIT_USAGE, `Run "${info.name} --help" to see all commands.`);
    }
    const suggestion = closestCommand(
      words,
      tools.map((t) => t.cli.command),
    );
    const message =
      `Unknown command: ${words.join(" ")}` + (suggestion === undefined ? "" : `\nDid you mean "${info.name} ${suggestion}"?`);
    return reportError(io, message, json, EXIT_USAGE, `Run "${info.name} --help" to see all commands.`);
  }

  const hint = `Run "${info.name} ${tool.cli.command} --help" for usage.`;
  let input: Record<string, unknown>;
  let json = rest.includes("--json");
  const beforeDashes = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
  if (beforeDashes.includes("-h") || beforeDashes.includes("--help")) {
    io.stdout(commandHelp(tool, info, c));
    return EXIT_OK;
  }
  try {
    const parsed = parseArgv(rest, booleanFlagsOf(tool));
    json = parsed.json;
    if (parsed.help) {
      io.stdout(commandHelp(tool, info, c));
      return EXIT_OK;
    }
    if (parsed.version) {
      io.stdout(`${info.name} ${info.version}\n`);
      return EXIT_OK;
    }
    input = buildInput(tool, parsed.positionals, parsed.flags, parsed.booleans, parsed.input);
  } catch (err) {
    if (err instanceof ToolInputError) return reportError(io, err.message, json, EXIT_USAGE, hint);
    throw err;
  }

  const errors = validateInput(tool.inputSchema, input);
  if (errors.length > 0) {
    const message = `Invalid input:\n${errors.map((e) => `- ${e}`).join("\n")}`;
    return reportError(io, message, json, EXIT_USAGE, hint);
  }
  return executeTool(tool, input, ctx, io, json);
}
