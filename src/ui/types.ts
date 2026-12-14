// Frozen contracts shared by the local web UI server and its tests.
import type { ObjectSchema, ToolResult } from "../mcp/types.ts";

export const UI_TOKEN_HEADER = "x-solana-dx-token";

/** Port 0 picks a random port. The host is always 127.0.0.1. */
export interface UiServerOptions {
  port: number;
  token: string;
  workspace?: string;
}

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "payload_too_large"
  | "invalid_input"
  | "tool_error"
  | "internal";

export type ApiResponse<T> =
  | { ok: true; result: T }
  | { ok: false; error: { code: ApiErrorCode; message: string } };

export interface ToolSummary {
  name: string;
  title: string;
  description: string;
  inputSchema: ObjectSchema;
}

export interface StatusResponse {
  version: string;
  locale?: string;
  workspace: { root: string; programs: string[] } | null;
  /** `url` goes through displayRpcUrl (origin only). */
  rpc: { url: string; healthy: boolean; solanaCore?: string };
}

// Routes (served only on 127.0.0.1; Host must be 127.0.0.1:<port> or localhost:<port>):
//   GET  /                                  -> ui/index.html (no token needed for static files)
//   GET  /css/*, /js/*, /i18n/*, /fonts/*   -> files from a fixed map built at startup from the ui/ folder
//                                              (allowed: .html .css .js .json .woff2 .txt)
//   GET  /api/tools                         -> ApiResponse<ToolSummary[]>   (requires UI_TOKEN_HEADER)
//   GET  /api/status                        -> ApiResponse<StatusResponse>  (requires token)
//   POST /api/tools/:name  body = JSON input object -> ApiResponse<ToolResult> (requires token; Origin must match)
export type ToolResultResponse = ApiResponse<ToolResult>;
