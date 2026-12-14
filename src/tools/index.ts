// Tool registry shared by the MCP server and the CLI.
import type { AnyToolDefinition } from "../mcp/types.ts";
import { accountTools } from "./account.ts";
import { anchorTools } from "./anchor.ts";
import { pdaTools } from "./pda.ts";
import { recentTools } from "./recent.ts";
import { rentTools } from "./rent.ts";
import { txTools } from "./tx.ts";

export const allTools: AnyToolDefinition[] = [...anchorTools, ...pdaTools, ...rentTools, ...accountTools, ...txTools, ...recentTools];
