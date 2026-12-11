// MCP server core: dispatches JSON-RPC messages to the tool registry.
import type { AnyToolDefinition, ToolContext, ToolResult } from "./types.ts";
import { ToolInputError, fail } from "./types.ts";
import { validateInput } from "./validate.ts";
import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  JsonRpcError,
  METHOD_NOT_FOUND,
  errorResponse,
  parseMessage,
  resultResponse,
} from "./jsonrpc.ts";

export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ["2025-06-18", "2025-03-26", "2024-11-05"];

export interface ServerInfo {
  name: string;
  version: string;
}

export interface McpServer {
  /** One message in; serialized response out (no trailing newline) or null when nothing must be sent. */
  handle(line: string): Promise<string | null>;
}

const INSTRUCTIONS = "Offline Solana and Anchor developer tools; call tools/list to see what is available.";

function defaultLog(msg: string): void {
  process.stderr.write(msg.endsWith("\n") ? msg : `${msg}\n`);
}

function asObject(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

export function createServer(
  info: ServerInfo,
  tools: AnyToolDefinition[],
  ctx: ToolContext,
  log: (msg: string) => void = defaultLog,
): McpServer {
  const registry = new Map<string, AnyToolDefinition>(tools.map((t) => [t.name, t]));

  function initialize(params: unknown): unknown {
    const requested = asObject(params)["protocolVersion"];
    const protocolVersion =
      typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: info.name, version: info.version },
      instructions: INSTRUCTIONS,
    };
  }

  function listTools(): unknown {
    return {
      tools: [...registry.values()].map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    };
  }

  async function callTool(params: unknown): Promise<ToolResult> {
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      throw new JsonRpcError(INVALID_PARAMS, "Invalid params: expected an object");
    }
    const p = params as Record<string, unknown>;
    const name = p["name"];
    if (typeof name !== "string") {
      throw new JsonRpcError(INVALID_PARAMS, "Invalid params: name is required");
    }
    const tool = registry.get(name);
    if (tool === undefined) {
      throw new JsonRpcError(INVALID_PARAMS, `Unknown tool: ${name}`);
    }
    const args = p["arguments"] === undefined ? {} : p["arguments"];
    const errors = validateInput(tool.inputSchema, args);
    if (errors.length > 0) {
      return fail(`Invalid input:\n${errors.map((e) => `- ${e}`).join("\n")}`);
    }
    try {
      return await tool.handler(args, ctx);
    } catch (err) {
      if (err instanceof ToolInputError) return fail(err.message);
      const message = err instanceof Error ? err.message : String(err);
      log(err instanceof Error && err.stack !== undefined ? err.stack : `Tool ${name} threw: ${message}`);
      return fail(`Internal error: ${message}`);
    }
  }

  async function dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return initialize(params);
      case "ping":
        return {};
      case "tools/list":
        return listTools();
      case "tools/call":
        return callTool(params);
      default:
        throw new JsonRpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  return {
    async handle(line: string): Promise<string | null> {
      const msg = parseMessage(line);
      switch (msg.kind) {
        case "invalid":
          return errorResponse(msg.id, msg.error);
        case "response":
        case "notification":
          return null;
        case "request":
          try {
            return resultResponse(msg.id, await dispatch(msg.method, msg.params));
          } catch (err) {
            if (err instanceof JsonRpcError) {
              return errorResponse(msg.id, { code: err.code, message: err.message });
            }
            log(err instanceof Error && err.stack !== undefined ? err.stack : String(err));
            return errorResponse(msg.id, { code: INTERNAL_ERROR, message: "Internal error" });
          }
      }
    },
  };
}
