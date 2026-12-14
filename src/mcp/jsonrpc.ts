// JSON-RPC 2.0 message parsing and response builders (single messages, no batches).

export type JsonRpcId = string | number;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

/** Result of parsing one line of input. */
export type ParsedMessage =
  | { kind: "request"; id: JsonRpcId; method: string; params: unknown }
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "response" }
  | { kind: "invalid"; id: JsonRpcId | null; error: JsonRpcErrorObject };

export class JsonRpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
  }
}

function isId(value: unknown): value is JsonRpcId {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function invalid(id: JsonRpcId | null, code: number, message: string): ParsedMessage {
  return { kind: "invalid", id, error: { code, message } };
}

export function parseMessage(line: string): ParsedMessage {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return invalid(null, PARSE_ERROR, "Parse error");
  }
  if (Array.isArray(msg)) {
    return invalid(null, INVALID_REQUEST, "Invalid Request: batches are not supported");
  }
  if (typeof msg !== "object" || msg === null) {
    return invalid(null, INVALID_REQUEST, "Invalid Request: message must be an object");
  }
  const obj = msg as Record<string, unknown>;
  const hasId = Object.hasOwn(obj, "id");
  const id = hasId && isId(obj["id"]) ? obj["id"] : null;

  if (obj["jsonrpc"] !== "2.0") {
    return invalid(id, INVALID_REQUEST, 'Invalid Request: jsonrpc must be "2.0"');
  }
  if (!Object.hasOwn(obj, "method") && (Object.hasOwn(obj, "result") || Object.hasOwn(obj, "error"))) {
    return { kind: "response" };
  }
  if (typeof obj["method"] !== "string") {
    return invalid(id, INVALID_REQUEST, "Invalid Request: method must be a string");
  }
  if (hasId && id === null) {
    return invalid(null, INVALID_REQUEST, "Invalid Request: id must be a string or number");
  }
  const params = obj["params"];
  if (params !== undefined && (typeof params !== "object" || params === null)) {
    return invalid(id, INVALID_REQUEST, "Invalid Request: params must be an object or array");
  }
  return id === null
    ? { kind: "notification", method: obj["method"], params }
    : { kind: "request", id, method: obj["method"], params };
}

export function resultResponse(id: JsonRpcId, result: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

export function errorResponse(id: JsonRpcId | null, error: JsonRpcErrorObject): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error });
}
