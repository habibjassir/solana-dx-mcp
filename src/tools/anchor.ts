// Anchor workspace tools: list programs and inspect IDLs (offline, from Anchor.toml and target/idl).
import path from "node:path";
import { flattenAccounts, formatIdlType, summarizeIdl } from "../anchor/idl.ts";
import type {
  Idl,
  IdlDefinedFields,
  IdlInstruction,
  IdlPda,
  IdlSeed,
  IdlTypeDef,
} from "../anchor/idl-types.ts";
import { ToolInputError, ok } from "../mcp/types.ts";
import type { ToolDefinition } from "../mcp/types.ts";
import { loadProgram, loadToolWorkspace, suggestPrograms, workspaceProperty } from "./common.ts";

// ---------------------------------------------------------------------------------------------
// anchor_list_programs

interface ProgramEntry {
  name: string;
  addresses: Record<string, string>;
  idl: string | null;
}

function toPosixRelative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

export const listProgramsTool: ToolDefinition<{ workspace?: string }> = {
  name: "anchor_list_programs",
  title: "List Anchor programs",
  description:
    "Lists the programs of a local Anchor workspace with their addresses per cluster (from Anchor.toml) and whether a built IDL exists in target/idl. Works offline; use it first to discover program names for anchor_get_idl.",
  inputSchema: {
    type: "object",
    properties: { workspace: workspaceProperty },
    additionalProperties: false,
  },
  cli: { command: "programs" },
  async handler(input, ctx) {
    const ws = await loadToolWorkspace(ctx, input.workspace);
    const programs: ProgramEntry[] = ws.programs.map((p) => ({
      name: p.name,
      addresses: { ...p.addresses },
      idl: p.idlPath !== undefined ? toPosixRelative(ws.root, p.idlPath) : null,
    }));

    const structured: Record<string, unknown> = { workspace: ws.root };
    if (ws.provider) structured["provider"] = { ...ws.provider };
    structured["programs"] = programs;
    if (ws.warnings && ws.warnings.length > 0) structured["warnings"] = [...ws.warnings];

    const lines: string[] = [`Anchor workspace: ${ws.root}`];
    if (ws.provider) {
      const parts: string[] = [];
      if (ws.provider.cluster !== undefined) parts.push(`cluster ${ws.provider.cluster}`);
      if (ws.provider.wallet !== undefined) parts.push(`wallet ${ws.provider.wallet}`);
      if (parts.length > 0) lines.push(`Provider: ${parts.join(", ")}`);
    }
    if (programs.length === 0) {
      lines.push("No programs found in Anchor.toml or target/idl.");
    } else {
      lines.push(`Programs (${programs.length}):`);
      const width = Math.max(...programs.map((p) => p.name.length));
      for (const p of programs) {
        const clusters = Object.entries(p.addresses);
        const addr = clusters.length > 0 ? clusters.map(([c, a]) => `${c} ${a}`).join(", ") : "no address in Anchor.toml";
        const idl = p.idl !== null ? `IDL ${p.idl}` : "no IDL (run `anchor build`)";
        lines.push(`  ${p.name.padEnd(width)}  ${idl}  ${addr}`);
      }
    }
    for (const warning of ws.warnings ?? []) lines.push(`warning: ${warning}`);
    return ok(lines.join("\n"), structured);
  },
};

// ---------------------------------------------------------------------------------------------
// anchor_get_idl

const SECTIONS = ["instructions", "accounts", "types", "errors", "events"] as const;
type Section = (typeof SECTIONS)[number];

interface GetIdlInput {
  program: string;
  view?: "summary" | "full";
  section?: Section;
  name?: string;
  workspace?: string;
}

const SINGULAR: Record<Section, string> = {
  instructions: "instruction",
  accounts: "account",
  types: "type",
  errors: "error",
  events: "event",
};

function describeSeed(seed: IdlSeed): string {
  switch (seed.kind) {
    case "const": {
      const bytes = Uint8Array.from(seed.value);
      const printable = bytes.length > 0 && bytes.every((b) => b >= 0x20 && b <= 0x7e);
      if (printable) return JSON.stringify(new TextDecoder().decode(bytes));
      return `bytes [${seed.value.join(", ")}]`;
    }
    case "arg":
      return `arg ${seed.path}`;
    case "account":
      return seed.account !== undefined ? `account ${seed.path} (${seed.account})` : `account ${seed.path}`;
  }
}

function describePda(pda: IdlPda): { seeds: string; program?: string } {
  const out: { seeds: string; program?: string } = { seeds: pda.seeds.map(describeSeed).join(", ") };
  if (pda.program) out.program = describeSeed(pda.program);
  return out;
}

interface InstructionAccountDetail {
  name: string;
  writable: boolean;
  signer: boolean;
  optional: boolean;
  address?: string;
  pda?: { seeds: string; program?: string };
  relations?: string[];
  docs?: string[];
}

interface InstructionDetail {
  name: string;
  docs?: string[];
  discriminator: number[];
  args: { name: string; type: string }[];
  accounts: InstructionAccountDetail[];
  returns?: string;
}

function describeInstruction(ix: IdlInstruction): InstructionDetail {
  const out: InstructionDetail = {
    name: ix.name,
    discriminator: [...ix.discriminator],
    args: ix.args.map((a) => ({ name: a.name, type: formatIdlType(a.type) })),
    accounts: flattenAccounts(ix.accounts).map((a) => {
      const acc: InstructionAccountDetail = {
        name: a.path,
        writable: a.writable === true,
        signer: a.signer === true,
        optional: a.optional === true,
      };
      if (a.address !== undefined) acc.address = a.address;
      if (a.pda) acc.pda = describePda(a.pda);
      if (a.relations && a.relations.length > 0) acc.relations = [...a.relations];
      if (a.docs) acc.docs = [...a.docs];
      return acc;
    }),
  };
  if (ix.docs) out.docs = [...ix.docs];
  if (ix.returns !== undefined) out.returns = formatIdlType(ix.returns);
  return out;
}

type FieldsDetail = { name: string; type: string }[] | string[];

function describeFields(fields: IdlDefinedFields | undefined): FieldsDetail | undefined {
  if (fields === undefined) return undefined;
  const result: { name: string; type: string }[] = [];
  const tuple: string[] = [];
  for (const f of fields) {
    if (typeof f === "object" && "name" in f && "type" in f && typeof f.name === "string") {
      result.push({ name: f.name, type: formatIdlType(f.type) });
    } else {
      tuple.push(formatIdlType(f as Parameters<typeof formatIdlType>[0]));
    }
  }
  return result.length > 0 ? result : tuple;
}

interface TypeDetail {
  name: string;
  kind: "struct" | "enum" | "type";
  docs?: string[];
  generics?: string[];
  serialization?: string;
  fields?: FieldsDetail;
  variants?: { name: string; fields?: FieldsDetail }[];
  alias?: string;
}

function describeTypeDef(def: IdlTypeDef): TypeDetail {
  const out: TypeDetail = { name: def.name, kind: def.type.kind };
  if (def.docs) out.docs = [...def.docs];
  if (def.generics) out.generics = def.generics.map((g) => (g.kind === "type" ? g.name : `const ${g.name}: ${g.type}`));
  if (def.serialization !== undefined) {
    out.serialization = typeof def.serialization === "string" ? def.serialization : `custom ${def.serialization.custom}`;
  }
  const ty = def.type;
  if (ty.kind === "struct") {
    const f = describeFields(ty.fields);
    out.fields = f ?? [];
  } else if (ty.kind === "enum") {
    out.variants = ty.variants.map((v) => {
      const f = describeFields(v.fields);
      return f !== undefined ? { name: v.name, fields: f } : { name: v.name };
    });
  } else {
    out.alias = formatIdlType(ty.alias);
  }
  return out;
}

function findTypeDef(idl: Idl, name: string): IdlTypeDef | undefined {
  return (idl.types ?? []).find((t) => t.name === name);
}

/** Readable, JSON-safe description of one entry of a section. */
function describeEntry(idl: Idl, section: Section, entryName: string): Record<string, unknown> {
  switch (section) {
    case "instructions": {
      const ix = idl.instructions.find((i) => i.name === entryName) as IdlInstruction;
      return { ...describeInstruction(ix) };
    }
    case "accounts":
    case "events": {
      const list = section === "accounts" ? (idl.accounts ?? []) : (idl.events ?? []);
      const entry = list.find((a) => a.name === entryName);
      const out: Record<string, unknown> = { name: entryName, discriminator: [...(entry?.discriminator ?? [])] };
      const def = findTypeDef(idl, entryName);
      if (def) {
        const d = describeTypeDef(def);
        if (d.docs) out["docs"] = d.docs;
        if (d.serialization !== undefined) out["serialization"] = d.serialization;
        if (d.fields !== undefined) out["fields"] = d.fields;
        if (d.variants !== undefined) out["variants"] = d.variants;
      }
      return out;
    }
    case "types":
      return { ...describeTypeDef(findTypeDef(idl, entryName) as IdlTypeDef) };
    case "errors": {
      const e = (idl.errors ?? []).find((x) => x.name === entryName);
      const out: Record<string, unknown> = { code: e?.code, name: entryName };
      if (e?.msg !== undefined) out["msg"] = e.msg;
      return out;
    }
  }
}

function sectionNames(idl: Idl, section: Section): string[] {
  switch (section) {
    case "instructions":
      return idl.instructions.map((i) => i.name);
    case "accounts":
      return (idl.accounts ?? []).map((a) => a.name);
    case "types":
      return (idl.types ?? []).map((t) => t.name);
    case "errors":
      return (idl.errors ?? []).map((e) => e.name);
    case "events":
      return (idl.events ?? []).map((e) => e.name);
  }
}

/** Raw normalized IDL entry (for view "full"). */
function rawEntry(idl: Idl, section: Section, entryName: string): unknown {
  switch (section) {
    case "instructions":
      return idl.instructions.find((i) => i.name === entryName);
    case "accounts":
      return (idl.accounts ?? []).find((a) => a.name === entryName);
    case "types":
      return findTypeDef(idl, entryName);
    case "errors":
      return (idl.errors ?? []).find((e) => e.name === entryName);
    case "events":
      return (idl.events ?? []).find((e) => e.name === entryName);
  }
}

const loose = (s: string) => s.toLowerCase().replaceAll("_", "").replaceAll("-", "");

/** Exact match first, then case/underscore-insensitive (so `initialize_vault` finds `initializeVault`). */
function matchName(names: string[], wanted: string): string | undefined {
  return names.find((n) => n === wanted) ?? names.find((n) => loose(n) === loose(wanted));
}

function resolveEntry(idl: Idl, wanted: string, section: Section | undefined): { section: Section; name: string } {
  const sections = section !== undefined ? [section] : SECTIONS;
  for (const s of sections) {
    const found = matchName(sectionNames(idl, s), wanted);
    if (found !== undefined) return { section: s, name: found };
  }
  if (section !== undefined) {
    const available = sectionNames(idl, section).join(", ") || "none";
    throw new ToolInputError(`No ${SINGULAR[section]} named "${wanted}" in ${idl.metadata.name}. Available ${section}: ${available}.`);
  }
  const available = SECTIONS.map((s) => `${s}: ${sectionNames(idl, s).join(", ") || "none"}`).join("; ");
  throw new ToolInputError(`Nothing named "${wanted}" in ${idl.metadata.name}. Available ${available}.`);
}

// ---- text rendering -------------------------------------------------------------------------

function accountFlags(a: InstructionAccountDetail): string {
  const flags: string[] = [];
  if (a.writable) flags.push("writable");
  if (a.signer) flags.push("signer");
  if (a.optional) flags.push("optional");
  if (a.pda) flags.push("pda");
  return flags.length > 0 ? ` (${flags.join(", ")})` : "";
}

function renderFields(fields: FieldsDetail): string {
  return fields.map((f) => (typeof f === "string" ? f : `${f.name}: ${f.type}`)).join(", ");
}

function renderEntry(section: Section, entry: Record<string, unknown>, indent: string): string[] {
  const lines: string[] = [];
  switch (section) {
    case "instructions": {
      const ix = entry as unknown as InstructionDetail;
      const sig = `${ix.name}(${ix.args.map((a) => `${a.name}: ${a.type}`).join(", ")})`;
      lines.push(`${indent}${sig}${ix.returns !== undefined ? ` -> ${ix.returns}` : ""}`);
      for (const d of ix.docs ?? []) lines.push(`${indent}  // ${d}`);
      if (ix.accounts.length === 0) lines.push(`${indent}  accounts: none`);
      else lines.push(`${indent}  accounts:`);
      for (const a of ix.accounts) {
        let line = `${indent}    ${a.name}${accountFlags(a)}`;
        if (a.address !== undefined) line += ` address ${a.address}`;
        if (a.pda) {
          line += ` seeds: ${a.pda.seeds}`;
          if (a.pda.program !== undefined) line += `; program: ${a.pda.program}`;
        }
        if (a.relations) line += `; relations: ${a.relations.join(", ")}`;
        lines.push(line);
      }
      break;
    }
    case "types": {
      const t = entry as unknown as TypeDetail;
      const generics = t.generics ? `<${t.generics.join(", ")}>` : "";
      const head = `${indent}${t.kind} ${t.name}${generics}${t.serialization !== undefined ? ` [${t.serialization}]` : ""}`;
      if (t.kind === "struct") lines.push(`${head} { ${renderFields(t.fields ?? [])} }`);
      else if (t.kind === "enum") {
        const variants = (t.variants ?? []).map((v) => (v.fields !== undefined ? `${v.name}(${renderFields(v.fields)})` : v.name));
        lines.push(`${head} { ${variants.join(" | ")} }`);
      } else lines.push(`${head} = ${t.alias ?? ""}`);
      for (const d of t.docs ?? []) lines.push(`${indent}  // ${d}`);
      break;
    }
    case "accounts":
    case "events": {
      const fields = entry["fields"] as FieldsDetail | undefined;
      lines.push(`${indent}${String(entry["name"])}${fields !== undefined ? ` { ${renderFields(fields)} }` : ""}`);
      lines.push(`${indent}  discriminator: [${(entry["discriminator"] as number[]).join(", ")}]`);
      break;
    }
    case "errors": {
      const msg = entry["msg"];
      lines.push(`${indent}${String(entry["code"])} ${String(entry["name"])}${typeof msg === "string" ? `: ${msg}` : ""}`);
      break;
    }
  }
  return lines;
}

function renderSummary(idl: Idl, address: string): string {
  const lines: string[] = [`${idl.metadata.name} v${idl.metadata.version} (IDL spec ${idl.metadata.spec})`];
  lines.push(`Address: ${address || "unknown"}`);
  lines.push(`Instructions (${idl.instructions.length}):`);
  for (const ix of idl.instructions) lines.push(...renderEntry("instructions", { ...describeInstruction(ix) }, "  "));
  const list = (label: string, names: string[]) => lines.push(`${label} (${names.length}): ${names.join(", ") || "none"}`);
  list("Accounts", sectionNames(idl, "accounts"));
  list("Types", sectionNames(idl, "types"));
  list("Events", sectionNames(idl, "events"));
  const errors = idl.errors ?? [];
  lines.push(`Errors (${errors.length}):${errors.length === 0 ? " none" : ""}`);
  for (const e of errors) lines.push(`  ${e.code} ${e.name}${e.msg !== undefined ? `: ${e.msg}` : ""}`);
  return lines.join("\n");
}

export const getIdlTool: ToolDefinition<GetIdlInput> = {
  name: "anchor_get_idl",
  title: "Show an Anchor IDL",
  description:
    "Shows the IDL of an Anchor program in the local workspace, read offline from target/idl (Anchor 0.30+ and legacy formats): a summary by default, or one section or entry (e.g. an instruction's args, accounts and PDA seeds). Use it to learn how to call a program or what its accounts, types, events and error codes are.",
  inputSchema: {
    type: "object",
    properties: {
      program: { type: "string", minLength: 1, description: "Program name as listed by anchor_list_programs (e.g. counter); case-insensitive, - and _ are equivalent." },
      view: {
        type: "string",
        enum: ["summary", "full"],
        description: 'Level of detail: "summary" (default) gives readable names, signatures and PDA seeds; "full" returns the normalized IDL JSON.',
      },
      section: {
        type: "string",
        enum: SECTIONS,
        description: "Limit the output to one IDL section; combine with name to show a single entry.",
      },
      name: {
        type: "string",
        minLength: 1,
        description: "Name of one entry to show (e.g. instruction increment, type Mode, error Overflow); searched in section if given, otherwise in every section.",
      },
      workspace: workspaceProperty,
    },
    required: ["program"],
    additionalProperties: false,
  },
  cli: { command: "idl", positional: ["program"], suggest: { program: suggestPrograms } },
  async handler(input, ctx) {
    const { idl, address: resolved } = await loadProgram(ctx, input.program, input.workspace);
    const address = resolved ?? "";
    const view = input.view ?? "summary";
    const program = idl.metadata.name;

    // Single entry.
    if (input.name !== undefined) {
      const { section, name } = resolveEntry(idl, input.name, input.section);
      const kind = SINGULAR[section];
      if (view === "full") {
        const entry = rawEntry(idl, section, name);
        return ok(JSON.stringify(entry, null, 2), { program, address, section, name, entry });
      }
      const entry = describeEntry(idl, section, name);
      const text = [`${program} ${kind} ${name}:`, ...renderEntry(section, entry, "  ")].join("\n");
      return ok(text, { program, address, section, name, entry });
    }

    // Whole section.
    if (input.section !== undefined) {
      const section = input.section;
      const names = sectionNames(idl, section);
      if (view === "full") {
        const entries = names.map((n) => rawEntry(idl, section, n));
        return ok(JSON.stringify(entries, null, 2), { program, address, section, entries });
      }
      const entries = names.map((n) => describeEntry(idl, section, n));
      const lines = [`${program} ${section} (${entries.length}):`];
      if (entries.length === 0) lines.push("  none");
      for (const e of entries) lines.push(...renderEntry(section, e, "  "));
      return ok(lines.join("\n"), { program, address, section, entries });
    }

    // Whole IDL.
    const normalized: Idl = { ...idl, address: idl.address || address };
    if (view === "full") return ok(JSON.stringify(normalized, null, 2), { idl: normalized });
    const summary = { ...summarizeIdl(idl), address };
    return ok(renderSummary(idl, address), { ...summary });
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const anchorTools: ToolDefinition<any>[] = [listProgramsTool, getIdlTool];
