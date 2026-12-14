// Pure request-handling helpers for the local UI server (src/ui/server.ts).
// Everything here is testable without sockets: header checks, routing, tool calls and status.
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { resolveWorkspace } from "../anchor/workspace.ts";
import type { AnyToolDefinition, ToolContext, ToolResult } from "../mcp/types.ts";
import { ToolInputError, fail } from "../mcp/types.ts";
import { validateInput } from "../mcp/validate.ts";
import { displayRpcUrl, getHealth, getVersion, rpcUrlFromEnv } from "../rpc/client.ts";
import { rpcFromContext } from "../tools/common.ts";
import { VERSION } from "../version.ts";
import type { ApiErrorCode, ApiResponse, StatusResponse, ToolSummary } from "./types.ts";

/** Largest accepted request body. */
export const MAX_BODY_BYTES = 64 * 1024;

/** Timeout for the RPC probes of GET /api/status. */
export const STATUS_RPC_TIMEOUT_MS = 1500;

export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Sent on every response, static or API. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** Static file extensions served from the ui/ folder, with their Content-Type. */
export const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Content-Type for a static file name, or undefined when the extension is not allowed. */
export function staticContentType(fileName: string): string | undefined {
  const ext = path.extname(fileName).toLowerCase();
  return Object.hasOwn(STATIC_CONTENT_TYPES, ext) ? STATIC_CONTENT_TYPES[ext] : undefined;
}

/** Characters allowed in a static URL path (keys of the static map); anything else is never served. */
export const STATIC_PATH_RE = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** DNS rebinding defense: the Host header must name the loopback server exactly. */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/** CSRF defense for POST: the Origin must be the UI itself. A missing Origin is rejected. */
export function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

/** Constant-time token comparison. */
export function tokenMatches(provided: string | undefined, token: string): boolean {
  if (provided === undefined || token === "") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(token, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True for `application/json`, with or without parameters such as charset. */
export function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

export type ApiRoute =
  | { kind: "listTools" }
  | { kind: "status" }
  | { kind: "callTool"; name: string }
  | { kind: "methodNotAllowed"; allow: string }
  | { kind: "notFound" };

const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Maps an API method and pathname (already known to start with /api/) to a route. */
export function matchApiRoute(method: string, pathname: string): ApiRoute {
  if (pathname === "/api/tools") return method === "GET" ? { kind: "listTools" } : { kind: "methodNotAllowed", allow: "GET" };
  if (pathname === "/api/status") return method === "GET" ? { kind: "status" } : { kind: "methodNotAllowed", allow: "GET" };
  const prefix = "/api/tools/";
  if (pathname.startsWith(prefix)) {
    const name = pathname.slice(prefix.length);
    if (!TOOL_NAME_RE.test(name)) return { kind: "notFound" };
    return method === "POST" ? { kind: "callTool", name } : { kind: "methodNotAllowed", allow: "POST" };
  }
  return { kind: "notFound" };
}

export interface ApiReply {
  status: number;
  body: ApiResponse<unknown>;
}

export function apiError(status: number, code: ApiErrorCode, message: string): ApiReply {
  return { status, body: { ok: false, error: { code, message } } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses a request body that must be a JSON object. Never echoes the body. */
export function parseJsonObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; reply: ApiReply } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reply: apiError(400, "bad_request", "The request body is not valid JSON.") };
  }
  if (!isPlainObject(value)) return { ok: false, reply: apiError(400, "bad_request", "The request body must be a JSON object.") };
  return { ok: true, value };
}

/** Public view of the registry for GET /api/tools (no CLI spec, no handler). */
export function toolSummaries(tools: AnyToolDefinition[]): ToolSummary[] {
  return tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema }));
}

/**
 * Prepares a tool input coming from the UI: rejects `rpcUrl` (the UI never chooses an RPC endpoint) and
 * injects the server's workspace when the tool accepts one and the input does not set it.
 */
export function prepareToolInput(
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  workspace: string | undefined,
): { ok: true; input: Record<string, unknown> } | { ok: false; reply: ApiReply } {
  if (Object.hasOwn(input, "rpcUrl")) {
    return {
      ok: false,
      reply: apiError(400, "bad_request", "rpcUrl is not accepted from the UI; the server uses its own RPC configuration (SOLANA_DX_RPC_URL)."),
    };
  }
  const prepared = { ...input };
  if (
    workspace !== undefined &&
    workspace !== "" &&
    Object.hasOwn(tool.inputSchema.properties, "workspace") &&
    prepared["workspace"] === undefined
  ) {
    prepared["workspace"] = workspace;
  }
  return { ok: true, input: prepared };
}

/**
 * Runs one tool call for POST /api/tools/:name, mirroring the MCP adapter:
 * schema errors -> 422, ToolInputError -> 200 with an isError result, other throws -> 500 (stack only to `log`).
 */
export async function runToolCall(
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  ctx: ToolContext,
  workspace: string | undefined,
  log: (msg: string) => void,
): Promise<ApiReply> {
  const prepared = prepareToolInput(tool, input, workspace);
  if (!prepared.ok) return prepared.reply;
  const errors = validateInput(tool.inputSchema, prepared.input);
  if (errors.length > 0) {
    return apiError(422, "invalid_input", `Invalid input:\n${errors.map((e) => `- ${e}`).join("\n")}`);
  }
  let result: ToolResult;
  try {
    result = await tool.handler(prepared.input, ctx);
  } catch (err) {
    if (err instanceof ToolInputError) return { status: 200, body: { ok: true, result: fail(err.message) } };
    log(err instanceof Error && err.stack !== undefined ? err.stack : `Tool ${tool.name} threw: ${String(err)}`);
    return apiError(500, "internal", "Internal error while running the tool.");
  }
  return { status: 200, body: { ok: true, result } };
}

/** Builds GET /api/status. Never throws; RPC probes time out after STATUS_RPC_TIMEOUT_MS. */
export async function buildStatus(ctx: ToolContext, workspace: string | undefined): Promise<StatusResponse> {
  const workspacePromise = resolveWorkspace(ctx, workspace).then(
    (ws) => ({ root: ws.root, programs: ws.programs.map((p) => p.name) }),
    () => null,
  );

  let url: string;
  try {
    url = displayRpcUrl(rpcUrlFromEnv(ctx.env));
  } catch {
    url = "<invalid URL>";
  }
  const rpcPromise = (async (): Promise<StatusResponse["rpc"]> => {
    try {
      const client = await rpcFromContext(ctx, undefined, { timeoutMs: STATUS_RPC_TIMEOUT_MS });
      const [health, version] = await Promise.allSettled([getHealth(client), getVersion(client)]);
      const rpc: StatusResponse["rpc"] = { url, healthy: health.status === "fulfilled" };
      if (version.status === "fulfilled" && typeof version.value["solana-core"] === "string") {
        rpc.solanaCore = version.value["solana-core"];
      }
      return rpc;
    } catch {
      return { url, healthy: false };
    }
  })();

  const [ws, rpc] = await Promise.all([workspacePromise, rpcPromise]);
  return { version: VERSION, workspace: ws, rpc };
}
