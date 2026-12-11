// Rent-exempt minimum, from a byte count or from an IDL account's estimated space.
import { accountSpace } from "../anchor/idl-size.ts";
import type { SpaceReport } from "../anchor/idl-size.ts";
import { DEFAULT_RENT, lamportsToSol, MAX_PERMITTED_DATA_LENGTH, rentExemptMinimum } from "../solana/rent.ts";
import { ok, ToolInputError } from "../mcp/types.ts";
import type { ToolDefinition } from "../mcp/types.ts";
import { asInputErrors, loadProgram, suggestPrograms, workspaceProperty } from "./common.ts";

interface RentInput {
  bytes?: number;
  program?: string;
  account?: string;
  dynamicBytes?: number;
  workspace?: string;
}

const accountKey = (s: string): string => s.toLowerCase().replace(/[-_\s]/g, "");

export const rentTool: ToolDefinition<RentInput> = {
  name: "rent_calculate",
  title: "Rent-exempt minimum",
  description:
    "Computes the rent-exempt minimum balance (lamports and SOL) for an account, either from a data length in bytes or from an Anchor IDL account's " +
    "estimated space. Works offline with the default rent parameters, so the result is an estimate.",
  inputSchema: {
    type: "object",
    properties: {
      bytes: {
        type: "integer",
        minimum: 0,
        maximum: MAX_PERMITTED_DATA_LENGTH,
        description: "Account data length in bytes (without the 128-byte storage overhead). Use this or program + account, not both.",
      },
      program: { type: "string", minLength: 1, description: "Workspace program whose IDL defines the account (use together with account)." },
      account: { type: "string", minLength: 1, description: "Account type name from the IDL, e.g. Counter (use together with program)." },
      dynamicBytes: {
        type: "integer",
        minimum: 0,
        maximum: MAX_PERMITTED_DATA_LENGTH,
        description:
          "Extra bytes to add to the fixed size for dynamic fields (String, Vec, bytes), e.g. the expected string length; account mode only. Defaults to 0.",
      },
      workspace: workspaceProperty,
    },
    additionalProperties: false,
  },
  cli: {
    command: "rent",
    positional: ["bytes"],
    suggest: { program: suggestPrograms },
  },
  async handler(input, ctx) {
    const byBytes = input.bytes !== undefined;
    const byAccount = input.program !== undefined || input.account !== undefined;
    if (byBytes && byAccount) {
      throw new ToolInputError("Pass either bytes, or program and account, not both.");
    }
    if (!byBytes && !byAccount) {
      throw new ToolInputError("Pass bytes (e.g. 165), or program and account (e.g. program counter, account Counter).");
    }

    const notes: string[] = [];
    let dataLen: number;
    let space: SpaceReport | undefined;

    if (byBytes) {
      if (input.dynamicBytes !== undefined) {
        throw new ToolInputError("dynamicBytes only applies with program and account; with bytes, include those bytes in bytes.");
      }
      dataLen = input.bytes as number;
    } else {
      if (input.program === undefined || input.account === undefined) {
        throw new ToolInputError(`Pass both program and account (missing ${input.program === undefined ? "program" : "account"}).`);
      }
      const loaded = await loadProgram(ctx, input.program, input.workspace);
      const wanted = input.account;
      const known = loaded.idl.accounts ?? [];
      const match = known.find((a) => a.name === wanted) ?? known.find((a) => accountKey(a.name) === accountKey(wanted));
      const report = await asInputErrors(() => accountSpace(loaded.idl, match?.name ?? wanted));
      space = report;
      if (report.total !== null) {
        dataLen = report.total;
        if (input.dynamicBytes !== undefined) notes.push(`${report.account} has a fixed size, so dynamicBytes was ignored.`);
      } else {
        dataLen = report.fixed + (input.dynamicBytes ?? 0);
        if (report.dynamicFields.length > 0) {
          const fields = report.dynamicFields.map((f) => `${f.path}: ${f.type}`).join(", ");
          notes.push(
            `${report.account} has dynamic fields (${fields}); the size is the fixed ${report.fixed} bytes (including 4-byte length prefixes) ` +
              `plus dynamicBytes=${input.dynamicBytes ?? 0}. Pass dynamicBytes with the expected content length to include them.`,
          );
        }
      }
      notes.push(...report.warnings);
    }

    const lamports = await asInputErrors(() => rentExemptMinimum(dataLen));
    const sol = lamportsToSol(lamports);
    const lines = [`${lamports} lamports (${sol} SOL) for ${dataLen} bytes of data (estimated with default rent parameters)`];
    if (space) {
      lines.push(
        `account ${space.account}: discriminator ${space.discriminator} + fields = fixed ${space.fixed} bytes` +
          (space.total === null ? `, plus ${input.dynamicBytes ?? 0} dynamic bytes` : ""),
      );
    }
    lines.push(`rent: ${DEFAULT_RENT.lamportsPerByteYear} lamports/byte-year x ${DEFAULT_RENT.exemptionThreshold} years, 128-byte overhead`);
    for (const note of notes) lines.push(`note: ${note}`);

    const structured: Record<string, unknown> = {
      dataLen,
      lamports,
      sol,
      estimated: true,
      rentParams: { lamportsPerByteYear: DEFAULT_RENT.lamportsPerByteYear, exemptionThreshold: DEFAULT_RENT.exemptionThreshold },
    };
    if (space) structured["space"] = space;
    structured["notes"] = notes;
    return ok(`${lines.join("\n")}\n`, structured);
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const rentTools: ToolDefinition<any>[] = [rentTool];
