// PDA tools: derive from typed seeds, or from the seeds an Anchor IDL declares for an instruction account.
import { decodeAccountData } from "../anchor/borsh.ts";
import type { DecodedValue } from "../anchor/decoded-types.ts";
import { toSnakeCase } from "../anchor/discriminator.ts";
import { flattenAccounts, formatIdlType } from "../anchor/idl.ts";
import type { Idl, IdlField, IdlInstruction, IdlInstructionAccount, IdlSeed, IdlType } from "../anchor/idl-types.ts";
import { getAccountInfo } from "../rpc/client.ts";
import type { RpcClient } from "../rpc/types.ts";
import { base58Encode } from "../solana/base58.ts";
import { findProgramAddress, MAX_SEEDS } from "../solana/pda.ts";
import { parsePubkey } from "../solana/pubkey.ts";
import { encodeSeed, SEED_TYPES } from "../solana/seeds.ts";
import type { SeedType } from "../solana/seeds.ts";
import { ok, ToolInputError } from "../mcp/types.ts";
import type { ToolContext, ToolDefinition } from "../mcp/types.ts";
import { asInputErrors, loadProgram, rpcCall, rpcFromContext, suggestPrograms, workspaceProperty } from "./common.ts";

const MAX_USER_SEEDS = MAX_SEEDS - 1;
/** Short timeout for reading a seed account: a validator that is not running should fail fast. */
const ONCHAIN_TIMEOUT_MS = 1500;
const MAX_REASON_LENGTH = 200;
/** Input length caps: generous for real names and values, small enough to keep parsing cheap. */
const MAX_PROGRAM_ID_LENGTH = 64;
const MAX_VALUE_LENGTH = 128;
const MAX_NAME_LENGTH = 128;

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

// ---------------------------------------------------------------------------------------------
// CLI coercion helpers.

const SEED_ALIASES: Readonly<Record<string, SeedType>> = {
  str: "string",
  hex: "bytes_hex",
  b58: "bytes_base58",
};

const SEED_EXAMPLE = "--seeds string:vault --seeds pubkey:<address> --seeds u64:42";

/** Parses a CLI seed "type:value" (split on the first colon). */
export function parseSeedArg(raw: string): { type: SeedType; value: string } {
  const colon = raw.indexOf(":");
  if (colon <= 0) {
    throw new ToolInputError(
      `Invalid seed ${JSON.stringify(raw)}: expected "type:value", for example ${SEED_EXAMPLE}. ` +
        `Types: ${SEED_TYPES.join(", ")} (aliases: str, hex, b58).`,
    );
  }
  const name = raw.slice(0, colon).trim().toLowerCase();
  const value = raw.slice(colon + 1);
  const type = SEED_ALIASES[name] ?? (SEED_TYPES as readonly string[]).find((t) => t === name);
  if (type === undefined) {
    throw new ToolInputError(
      `Unknown seed type ${JSON.stringify(name)} in ${JSON.stringify(raw)}. ` +
        `Types: ${SEED_TYPES.join(", ")} (aliases: str, hex, b58). Example: ${SEED_EXAMPLE}.`,
    );
  }
  return { type: type as SeedType, value };
}

/**
 * Parses repeated CLI "name=value" pairs (split on the first "=") into a plain object.
 * Keys are defined as own properties, so names like "__proto__" are kept instead of dropped.
 */
export function parsePairs(raw: string[], flag: string, valueHint: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of raw) {
    const eq = item.indexOf("=");
    const name = eq > 0 ? item.slice(0, eq).trim() : "";
    if (name === "") {
      throw new ToolInputError(
        `Invalid --${flag} value ${JSON.stringify(item)}: expected "name=${valueHint}", for example --${flag} name=${valueHint}.`,
      );
    }
    Object.defineProperty(out, name, { value: item.slice(eq + 1).trim(), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// pda_derive

interface DeriveInput {
  programId: string;
  seeds: { type: SeedType; value: string }[];
  workspace?: string;
}

async function resolveProgramId(ctx: ToolContext, programId: string, workspace?: string): Promise<{ address: string; name?: string }> {
  let pubkeyError: string;
  try {
    return { address: base58Encode(parsePubkey(programId)) };
  } catch (err) {
    pubkeyError = err instanceof Error ? err.message : String(err);
  }
  let loaded;
  try {
    loaded = await loadProgram(ctx, programId, workspace);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ToolInputError(
      `"${programId}" is neither a program address nor a workspace program. As an address: ${pubkeyError} As a program name: ${reason}`,
    );
  }
  if (loaded.address === undefined) {
    throw new ToolInputError(
      `Program "${loaded.program.name}" has no address in its IDL or Anchor.toml. Pass the program id as a base58 address instead.`,
    );
  }
  return { address: base58Encode(await asInputErrors(() => parsePubkey(loaded.address as string))), name: loaded.program.name };
}

export const derivePdaTool: ToolDefinition<DeriveInput> = {
  name: "pda_derive",
  title: "Derive a PDA",
  description:
    "Derives a program-derived address (canonical bump) from a program id and typed seeds, encoded the way Anchor programs encode them " +
    "(strings as UTF-8, integers little-endian, pubkeys as 32 bytes). Works offline; the program can also be named by its Anchor workspace name.",
  inputSchema: {
    type: "object",
    properties: {
      programId: {
        type: "string",
        minLength: 1,
        maxLength: MAX_PROGRAM_ID_LENGTH,
        description: "Program id as a base58 address, or the name of a program in the Anchor workspace (its address is read from the IDL or Anchor.toml).",
      },
      seeds: {
        type: "array",
        maxItems: MAX_USER_SEEDS,
        description:
          `Seeds in order (at most ${MAX_USER_SEEDS}; each encodes to at most 32 bytes); the bump is found automatically. ` +
          `MCP: [{"type": "string", "value": "vault"}, {"type": "pubkey", "value": "<pubkey>"}]; CLI: --seeds string:vault --seeds pubkey:<pubkey> (repeatable, in order).`,
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: SEED_TYPES,
              description:
                "How to encode the value: string (UTF-8), pubkey (base58, 32 bytes), bool (true/false), u8..u128 / i8..i128 (decimal, little-endian), bytes_hex, bytes_base58.",
            },
            value: { type: "string", maxLength: MAX_VALUE_LENGTH, description: "Seed value as text, interpreted according to type." },
          },
          required: ["type", "value"],
          additionalProperties: false,
        },
      },
      workspace: workspaceProperty,
    },
    required: ["programId", "seeds"],
    additionalProperties: false,
  },
  cli: {
    command: "pda derive",
    positional: ["programId"],
    coerce: { seeds: (raw) => raw.map(parseSeedArg) },
    suggest: { programId: suggestPrograms },
  },
  async handler(input, ctx) {
    if (input.seeds.length > MAX_USER_SEEDS) {
      throw new ToolInputError(`Too many seeds: got ${input.seeds.length}, the maximum is ${MAX_USER_SEEDS} (the bump uses the 16th slot).`);
    }
    const program = await resolveProgramId(ctx, input.programId, input.workspace);
    const encoded = input.seeds.map((seed, i) => {
      try {
        return encodeSeed(seed.type, seed.value);
      } catch (err) {
        throw new ToolInputError(`Seed ${i + 1} (${seed.type}): ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    encoded.forEach((bytes, i) => {
      if (bytes.length > 32) {
        throw new ToolInputError(`Seed ${i + 1} (${input.seeds[i]?.type}) is ${bytes.length} bytes; each seed can be at most 32 bytes.`);
      }
    });
    const { address, bump } = await asInputErrors(() => findProgramAddress(encoded, parsePubkey(program.address)));
    const seeds = input.seeds.map((seed, i) => ({ type: seed.type, value: seed.value, hex: toHex(encoded[i] ?? new Uint8Array()) }));
    const addr = base58Encode(address);
    const lines = [
      addr,
      `bump ${bump}`,
      `program ${program.address}${program.name !== undefined ? ` (${program.name})` : ""}`,
      seeds.length === 0 ? "seeds: (none)" : "seeds:",
      ...seeds.map((s, i) => `  ${i + 1}. ${s.type} ${JSON.stringify(s.value)} -> ${s.hex === "" ? "(empty)" : s.hex}`),
    ];
    return ok(`${lines.join("\n")}\n`, { address: addr, bump, programId: program.address, seeds });
  },
};

// ---------------------------------------------------------------------------------------------
// pda_from_idl

interface FromIdlInput {
  program: string;
  instruction: string;
  account: string;
  args?: Record<string, string>;
  accounts?: Record<string, string>;
  workspace?: string;
}

type FlatAccount = IdlInstructionAccount & { path: string };

interface SeedOut {
  kind: "const" | "arg" | "account";
  description: string;
  hex: string;
  /** "onchain" when the value was read from the validator. */
  source?: "onchain";
}

interface ResolvedSeed {
  bytes: Uint8Array;
  description: string;
  source?: "onchain";
}

interface Derived {
  address: Uint8Array;
  bump: number;
  program: Uint8Array;
  seeds: SeedOut[];
}

/** Normalizes names so camelCase and snake_case (per dotted segment) compare equal. */
function normKey(path: string): string {
  return path
    .split(".")
    .map((s) => toSnakeCase(s.trim()))
    .join(".");
}

function sameName(a: string, b: string): boolean {
  return a === b || normKey(a) === normKey(b);
}

function describeConst(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const printable = bytes.length > 0 && /^[\x20-\x7e]+$/.test(text);
  return printable ? `const ${JSON.stringify(text)}` : `const 0x${toHex(bytes)}`;
}

const INTEGER_TYPES = new Set(["u8", "u16", "u32", "u64", "u128", "i8", "i16", "i32", "i64", "i128"]);

/** Seed type used to encode an argument of this IDL type, or undefined if unsupported. */
function seedTypeFor(type: IdlType): SeedType | undefined {
  if (typeof type === "string") {
    if (INTEGER_TYPES.has(type)) return type as SeedType;
    if (type === "bool" || type === "pubkey" || type === "string") return type;
    if (type === "bytes") return "bytes_hex";
    return undefined;
  }
  if ("vec" in type && type.vec === "u8") return "bytes_hex";
  if ("array" in type && type.array[0] === "u8") return "bytes_hex";
  return undefined;
}

type DecodedAccountRead = { ok: true; account: string; value: DecodedValue } | { ok: false; reason: string };

function shortMessage(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
  return text.length > MAX_REASON_LENGTH ? `${text.slice(0, MAX_REASON_LENGTH)}...` : text;
}

class IdlPdaResolver {
  readonly missing = new Map<string, string>();
  private readonly flat: FlatAccount[];
  private readonly args: Map<string, string>;
  private readonly accounts: Map<string, string>;
  private readonly stack: string[] = [];
  /** Derived PDAs by account path (null when inputs are missing), so shared seeds are derived once per run. */
  private readonly derived = new Map<string, Derived | null>();
  private readonly idl: Idl;
  private readonly ix: IdlInstruction;
  private readonly defaultProgram: string | undefined;
  private readonly ctx: ToolContext;
  private rpc: Promise<RpcClient> | undefined;
  /** Accounts read from the validator, by address (a failed read is cached too). */
  private readonly onchain = new Map<string, Promise<DecodedAccountRead>>();

  constructor(
    idl: Idl,
    ix: IdlInstruction,
    args: Record<string, string>,
    accounts: Record<string, string>,
    defaultProgram: string | undefined,
    ctx: ToolContext,
  ) {
    this.ctx = ctx;
    this.idl = idl;
    this.ix = ix;
    this.defaultProgram = defaultProgram;
    this.flat = flattenAccounts(ix.accounts);
    this.args = new Map(Object.entries(args).map(([k, v]) => [normKey(k), v]));
    this.accounts = new Map(Object.entries(accounts).map(([k, v]) => [normKey(k), v]));
  }

  /** Accounts matching a seed path: by full path first, then by short name (which may match several). */
  findAccounts(path: string): FlatAccount[] {
    let matches = this.flat.filter((a) => a.path === path);
    if (matches.length === 0) matches = this.flat.filter((a) => normKey(a.path) === normKey(path));
    if (matches.length === 0) matches = this.flat.filter((a) => a.name === path);
    if (matches.length === 0) matches = this.flat.filter((a) => normKey(a.name) === normKey(path));
    return matches;
  }

  private addMissing(key: string, line: string): void {
    if (!this.missing.has(key)) this.missing.set(key, line);
  }

  // --- args -----------------------------------------------------------------------------------

  /** Resolves the IDL type at a dotted path into the instruction args (struct fields only). */
  private argType(path: string): IdlType {
    const [first, ...rest] = path.split(".");
    const arg: IdlField | undefined = this.ix.args.find((a) => sameName(a.name, first ?? ""));
    if (!arg) {
      const names = this.ix.args.map((a) => a.name).join(", ") || "none";
      throw new ToolInputError(`Seed refers to argument "${path}", which instruction "${this.ix.name}" does not have. Arguments: ${names}.`);
    }
    let type: IdlType = arg.type;
    let at = arg.name;
    for (const segment of rest) {
      type = this.fieldType(type, segment, at);
      at = `${at}.${segment}`;
    }
    return type;
  }

  private fieldType(type: IdlType, field: string, at: string): IdlType {
    if (typeof type === "string" || !("defined" in type)) {
      throw new ToolInputError(`Cannot read field "${field}" of argument "${at}" (${formatIdlType(type)}): not a struct.`);
    }
    const def = (this.idl.types ?? []).find((t) => t.name === type.defined.name);
    if (!def || def.type.kind !== "struct") {
      throw new ToolInputError(`Cannot read field "${field}" of argument "${at}": type ${type.defined.name} is not a struct in the IDL.`);
    }
    const fields = (def.type.fields ?? []).filter((f): f is IdlField => typeof f === "object" && f !== null && "name" in f && "type" in f);
    const found = fields.find((f) => sameName(f.name, field));
    if (!found) {
      throw new ToolInputError(`Struct ${def.name} (argument "${at}") has no field "${field}". Fields: ${fields.map((f) => f.name).join(", ") || "none"}.`);
    }
    // Substitute one level of generic type parameters.
    const params = def.generics ?? [];
    const given = type.defined.generics ?? [];
    let result = found.type;
    if (typeof result === "object" && "generic" in result) {
      const name = result.generic;
      const index = params.findIndex((p) => p.name === name);
      const value = index >= 0 ? given[index] : undefined;
      if (value?.kind !== "type") {
        throw new ToolInputError(`Cannot resolve generic "${name}" of field "${at}.${field}".`);
      }
      result = value.type;
    }
    return result;
  }

  private resolveArg(path: string): { bytes: Uint8Array; description: string } | null {
    const type = this.argType(path);
    const typeName = formatIdlType(type);
    const seedType = seedTypeFor(type);
    if (seedType === undefined) {
      throw new ToolInputError(`Argument seed "${path}" has type ${typeName}, which this tool cannot encode as a seed yet.`);
    }
    const value = this.args.get(normKey(path));
    if (value === undefined) {
      const hint = seedType === "bytes_hex" ? "<hex>" : seedType === "pubkey" ? "<pubkey>" : "<value>";
      this.addMissing(
        `arg:${normKey(path)}`,
        `arg "${path}" (${typeName}): pass args: { "${path}": "${hint}" } (MCP) or --args ${path}=${hint} (CLI)`,
      );
      return null;
    }
    let bytes: Uint8Array;
    try {
      bytes = encodeSeed(seedType, value);
    } catch (err) {
      throw new ToolInputError(`Invalid value for arg "${path}" (${typeName}): ${err instanceof Error ? err.message : String(err)}`);
    }
    if (typeof type === "object" && "array" in type && typeof type.array[1] === "number" && bytes.length !== type.array[1]) {
      throw new ToolInputError(`Invalid value for arg "${path}" (${typeName}): expected ${type.array[1]} bytes, got ${bytes.length}.`);
    }
    return { bytes, description: `arg ${path} (${typeName}) = ${value}` };
  }

  // --- accounts -------------------------------------------------------------------------------

  private userPubkey(label: string, value: string): Uint8Array {
    try {
      return parsePubkey(value);
    } catch (err) {
      throw new ToolInputError(`Invalid pubkey for account "${label}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async resolveAccount(seed: { path: string; account?: string }): Promise<ResolvedSeed | null> {
    const path = seed.path;
    const direct = this.accounts.get(normKey(path));
    if (direct !== undefined) return { bytes: this.userPubkey(path, direct), description: `account ${path} = ${direct.trim()}` };
    if (seed.account !== undefined && path.includes(".")) return this.resolveOnchain(path, seed.account);
    return this.resolveAccountAddress(path);
  }

  private readAccount(address: string): Promise<DecodedAccountRead> {
    let pending = this.onchain.get(address);
    if (!pending) {
      pending = this.readAccountUncached(address);
      this.onchain.set(address, pending);
    }
    return pending;
  }

  private async readAccountUncached(address: string): Promise<DecodedAccountRead> {
    try {
      this.rpc ??= rpcFromContext(this.ctx, undefined, { timeoutMs: ONCHAIN_TIMEOUT_MS });
      const client = await this.rpc;
      const { value } = await rpcCall(() => getAccountInfo(client, address));
      if (value === null) return { ok: false, reason: `account ${address} does not exist on the validator` };
      if (this.defaultProgram !== undefined && value.owner !== this.defaultProgram) {
        return { ok: false, reason: `account ${address} is not owned by ${this.defaultProgram} (owner: ${value.owner})` };
      }
      const data = Uint8Array.from(Buffer.from(value.data[0], "base64"));
      const decoded = decodeAccountData(this.idl, data);
      if (!decoded) return { ok: false, reason: `account ${address} does not match any account type in the IDL` };
      if (decoded.value === null) {
        return { ok: false, reason: `account ${address} (${decoded.account}) could not be decoded: ${decoded.warnings.join("; ") || "no value"}` };
      }
      return { ok: true, account: decoded.account, value: decoded.value };
    } catch (err) {
      return { ok: false, reason: shortMessage(err) };
    }
  }

  /** Resolves a seed that reads a field (path "base.field") of another account, reading that account from the validator. */
  private async resolveOnchain(path: string, accountType: string): Promise<ResolvedSeed | null> {
    const dot = path.indexOf(".");
    const base = path.slice(0, dot);
    const field = path.slice(dot + 1);
    const baseAddress = await this.resolveAccountAddress(base);
    if (!baseAddress) return null;
    const address = base58Encode(baseAddress.bytes);
    const fail = (reason: string): null => {
      this.addMissing(
        `account:${normKey(path)}`,
        `account field "${path}" (${accountType}): ${reason}; or pass its value: accounts: { "${path}": "<pubkey>" } (MCP) or --accounts ${path}=<pubkey> (CLI)`,
      );
      return null;
    };
    const read = await this.readAccount(address);
    if (!read.ok) return fail(`could not read "${base}" from the validator: ${read.reason}`);
    if (!sameName(read.account, accountType)) {
      return fail(`"${base}" (${address}) is a ${read.account} account, but the seed expects ${accountType}`);
    }
    try {
      let type: IdlType = { defined: { name: read.account } };
      let value: DecodedValue = read.value;
      let at = read.account;
      for (const segment of field.split(".")) {
        type = this.fieldType(type, segment, at);
        at = `${at}.${segment}`;
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          return fail(`could not read "${base}" from the validator: field "${segment}" is missing in the decoded ${read.account}`);
        }
        const key: string | undefined = Object.keys(value).find((k) => sameName(k, segment));
        const next: DecodedValue | undefined = key === undefined ? undefined : value[key];
        if (next === undefined) return fail(`could not read "${base}" from the validator: field "${segment}" is missing in the decoded ${read.account}`);
        value = next;
      }
      const typeName = formatIdlType(type);
      const seedType = seedTypeFor(type);
      if (seedType === undefined) return fail(`field ${field} has type ${typeName}, which this tool cannot encode as a seed yet`);
      if (value === null || typeof value === "object" || (typeof value === "string" && value.includes("\u2026"))) {
        return fail(`field ${field} (${typeName}) has a value that cannot be used as a seed`);
      }
      const text = String(value);
      const bytes = encodeSeed(seedType, text);
      return { bytes, description: `account ${path} (${accountType}) = ${text} (read from ${address})`, source: "onchain" };
    } catch (err) {
      return fail(`field ${field} cannot be used as a seed: ${shortMessage(err)}`);
    }
  }

  /** Address of an account named by a seed path: user input, fixed address or a (recursive) PDA. */
  private async resolveAccountAddress(path: string): Promise<ResolvedSeed | null> {
    const direct = this.accounts.get(normKey(path));
    if (direct !== undefined) return { bytes: this.userPubkey(path, direct), description: `account ${path} = ${direct.trim()}` };

    const matches = this.findAccounts(path);
    if (matches.length > 1) {
      this.addMissing(
        `account:${normKey(path)}`,
        `account "${path}" is ambiguous (${matches.map((a) => a.path).join(", ")}); pass accounts: { "${path}": "<pubkey>" } (MCP) or --accounts ${path}=<pubkey> (CLI)`,
      );
      return null;
    }
    const acc = matches[0];
    if (acc) {
      const given = this.accounts.get(normKey(acc.path)) ?? this.accounts.get(normKey(acc.name));
      if (given !== undefined) return { bytes: this.userPubkey(acc.path, given), description: `account ${acc.path} = ${given.trim()}` };
      if (acc.address !== undefined) {
        return { bytes: this.userPubkey(acc.path, acc.address), description: `account ${acc.path} = ${acc.address} (fixed address)` };
      }
      if (acc.pda) {
        if (this.stack.includes(acc.path)) {
          this.addMissing(
            `account:${normKey(acc.path)}`,
            `account "${acc.path}": its PDA seeds are cyclic (${[...this.stack, acc.path].join(" -> ")}); pass accounts: { "${acc.path}": "<pubkey>" } (MCP) or --accounts ${acc.path}=<pubkey> (CLI)`,
          );
          return null;
        }
        const inner = await this.derive(acc);
        if (!inner) return null;
        const addr = base58Encode(inner.address);
        return { bytes: inner.address, description: `account ${acc.path} = ${addr} (PDA, bump ${inner.bump})` };
      }
    }
    const name = acc?.path ?? path;
    this.addMissing(
      `account:${normKey(name)}`,
      `account "${name}": pass accounts: { "${name}": "<pubkey>" } (MCP) or --accounts ${name}=<pubkey> (CLI)`,
    );
    return null;
  }

  // --- seeds ----------------------------------------------------------------------------------

  private async resolveSeed(seed: IdlSeed): Promise<ResolvedSeed | null> {
    if (seed.kind === "const") {
      const bytes = Uint8Array.from(seed.value);
      return { bytes, description: describeConst(bytes) };
    }
    if (seed.kind === "arg") return this.resolveArg(seed.path);
    return this.resolveAccount(seed);
  }

  private async resolveProgram(acc: FlatAccount): Promise<Uint8Array | null> {
    const seed = acc.pda?.program;
    if (!seed) {
      if (this.defaultProgram === undefined) {
        throw new ToolInputError(`The program has no address in its IDL or Anchor.toml, so the PDA of "${acc.path}" cannot be derived.`);
      }
      return parsePubkey(this.defaultProgram);
    }
    const resolved = await this.resolveSeed(seed);
    if (!resolved) return null;
    if (resolved.bytes.length !== 32) {
      throw new ToolInputError(`The PDA program of "${acc.path}" (${resolved.description}) is ${resolved.bytes.length} bytes; a program id must be 32 bytes.`);
    }
    return resolved.bytes;
  }

  async derive(acc: FlatAccount): Promise<Derived | null> {
    const pda = acc.pda;
    if (!pda) throw new ToolInputError(`Account "${acc.path}" is not a PDA.`);
    const cached = this.derived.get(acc.path);
    if (cached !== undefined) return cached;
    const result = await this.deriveUncached(acc, pda);
    this.derived.set(acc.path, result);
    return result;
  }

  private async deriveUncached(acc: FlatAccount, pda: NonNullable<FlatAccount["pda"]>): Promise<Derived | null> {
    this.stack.push(acc.path);
    try {
      const resolved: { kind: IdlSeed["kind"]; r: ResolvedSeed | null }[] = [];
      for (const s of pda.seeds) resolved.push({ kind: s.kind, r: await this.resolveSeed(s) });
      const program = await this.resolveProgram(acc);
      if (program === null || resolved.some((x) => x.r === null)) return null;
      const bytes = resolved.map((x) => (x.r as { bytes: Uint8Array }).bytes);
      const { address, bump } = findProgramAddress(bytes, program);
      const seeds = resolved.map((x) => {
        const r = x.r as ResolvedSeed;
        const out: SeedOut = { kind: x.kind, description: r.description, hex: toHex(r.bytes) };
        if (r.source !== undefined) out.source = r.source;
        return out;
      });
      return { address, bump, program, seeds };
    } catch (err) {
      if (err instanceof ToolInputError) throw err;
      throw new ToolInputError(`Cannot derive the PDA of "${acc.path}": ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.stack.pop();
    }
  }
}

function findInstruction(idl: Idl, name: string): IdlInstruction {
  const ix = idl.instructions.find((i) => i.name === name) ?? idl.instructions.find((i) => sameName(i.name, name));
  if (!ix) {
    const names = idl.instructions.map((i) => i.name).join(", ") || "none";
    throw new ToolInputError(`Instruction "${name}" not found in ${idl.metadata.name}. Instructions: ${names}.`);
  }
  return ix;
}

function findPdaAccount(ix: IdlInstruction, name: string): FlatAccount {
  const flat = flattenAccounts(ix.accounts);
  const pdaList = flat.filter((a) => a.pda).map((a) => a.path).join(", ") || "none";
  let matches = flat.filter((a) => a.path === name);
  if (matches.length === 0) matches = flat.filter((a) => normKey(a.path) === normKey(name));
  if (matches.length === 0) matches = flat.filter((a) => a.name === name);
  if (matches.length === 0) matches = flat.filter((a) => normKey(a.name) === normKey(name));
  if (matches.length === 0) {
    throw new ToolInputError(`Account "${name}" not found in instruction "${ix.name}". PDA accounts: ${pdaList}.`);
  }
  if (matches.length > 1) {
    throw new ToolInputError(`Account "${name}" is ambiguous in "${ix.name}": ${matches.map((a) => a.path).join(", ")}. Use the full path.`);
  }
  const acc = matches[0] as FlatAccount;
  if (!acc.pda) {
    throw new ToolInputError(`Account "${acc.path}" of "${ix.name}" has no PDA seeds in the IDL. PDA accounts: ${pdaList}.`);
  }
  return acc;
}

export const pdaFromIdlTool: ToolDefinition<FromIdlInput> = {
  name: "pda_from_idl",
  title: "Derive a PDA from the IDL",
  description:
    "Derives the address of an instruction account from the PDA seeds declared in the Anchor IDL, resolving constant seeds, instruction arguments, " +
    "other accounts (including fixed addresses and nested PDAs) and the seed program. Works offline, except for seeds that read a field of another account: those read it from the local validator (SOLANA_DX_RPC_URL). If an input is missing, the error lists every value to pass.",
  inputSchema: {
    type: "object",
    properties: {
      program: { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH, description: "Name of the program in the Anchor workspace (as in Anchor.toml or target/idl)." },
      instruction: { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH, description: "Instruction name as in the IDL (snake_case and camelCase are both accepted)." },
      account: {
        type: "string",
        minLength: 1,
        maxLength: MAX_NAME_LENGTH,
        description: "Instruction account to derive: its name, or its dotted path for accounts inside a composite (e.g. vault_accounts.vault).",
      },
      args: {
        type: "object",
        additionalProperties: { type: "string", maxLength: MAX_VALUE_LENGTH },
        description:
          "Instruction argument values used by arg seeds, keyed by seed path (a dotted path reaches into a struct argument). " +
          "Integers in decimal, bools as true/false, pubkeys in base58, byte arrays in hex. " +
          "MCP: {\"vault_id\": \"7\"}; CLI: --args vault_id=7 (repeatable).",
      },
      accounts: {
        type: "object",
        additionalProperties: { type: "string", maxLength: MAX_VALUE_LENGTH },
        description:
          "Base58 pubkeys for accounts used by account seeds, keyed by account path or name. " +
          "MCP: {\"authority\": \"<pubkey>\"}; CLI: --accounts authority=<pubkey> (repeatable).",
      },
      workspace: workspaceProperty,
    },
    required: ["program", "instruction", "account"],
    additionalProperties: false,
  },
  cli: {
    command: "pda idl",
    positional: ["program", "instruction", "account"],
    coerce: {
      args: (raw) => parsePairs(raw, "args", "value"),
      accounts: (raw) => parsePairs(raw, "accounts", "pubkey"),
    },
    suggest: { program: suggestPrograms },
  },
  async handler(input, ctx) {
    const loaded = await loadProgram(ctx, input.program, input.workspace);
    const ix = findInstruction(loaded.idl, input.instruction);
    const acc = findPdaAccount(ix, input.account);
    const resolver = new IdlPdaResolver(loaded.idl, ix, input.args ?? {}, input.accounts ?? {}, loaded.address, ctx);
    const derived = await resolver.derive(acc);
    if (!derived) {
      const lines = [...resolver.missing.values()].map((l) => `- ${l}`);
      throw new ToolInputError(`Cannot derive "${acc.path}" of ${loaded.idl.metadata.name}.${ix.name}; missing inputs:\n${lines.join("\n")}`);
    }
    const address = base58Encode(derived.address);
    const program = base58Encode(derived.program);
    const text = [
      address,
      `bump ${derived.bump}`,
      `program ${program}`,
      `account ${acc.path} of ${loaded.idl.metadata.name}.${ix.name}`,
      derived.seeds.length === 0 ? "seeds: (none)" : "seeds:",
      ...derived.seeds.map((s, i) => `  ${i + 1}. ${s.description} -> ${s.hex === "" ? "(empty)" : s.hex}`),
    ];
    return ok(`${text.join("\n")}\n`, {
      address,
      bump: derived.bump,
      program,
      instruction: ix.name,
      account: acc.path,
      seeds: derived.seeds,
    });
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const pdaTools: ToolDefinition<any>[] = [derivePdaTool, pdaFromIdlTool];
