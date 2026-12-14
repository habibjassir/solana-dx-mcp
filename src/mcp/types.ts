// Frozen contracts shared by the MCP adapter, the CLI and every tool.

/**
 * JSON Schema subset understood by `validateInput` (src/mcp/validate.ts).
 * Tools must only use these keywords.
 */
export interface JsonSchema {
  type?: "object" | "string" | "integer" | "number" | "boolean" | "array";
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  default?: unknown;
}

export interface ObjectSchema extends JsonSchema {
  type: "object";
  properties: Record<string, JsonSchema>;
}

export interface ToolContext {
  /** Directory the server or CLI was started from. */
  cwd: string;
  /** Environment (e.g. SOLANA_DX_WORKSPACE, SOLANA_DX_RPC_URL). */
  env: Readonly<Record<string, string | undefined>>;
}

export interface TextContent {
  type: "text";
  text: string;
}

/**
 * `content[0].text` is the human-readable answer (CLI default output).
 * `structuredContent` is the machine-readable answer (CLI `--json`), JSON-safe: no bigint, no Uint8Array.
 */
export interface ToolResult {
  content: TextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CliSpec {
  /** Space-separated subcommand, e.g. "pda derive". */
  command: string;
  /** Input properties accepted as positional arguments, in order. */
  positional?: string[];
  /**
   * Converts the raw string values of a repeated or complex flag into the input value.
   * Keyed by input property name. Without a coercer, values are converted from the property schema.
   */
  coerce?: Record<string, (raw: string[]) => unknown>;
  /** Suggestions for guided mode, keyed by input property name. */
  suggest?: Record<string, (ctx: ToolContext) => Promise<string[]>>;
}

export interface ToolDefinition<I = Record<string, unknown>> {
  name: string;
  title: string;
  description: string;
  inputSchema: ObjectSchema;
  cli: CliSpec;
  /** Called with input already validated against `inputSchema`. Throws `ToolInputError` for semantic input problems. */
  handler(input: I, ctx: ToolContext): Promise<ToolResult>;
}

/** Input problem the caller can fix; adapters turn it into `isError: true` with the message. */
export class ToolInputError extends Error {
  override name = "ToolInputError";
}

export function ok(text: string, structuredContent?: Record<string, unknown>): ToolResult {
  return structuredContent === undefined
    ? { content: [{ type: "text", text }] }
    : { content: [{ type: "text", text }], structuredContent };
}

export function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

// Type-erased definition for registries; handlers receive validated input.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyToolDefinition = ToolDefinition<any>;
