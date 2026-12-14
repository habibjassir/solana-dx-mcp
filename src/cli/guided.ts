// Guided mode: interactive prompts for a tool's input, then the equivalent one-line command.
import { ToolInputError } from "../mcp/types.ts";
import type { AnyToolDefinition, JsonSchema, ToolContext } from "../mcp/types.ts";
import { validateInput } from "../mcp/validate.ts";
import { convertScalar, propKind, runCoerce } from "./args.ts";
import { colors, defaultShell, equivalentCommand, executeTool } from "./format.ts";
import type { Colors } from "./format.ts";
import type { CliInfo, CliIO } from "./run.ts";

type GuidedIO = CliIO & { prompt: NonNullable<CliIO["prompt"]> };

/** Thrown internally when the user ends input (Ctrl+D). */
class EndOfInput extends Error {
  override name = "EndOfInput";
}

const MAX_SUGGESTIONS = 20;

function line(io: GuidedIO, text = ""): void {
  io.stdout(`${text}\n`);
}

async function ask(io: GuidedIO, question: string): Promise<string> {
  const answer = await io.prompt(question);
  if (answer === null) throw new EndOfInput();
  return answer.trim();
}

function pickTool(tools: readonly AnyToolDefinition[], answer: string): AnyToolDefinition | undefined {
  if (/^\d+$/.test(answer)) return tools[Number(answer) - 1];
  const normalized = answer.split(/\s+/).join(" ");
  return tools.find((t) => t.cli.command === normalized || t.name === normalized);
}

/** Resolves a numbered choice ("2") against `choices`, else returns the answer as typed. */
function resolveChoice(answer: string, choices: readonly string[]): string {
  if (/^\d+$/.test(answer)) {
    const choice = choices[Number(answer) - 1];
    if (choice !== undefined) return choice;
  }
  return answer;
}

async function loadSuggestions(tool: AnyToolDefinition, prop: string, ctx: ToolContext): Promise<string[]> {
  const fn = tool.cli.suggest?.[prop];
  if (fn === undefined) return [];
  try {
    return (await fn(ctx)).slice(0, MAX_SUGGESTIONS);
  } catch {
    return [];
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface Answer {
  value: unknown;
  raw?: string[];
}

/** Asks for one property; undefined when an optional property is skipped. */
async function askProperty(
  tool: AnyToolDefinition,
  prop: string,
  required: boolean,
  ctx: ToolContext,
  io: GuidedIO,
  c: Colors,
): Promise<Answer | undefined> {
  const schema: JsonSchema = tool.inputSchema.properties[prop] ?? {};
  const kind = propKind(tool, prop);
  const isArray = schema.type === "array";
  const base = kind === "list" ? (schema.items ?? {}) : schema;

  line(io);
  line(io, `${c.bold(prop)} ${c.dim(required ? "(required)" : "(optional, Enter to skip)")}`);
  if (schema.description !== undefined) line(io, c.dim(`  ${schema.description}`));

  const enumValues = (base.enum ?? []).map(String);
  const suggestions = enumValues.length > 0 ? [] : await loadSuggestions(tool, prop, ctx);
  const choices = enumValues.length > 0 ? enumValues : suggestions;
  if (choices.length > 0) {
    line(io, c.dim(enumValues.length > 0 ? "  Choices:" : "  Suggestions (number or your own value):"));
    choices.forEach((choice, i) => line(io, `    ${i + 1}. ${choice}`));
  }

  if (kind === "json") {
    for (;;) {
      const answer = await ask(io, `${prop} (JSON): `);
      if (answer === "") {
        if (!required) return undefined;
        line(io, c.red("  A value is required."));
        continue;
      }
      try {
        return { value: JSON.parse(answer) as unknown };
      } catch (err) {
        line(io, c.red(`  Invalid JSON: ${errorText(err)}`));
      }
    }
  }

  if (kind === "coerce" || kind === "list" || isArray) {
    const many = isArray;
    if (many) line(io, c.dim("  One item per line; an empty line ends the list."));
    for (;;) {
      const raws: string[] = [];
      for (;;) {
        const answer = await ask(io, many ? `${prop}[${raws.length + 1}]: ` : `${prop}: `);
        if (answer === "") break;
        raws.push(resolveChoice(answer, choices));
        if (!many) break;
      }
      if (raws.length === 0) {
        if (!required) return undefined;
        line(io, c.red("  At least one value is required."));
        continue;
      }
      try {
        if (kind === "coerce") return { value: runCoerce(tool, prop, raws, prop), raw: raws };
        return { value: raws.map((r) => convertScalar(base, r, prop)) };
      } catch (err) {
        line(io, c.red(`  ${errorText(err)}`));
      }
    }
  }

  const isBoolean = schema.type === "boolean";
  for (;;) {
    const answer = await ask(io, isBoolean ? `${prop} (y/n): ` : `${prop}: `);
    if (answer === "") {
      if (!required) return undefined;
      line(io, c.red("  A value is required."));
      continue;
    }
    if (isBoolean) {
      const lower = answer.toLowerCase();
      if (["y", "yes", "true"].includes(lower)) return { value: true };
      if (["n", "no", "false"].includes(lower)) return { value: false };
      line(io, c.red("  Answer y or n."));
      continue;
    }
    try {
      const value = convertScalar(base, resolveChoice(answer, choices), prop);
      const errors = validateInput(schema, value, prop);
      if (errors.length > 0) {
        line(io, c.red(`  ${errors.join("; ")}`));
        continue;
      }
      return { value };
    } catch (err) {
      line(io, c.red(`  ${errorText(err)}`));
    }
  }
}

/** Interactive mode: pick a tool, answer its inputs, see the result and the equivalent command. */
export async function runGuided(
  tools: AnyToolDefinition[],
  ctx: ToolContext,
  io: GuidedIO,
  info: CliInfo,
): Promise<number> {
  const c = colors(io.color === true);
  try {
    line(io, `${c.bold(info.name)} ${info.version} - guided mode ${c.dim("(Ctrl+D to exit)")}`);
    line(io);
    if (tools.length === 0) {
      line(io, "No tools available.");
      return 0;
    }
    tools.forEach((t, i) => line(io, `  ${i + 1}. ${t.title} ${c.dim(`(${t.cli.command})`)}`));
    line(io);

    let tool: AnyToolDefinition | undefined;
    while (tool === undefined) {
      const answer = await ask(io, "Choose a tool (number or command): ");
      if (answer === "") continue;
      tool = pickTool(tools, answer);
      if (tool === undefined) line(io, c.red(`  Unknown choice: ${answer}`));
    }

    line(io);
    line(io, c.bold(tool.title));
    line(io, c.dim(tool.description));

    const required = new Set(tool.inputSchema.required ?? []);
    const props = Object.keys(tool.inputSchema.properties);
    const ordered = [...props.filter((p) => required.has(p)), ...props.filter((p) => !required.has(p))];
    const input: Record<string, unknown> = {};
    const raw = new Map<string, string[]>();
    for (const prop of ordered) {
      const answer = await askProperty(tool, prop, required.has(prop), ctx, io, c);
      if (answer === undefined) continue;
      input[prop] = answer.value;
      if (answer.raw !== undefined) raw.set(prop, answer.raw);
    }

    const command = equivalentCommand(tool, input, info, raw);
    const shell = defaultShell();
    // On Windows the default command targets Windows PowerShell 5.1; show the PowerShell 7 form when it differs.
    const pwshCommand = shell === "powershell" ? equivalentCommand(tool, input, info, raw, "pwsh") : command;
    line(io);
    const errors = validateInput(tool.inputSchema, input);
    let code: number;
    if (errors.length > 0) {
      io.stderr(`${c.red(`Invalid input:\n${errors.map((e) => `- ${e}`).join("\n")}`)}\n`);
      code = 2;
    } else {
      code = await executeTool(tool, input, ctx, io, false);
    }
    line(io);
    line(io, c.dim("Equivalent command:"));
    line(io, `  ${command}`);
    if (pwshCommand !== command) {
      line(io, c.dim("In PowerShell 7:"));
      line(io, `  ${pwshCommand}`);
    }
    return code;
  } catch (err) {
    if (err instanceof EndOfInput) {
      line(io);
      return 0;
    }
    if (err instanceof ToolInputError) {
      io.stderr(`${c.red(err.message)}\n`);
      return 2;
    }
    throw err;
  }
}
