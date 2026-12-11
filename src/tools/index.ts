// Tool registry shared by the MCP server and the CLI.
import type { AnyToolDefinition } from "../mcp/types.ts";
import { anchorTools } from "./anchor.ts";
import { pdaTools } from "./pda.ts";
import { rentTools } from "./rent.ts";

export const allTools: AnyToolDefinition[] = [...anchorTools, ...pdaTools, ...rentTools];
