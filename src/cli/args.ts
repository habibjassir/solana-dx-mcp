// Pure argv parsing and conversion of CLI arguments into tool input.
import { ToolInputError } from "../mcp/types.ts";
import type { AnyToolDefinition, JsonSchema } from "../mcp/types.ts";

/** Problem with how the command was typed (exit code 2). */
export class UsageError extends ToolInputError {
  override name = "UsageError";
}

/** Global flags understood by every command. */
export const GLOBAL_FLAGS: ReadonlySet<string> = new Set(["--json", "-h", "--help", "-V", "--version"]);

export interface ParsedArgs {
  /** Value flags by kebab name, raw strings in the order given (repeatable). */
  flags: Map<string, string[]>;
  /** Boolean flags by kebab name: `--flag` -> true, `--no-flag` -> false. */
  booleans: Map<string, boolean>;
  positionals: string[];
  json: boolean;
  help: boolean;
  version: boolean;
  /** Raw `--input '<json object>'` value, when given. */
  input?: string;
}

export interface CommandMatch {
  tool: AnyToolDefinition | undefined;
  /** Leading command-like words typed by the user (before any flag). */
  words: string[];
  /** argv without the words consumed by the matched command. */
  rest: string[];
}

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+$/;

/** programId -> program-id, IDLPath -> idl-path, snake_case -> snake-case. */
export function toKebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase();
}

/** Finds the tool whose `cli.command` is the longest prefix of the leading words of argv. */
export function matchCommand(argv: string[], tools: readonly AnyToolDefinition[]): CommandMatch {
  const words: string[] = [];
  const wordIndexes: number[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string;
    if (GLOBAL_FLAGS.has(token) && words.length === 0) continue;
    if (token.startsWith("-")) break;
    words.push(token);
    wordIndexes.push(i);
  }
  let best: AnyToolDefinition | undefined;
  let bestLength = 0;
  for (const tool of tools) {
    const parts = tool.cli.command.split(" ").filter((p) => p !== "");
    if (parts.length === 0 || parts.length > words.length || parts.length <= bestLength) continue;
    if (parts.every((p, i) => p === words[i])) {
      best = tool;
      bestLength = parts.length;
    }
  }
  const consumed = new Set(wordIndexes.slice(0, bestLength));
  return { tool: best, words, rest: argv.filter((_, i) => !consumed.has(i)) };
}

function looksNumeric(token: string): boolean {
  return NUMERIC.test(token);
}

/**
 * Splits argv (without the command words) into flags and positionals.
 * `booleanFlags` holds the kebab names of boolean properties: they take no value and accept `--no-` negation.
 */
export function parseArgv(argv: string[], booleanFlags: ReadonlySet<string> = new Set()): ParsedArgs {
  const parsed: ParsedArgs = {
    flags: new Map(),
    booleans: new Map(),
    positionals: [],
    json: false,
    help: false,
    version: false,
  };
  let i = 0;
  while (i < argv.length) {
    const token = argv[i] as string;
    i++;
    if (token === "--") {
      parsed.positionals.push(...argv.slice(i));
      break;
    }
    if (token === "-h" || token === "--help") {
      parsed.help = true;
      continue;
    }
    if (token === "-V" || token === "--version") {
      parsed.version = true;
      continue;
    }
    if (token === "--json") {
      parsed.json = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inline = eq === -1 ? undefined : token.slice(eq + 1);
      if (name === "") throw new UsageError(`Invalid option: ${token}`);
      if (booleanFlags.has(name)) {
        if (inline === undefined) {
          parsed.booleans.set(name, true);
        } else if (inline === "true" || inline === "false") {
          parsed.booleans.set(name, inline === "true");
        } else {
          throw new UsageError(`--${name}: must be true or false`);
        }
        continue;
      }
      if (name.startsWith("no-") && booleanFlags.has(name.slice(3))) {
        if (inline !== undefined) throw new UsageError(`--${name} takes no value`);
        parsed.booleans.set(name.slice(3), false);
        continue;
      }
      let value = inline;
      if (value === undefined) {
        const next = argv[i];
        if (next === undefined || (next.startsWith("--") && next.length > 2)) {
          throw new UsageError(`--${name} requires a value`);
        }
        value = next;
        i++;
      }
      if (name === "input") {
        if (parsed.input !== undefined) throw new UsageError("--input can only be given once");
        parsed.input = value;
        continue;
      }
      const list = parsed.flags.get(name);
      if (list === undefined) parsed.flags.set(name, [value]);
      else list.push(value);
      continue;
    }
    if (token.startsWith("-") && token.length > 1 && !looksNumeric(token)) {
      throw new UsageError(`Unknown option: ${token}`);
    }
    parsed.positionals.push(token);
  }
  return parsed;
}

/** Kebab names of the boolean properties of a tool. */
export function booleanFlagsOf(tool: AnyToolDefinition): Set<string> {
  const out = new Set<string>();
  for (const [name, schema] of Object.entries(tool.inputSchema.properties)) {
    if (schema.type === "boolean") out.add(toKebab(name));
  }
  return out;
}

export function isPrimitiveSchema(schema: JsonSchema | undefined): boolean {
  return (
    schema !== undefined &&
    (schema.type === undefined ||
      schema.type === "string" ||
      schema.type === "integer" ||
      schema.type === "number" ||
      schema.type === "boolean")
  );
}

/** How a property can be set from the command line. */
export type PropKind = "scalar" | "list" | "coerce" | "json";

export function propKind(tool: AnyToolDefinition, prop: string): PropKind {
  if (tool.cli.coerce !== undefined && Object.hasOwn(tool.cli.coerce, prop)) return "coerce";
  const schema = tool.inputSchema.properties[prop];
  if (isPrimitiveSchema(schema)) return "scalar";
  if (schema?.type === "array" && (schema.items === undefined || isPrimitiveSchema(schema.items))) return "list";
  return "json";
}

/** Converts one raw string according to a primitive schema; throws UsageError with `label` on failure. */
export function convertScalar(schema: JsonSchema | undefined, raw: string, label: string): unknown {
  switch (schema?.type) {
    case "integer": {
      const text = raw.trim();
      const n = INTEGER.test(text) ? Number(text) : Number.NaN;
      if (!Number.isSafeInteger(n)) throw new UsageError(`${label}: "${raw}" is not a valid integer`);
      return n;
    }
    case "number": {
      const text = raw.trim();
      const n = NUMERIC.test(text) ? Number(text) : Number.NaN;
      if (!Number.isFinite(n)) throw new UsageError(`${label}: "${raw}" is not a valid number`);
      return n;
    }
    case "boolean": {
      const text = raw.trim().toLowerCase();
      if (text === "true") return true;
      if (text === "false") return false;
      throw new UsageError(`${label}: "${raw}" must be true or false`);
    }
    default:
      return raw;
  }
}

/** Runs a `cli.coerce` function, turning its failures into UsageError. */
export function runCoerce(tool: AnyToolDefinition, prop: string, raw: string[], label: string): unknown {
  const fn = tool.cli.coerce?.[prop];
  if (fn === undefined) throw new UsageError(`${label}: no converter`);
  try {
    return fn(raw);
  } catch (err) {
    throw new UsageError(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseJsonInput(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`--input: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new UsageError("--input: must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function convertProp(tool: AnyToolDefinition, prop: string, raw: string[], label: string): unknown {
  const schema = tool.inputSchema.properties[prop];
  switch (propKind(tool, prop)) {
    case "coerce":
      return runCoerce(tool, prop, raw, label);
    case "scalar":
      if (raw.length > 1) throw new UsageError(`${label}: can only be given once`);
      return convertScalar(schema, raw[0] ?? "", label);
    case "list":
      return raw.map((r) => convertScalar(schema?.items, r, label));
    case "json":
      throw new UsageError(`${label}: can only be set via JSON input (--input '{"${prop}": ...}')`);
  }
}

/**
 * Builds the tool input from positionals and flags (kebab names), merged over `--input` JSON.
 * Throws UsageError on usage problems; schema validation happens afterwards.
 */
export function buildInput(
  tool: AnyToolDefinition,
  positionals: string[],
  flags: Map<string, string[]>,
  booleans: Map<string, boolean>,
  jsonInput?: string,
): Record<string, unknown> {
  const props = tool.inputSchema.properties;
  const byKebab = new Map<string, string>(Object.keys(props).map((p) => [toKebab(p), p]));
  const raw = new Map<string, { values: string[]; label: string }>();

  const order = tool.cli.positional ?? [];
  let index = 0;
  for (let p = 0; p < order.length && index < positionals.length; p++) {
    const prop = order[p] as string;
    const isLast = p === order.length - 1;
    const kind = propKind(tool, prop);
    const takeAll = isLast && (kind === "list" || (kind === "coerce" && props[prop]?.type === "array"));
    const values = takeAll ? positionals.slice(index) : [positionals[index] as string];
    index += values.length;
    raw.set(prop, { values, label: `<${toKebab(prop)}>` });
  }
  if (index < positionals.length) {
    throw new UsageError(`Unexpected argument: ${positionals[index] as string}`);
  }

  for (const [kebab, values] of flags) {
    const prop = byKebab.get(kebab);
    if (prop === undefined) throw new UsageError(`Unknown option: --${kebab}`);
    if (raw.has(prop)) throw new UsageError(`--${kebab}: already given as an argument`);
    raw.set(prop, { values, label: `--${kebab}` });
  }

  const input: Record<string, unknown> = jsonInput === undefined ? {} : parseJsonInput(jsonInput);
  for (const [prop, { values, label }] of raw) {
    input[prop] = convertProp(tool, prop, values, label);
  }
  for (const [kebab, value] of booleans) {
    const prop = byKebab.get(kebab);
    if (prop === undefined || props[prop]?.type !== "boolean") throw new UsageError(`Unknown option: --${kebab}`);
    input[prop] = value;
  }
  return input;
}
