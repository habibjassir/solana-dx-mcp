// Help text, colors, result printing and equivalent-command rendering for the CLI.
import { ToolInputError } from "../mcp/types.ts";
import type { AnyToolDefinition, JsonSchema, ToolContext, ToolResult } from "../mcp/types.ts";
import { propKind, toKebab } from "./args.ts";
import type { CliInfo, CliIO } from "./run.ts";

export interface Colors {
  bold(text: string): string;
  dim(text: string): string;
  red(text: string): string;
}

const plain = (text: string): string => text;

export function colors(enabled: boolean): Colors {
  if (!enabled) return { bold: plain, dim: plain, red: plain };
  return {
    bold: (t) => `\u001b[1m${t}\u001b[22m`,
    dim: (t) => `\u001b[2m${t}\u001b[22m`,
    red: (t) => `\u001b[31m${t}\u001b[39m`,
  };
}

function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

// ---------------------------------------------------------------------------
// Help

function isRequired(tool: AnyToolDefinition, prop: string): boolean {
  return (tool.inputSchema.required ?? []).includes(prop);
}

function placeholder(prop: string, schema: JsonSchema | undefined, required: boolean, kind: string): string {
  const many = kind === "list" || (kind === "coerce" && schema?.type === "array") ? "..." : "";
  const name = `${toKebab(prop)}${many}`;
  return required ? `<${name}>` : `[${name}]`;
}

/** e.g. `solana-dx pda derive <program-id> [options]`. */
export function usageLine(tool: AnyToolDefinition, info: CliInfo): string {
  const parts = [info.name, tool.cli.command];
  for (const prop of tool.cli.positional ?? []) {
    const schema = tool.inputSchema.properties[prop];
    parts.push(placeholder(prop, schema, isRequired(tool, prop), propKind(tool, prop)));
  }
  const positional = new Set(tool.cli.positional ?? []);
  const options = Object.keys(tool.inputSchema.properties).filter((p) => !positional.has(p));
  for (const prop of options) {
    if (isRequired(tool, prop)) parts.push(`--${toKebab(prop)} ${valueHint(tool, prop)}`);
  }
  parts.push("[options]");
  return parts.join(" ");
}

function valueHint(tool: AnyToolDefinition, prop: string): string {
  const schema = tool.inputSchema.properties[prop];
  const kind = propKind(tool, prop);
  if (kind === "coerce") return schema?.type === "array" ? "<value>..." : "<value>";
  if (kind === "json") return "";
  const base = kind === "list" ? schema?.items : schema;
  const name = base?.enum !== undefined ? base.enum.join("|") : (base?.type ?? "string");
  return kind === "list" ? `<${name}>...` : `<${name}>`;
}

function flagSpec(tool: AnyToolDefinition, prop: string): string {
  const schema = tool.inputSchema.properties[prop];
  const kebab = toKebab(prop);
  if (schema?.type === "boolean" && propKind(tool, prop) === "scalar") return `--[no-]${kebab}`;
  if (propKind(tool, prop) === "json") return `--input '{"${prop}": ...}'`;
  return `--${kebab} ${valueHint(tool, prop)}`;
}

function flagNotes(tool: AnyToolDefinition, prop: string): string {
  const schema = tool.inputSchema.properties[prop];
  const notes: string[] = [];
  if (isRequired(tool, prop)) notes.push("required");
  const kind = propKind(tool, prop);
  if (kind === "list" || (kind === "coerce" && schema?.type === "array")) notes.push("repeatable");
  if (kind === "json") notes.push("JSON input only");
  if (schema?.default !== undefined) notes.push(`default: ${JSON.stringify(schema.default)}`);
  return notes.length === 0 ? "" : ` (${notes.join(", ")})`;
}

function exampleValue(tool: AnyToolDefinition, prop: string): string {
  const schema = tool.inputSchema.properties[prop];
  const base = schema?.type === "array" ? schema.items : schema;
  if (schema?.default !== undefined && typeof schema.default !== "object") return shellQuote(String(schema.default));
  const first = base?.enum?.[0];
  if (first !== undefined) return shellQuote(String(first));
  return `<${toKebab(prop)}>`;
}

/** Example built from required properties (positionals, then required flags). */
export function exampleLine(tool: AnyToolDefinition, info: CliInfo): string {
  const parts = [info.name, tool.cli.command];
  const positional = tool.cli.positional ?? [];
  for (const prop of positional) {
    if (isRequired(tool, prop)) parts.push(exampleValue(tool, prop));
  }
  for (const prop of Object.keys(tool.inputSchema.properties)) {
    if (positional.includes(prop) || !isRequired(tool, prop)) continue;
    const kind = propKind(tool, prop);
    const schema = tool.inputSchema.properties[prop];
    if (kind === "json") parts.push(`--input '{"${prop}": ...}'`);
    else if (schema?.type === "boolean" && kind === "scalar") parts.push(`--${toKebab(prop)}`);
    else parts.push(`--${toKebab(prop)} ${exampleValue(tool, prop)}`);
  }
  return parts.join(" ");
}

export function globalHelp(tools: readonly AnyToolDefinition[], info: CliInfo, c: Colors): string {
  const width = Math.max(0, ...tools.map((t) => t.cli.command.length));
  const lines = [
    `${c.bold(info.name)} ${info.version}`,
    "",
    c.bold("Usage:"),
    `  ${info.name} <command> [arguments] [options]`,
    `  ${info.name}                       ${c.dim("guided mode (interactive terminal)")}`,
    "",
    c.bold("Commands:"),
    ...tools.map((t) => `  ${t.cli.command.padEnd(width)}  ${t.title}`),
    "",
    c.bold("Global options:"),
    "  --json          print machine-readable JSON",
    "  --input <json>  pass the whole input as a JSON object",
    "  -h, --help      show help",
    "  -V, --version   show version",
    "",
    c.dim(`Run "${info.name} <command> --help" for details on a command.`),
  ];
  return `${lines.join("\n")}\n`;
}

export function commandHelp(tool: AnyToolDefinition, info: CliInfo, c: Colors): string {
  const lines = [`${c.bold(tool.title)}`, "", tool.description, "", c.bold("Usage:"), `  ${usageLine(tool, info)}`];
  const positional = tool.cli.positional ?? [];
  if (positional.length > 0) {
    lines.push("", c.bold("Arguments:"));
    for (const prop of positional) {
      const schema = tool.inputSchema.properties[prop];
      const head = `  ${placeholder(prop, schema, isRequired(tool, prop), propKind(tool, prop))}`;
      lines.push(`${head}  ${schema?.description ?? ""}${flagNotes(tool, prop)}`.trimEnd());
      lines.push(c.dim(`      also: ${flagSpec(tool, prop)}`));
      lines.push(...enumLine(schema, c));
    }
  }
  const options = Object.keys(tool.inputSchema.properties).filter((p) => !positional.includes(p));
  lines.push("", c.bold("Options:"));
  for (const prop of options) {
    const schema = tool.inputSchema.properties[prop];
    lines.push(`  ${flagSpec(tool, prop)}${flagNotes(tool, prop)}`);
    if (schema?.description !== undefined) lines.push(`      ${schema.description}`);
    lines.push(...enumLine(schema, c));
  }
  lines.push("  --json  print machine-readable JSON", "  --input <json>  pass the whole input as a JSON object");
  lines.push("", c.bold("Example:"), `  ${exampleLine(tool, info)}`);
  return `${lines.join("\n")}\n`;
}

function enumLine(schema: JsonSchema | undefined, c: Colors): string[] {
  const values = schema?.enum ?? schema?.items?.enum;
  return values === undefined ? [] : [c.dim(`      one of: ${values.join(", ")}`)];
}

// ---------------------------------------------------------------------------
// Suggestions

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur.push(Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost));
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

/** Closest command to what was typed: subcommands of a typed group first, then edit distance. */
export function closestCommand(words: string[], commands: readonly string[]): string | undefined {
  if (words.length === 0) return undefined;
  const typedFirst = words[0] as string;
  const group = commands.filter((cmd) => cmd.split(" ")[0] === typedFirst);
  if (group.length > 0) return group[0];
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const cmd of commands) {
    const n = cmd.split(" ").length;
    const typed = words.slice(0, n).join(" ");
    const d = editDistance(typed, cmd);
    if (d < bestDistance) {
      best = cmd;
      bestDistance = d;
    }
  }
  const limit = Math.max(2, Math.floor((best?.length ?? 0) / 3));
  return bestDistance <= limit ? best : undefined;
}

// ---------------------------------------------------------------------------
// Equivalent command

const SAFE = /^[A-Za-z0-9_\-.,/:=@+%]+$/;

/** "powershell" is Windows PowerShell 5.1 (the Windows default); "pwsh" is PowerShell 7. */
export type ShellKind = "posix" | "powershell" | "pwsh";

export function defaultShell(platform: string = process.platform): ShellKind {
  return platform === "win32" ? "powershell" : "posix";
}

// `%` is excluded: a bare `--%` is the stop-parsing token.
const POWERSHELL_SAFE = /^[A-Za-z0-9_\-./:=+][A-Za-z0-9_\-./:=@+]*$/;

/**
 * Quotes a value for the given shell: bare when safe, else single quotes
 * (`'\''` escape in POSIX shells, doubled quotes in PowerShell).
 */
export function shellQuote(value: string, shell: ShellKind = "posix"): string {
  if (shell === "pwsh") {
    // PowerShell 7 passes arguments to native programs as written: plain single quotes are enough.
    if (POWERSHELL_SAFE.test(value)) return value;
    return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;
  }
  if (shell === "powershell") {
    if (POWERSHELL_SAFE.test(value)) return value;
    // PowerShell also treats the typographic single quotes as quote characters.
    // Windows PowerShell 5.1 swallows a lone `--%` even when quoted; splitting it with embedded quotes keeps it.
    if (value === "--%") return `'-"-%"'`;
    const body = value.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q);
    // Windows PowerShell 5.1 drops embedded double quotes when calling native programs. It passes them
    // through intact as \" when the value has no whitespace and as "" when it has some (empirically).
    return `'${body.replaceAll('"', /\s/.test(value) ? '""' : '\\"')}'`;
  }
  if (SAFE.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function flagValue(kebab: string, value: string, shell: ShellKind): string {
  return value.startsWith("-") ? `--${kebab}=${shellQuote(value, shell)}` : `--${kebab} ${shellQuote(value, shell)}`;
}

/**
 * One-line command equivalent to `input`. `raw` holds the raw strings of coerced properties
 * (as typed in guided mode); coerced properties without raw strings fall back to `--input`.
 */
export function equivalentCommand(
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  info: CliInfo,
  raw: ReadonlyMap<string, string[]> = new Map(),
  shell: ShellKind = defaultShell(),
): string {
  const parts = [info.name, tool.cli.command];
  const done = new Set<string>();
  const jsonRest: Record<string, unknown> = {};

  const rawOf = (prop: string): string[] | undefined => {
    const value = input[prop];
    const kind = propKind(tool, prop);
    if (kind === "coerce") return raw.get(prop);
    if (kind === "scalar") return [String(value)];
    if (kind === "list" && Array.isArray(value)) return value.map((v) => String(v));
    return undefined;
  };

  for (const prop of tool.cli.positional ?? []) {
    if (input[prop] === undefined) break;
    const values = rawOf(prop);
    if (values === undefined || values.some((v) => v.startsWith("-") && !/^-\d/.test(v)) || values.length === 0) break;
    const kind = propKind(tool, prop);
    if (values.length > 1 && kind === "scalar") break;
    parts.push(...values.map((v) => shellQuote(v, shell)));
    done.add(prop);
  }

  for (const prop of Object.keys(input)) {
    const value = input[prop];
    if (done.has(prop) || value === undefined) continue;
    const kebab = toKebab(prop);
    const schema = tool.inputSchema.properties[prop];
    if (schema?.type === "boolean" && typeof value === "boolean" && propKind(tool, prop) === "scalar") {
      parts.push(value ? `--${kebab}` : `--no-${kebab}`);
      continue;
    }
    const values = Object.hasOwn(tool.inputSchema.properties, prop) ? rawOf(prop) : undefined;
    if (values === undefined) {
      jsonRest[prop] = value;
      continue;
    }
    for (const v of values) parts.push(flagValue(kebab, v, shell));
  }
  if (Object.keys(jsonRest).length > 0) parts.push(`--input ${shellQuote(JSON.stringify(jsonRest), shell)}`);
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// Running a tool and printing its result

export function resultText(result: ToolResult): string {
  return result.content.map((c) => c.text).join("\n");
}

/** Reports an error to the right stream (JSON on stdout with --json); returns `code`. */
export function reportError(io: CliIO, message: string, json: boolean, code: number, hint?: string): number {
  if (json) {
    io.stdout(`${JSON.stringify({ error: message }, null, 2)}\n`);
    return code;
  }
  const c = colors(io.color === true);
  io.stderr(withNewline(c.red(message)));
  if (hint !== undefined) io.stderr(withNewline(c.dim(hint)));
  return code;
}

/** Calls the handler with already-validated input, prints the result; returns the exit code (0 or 1). */
export async function executeTool(
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  ctx: ToolContext,
  io: CliIO,
  json: boolean,
): Promise<number> {
  let result: ToolResult;
  try {
    result = await tool.handler(input, ctx);
  } catch (err) {
    if (err instanceof ToolInputError) return reportError(io, err.message, json, 1);
    const message = err instanceof Error ? err.message : String(err);
    return reportError(io, `Internal error: ${message}`, json, 1);
  }
  const text = resultText(result);
  if (result.isError === true) return reportError(io, text, json, 1);
  if (json) {
    io.stdout(`${JSON.stringify(result.structuredContent ?? { text }, null, 2)}\n`);
  } else if (text !== "") {
    io.stdout(withNewline(text));
  }
  return 0;
}
