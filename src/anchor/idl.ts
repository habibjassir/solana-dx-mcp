// IDL loading and normalization to the frozen Anchor 0.30+ shape (see idl-types.ts).
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { accountDiscriminator, eventDiscriminator, instructionDiscriminator } from "./discriminator.ts";
import type {
  Idl,
  IdlAccount,
  IdlConst,
  IdlDefinedFields,
  IdlErrorCode,
  IdlEvent,
  IdlField,
  IdlGenericArg,
  IdlInstruction,
  IdlInstructionAccount,
  IdlInstructionAccountItem,
  IdlPda,
  IdlPrimitive,
  IdlSeed,
  IdlType,
  IdlTypeDef,
  IdlTypeDefTy,
} from "./idl-types.ts";

type Json = Record<string, unknown>;

const PRIMITIVES: ReadonlySet<string> = new Set<IdlPrimitive>([
  "bool", "u8", "i8", "u16", "i16", "u32", "i32", "f32", "u64", "i64", "f64",
  "u128", "i128", "u256", "i256", "bytes", "string", "pubkey",
]);

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(at: string, message: string): never {
  throw new Error(`${message} at ${at}`);
}

function obj(value: unknown, at: string): Json {
  if (!isObject(value)) fail(at, "Expected an object");
  return value;
}

function arr(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) fail(at, "Expected an array");
  return value;
}

function optArr(value: unknown, at: string): unknown[] {
  return value === undefined || value === null ? [] : arr(value, at);
}

function str(value: unknown, at: string): string {
  if (typeof value !== "string") fail(at, "Expected a string");
  return value;
}

function bool(value: unknown, at: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") fail(at, "Expected a boolean");
  return value;
}

function docs(value: unknown, at: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  return arr(value, at).map((d, i) => str(d, `${at}[${i}]`));
}

function bytes(value: unknown, at: string): number[] {
  return arr(value, at).map((b, i) => {
    if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255) fail(`${at}[${i}]`, "Expected a byte (0-255)");
    return b;
  });
}

// ---------------------------------------------------------------------------------------------
// Types (shared by both formats; `legacy` enables publicKey and {defined: "Name"}).

function parseType(raw: unknown, at: string, legacy: boolean): IdlType {
  if (typeof raw === "string") {
    if (PRIMITIVES.has(raw)) return raw as IdlPrimitive;
    if (raw === "publicKey") return "pubkey";
    fail(at, `Unsupported IDL type "${raw}"`);
  }
  if (!isObject(raw)) fail(at, "Unsupported IDL type");
  if ("option" in raw) return { option: parseType(raw["option"], `${at}.option`, legacy) };
  if ("coption" in raw) return { coption: parseType(raw["coption"], `${at}.coption`, legacy) };
  if ("vec" in raw) return { vec: parseType(raw["vec"], `${at}.vec`, legacy) };
  if ("array" in raw) {
    const a = arr(raw["array"], `${at}.array`);
    if (a.length !== 2) fail(`${at}.array`, "Expected [type, length]");
    const inner = parseType(a[0], `${at}.array[0]`, legacy);
    const len = a[1];
    if (typeof len === "number" && Number.isInteger(len) && len >= 0) return { array: [inner, len] };
    if (isObject(len) && typeof len["generic"] === "string") return { array: [inner, { generic: len["generic"] }] };
    fail(`${at}.array[1]`, "Expected an array length");
  }
  if ("defined" in raw) {
    const d = raw["defined"];
    if (typeof d === "string") return { defined: { name: d } };
    const dobj = obj(d, `${at}.defined`);
    const name = str(dobj["name"], `${at}.defined.name`);
    if (dobj["generics"] === undefined) return { defined: { name } };
    const generics = arr(dobj["generics"], `${at}.defined.generics`).map((g, i) =>
      parseGenericArg(g, `${at}.defined.generics[${i}]`, legacy),
    );
    return { defined: { name, generics } };
  }
  if ("generic" in raw) return { generic: str(raw["generic"], `${at}.generic`) };
  fail(at, `Unsupported IDL type ${JSON.stringify(raw)}`);
}

function parseGenericArg(raw: unknown, at: string, legacy: boolean): IdlGenericArg {
  const g = obj(raw, at);
  if (g["kind"] === "type") return { kind: "type", type: parseType(g["type"], `${at}.type`, legacy) };
  if (g["kind"] === "const") return { kind: "const", value: String(g["value"]) };
  fail(`${at}.kind`, 'Expected generic kind "type" or "const"');
}

function parseField(raw: unknown, at: string, legacy: boolean): IdlField {
  const f = obj(raw, at);
  const field: IdlField = { name: str(f["name"], `${at}.name`), type: parseType(f["type"], `${at}.type`, legacy) };
  const d = docs(f["docs"], `${at}.docs`);
  if (d) field.docs = d;
  return field;
}

function parseDefinedFields(raw: unknown, at: string, legacy: boolean): IdlDefinedFields {
  const items = arr(raw, at);
  const named = items.length > 0 && items.every((i) => isObject(i) && typeof i["name"] === "string" && "type" in i);
  if (named) return items.map((f, i) => parseField(f, `${at}[${i}]`, legacy));
  return items.map((t, i) => parseType(t, `${at}[${i}]`, legacy));
}

function parseTypeDefTy(raw: unknown, at: string, legacy: boolean): IdlTypeDefTy {
  const t = obj(raw, at);
  switch (t["kind"]) {
    case "struct": {
      if (t["fields"] === undefined || t["fields"] === null) return { kind: "struct" };
      return { kind: "struct", fields: parseDefinedFields(t["fields"], `${at}.fields`, legacy) };
    }
    case "enum": {
      const variants = arr(t["variants"], `${at}.variants`).map((v, i) => {
        const vo = obj(v, `${at}.variants[${i}]`);
        const variant: { name: string; fields?: IdlDefinedFields } = { name: str(vo["name"], `${at}.variants[${i}].name`) };
        if (vo["fields"] !== undefined && vo["fields"] !== null) {
          variant.fields = parseDefinedFields(vo["fields"], `${at}.variants[${i}].fields`, legacy);
        }
        return variant;
      });
      return { kind: "enum", variants };
    }
    case "type":
      return { kind: "type", alias: parseType(t["alias"], `${at}.alias`, legacy) };
    case "alias": // pre-0.30 alias form: { kind: "alias", value: <type> }
      return { kind: "type", alias: parseType(t["value"], `${at}.value`, legacy) };
    default:
      fail(`${at}.kind`, `Unsupported type definition kind ${JSON.stringify(t["kind"])}`);
  }
}

function parseTypeDef(raw: unknown, at: string, legacy: boolean): IdlTypeDef {
  const t = obj(raw, at);
  const def: IdlTypeDef = { name: str(t["name"], `${at}.name`), type: parseTypeDefTy(t["type"], `${at}.type`, legacy) };
  const d = docs(t["docs"], `${at}.docs`);
  if (d) def.docs = d;

  const ser = t["serialization"];
  if (ser !== undefined && ser !== null) {
    if (ser === "borsh" || ser === "bytemuck" || ser === "bytemuckunsafe") def.serialization = ser;
    else if (isObject(ser) && typeof ser["custom"] === "string") def.serialization = { custom: ser["custom"] };
    else fail(`${at}.serialization`, `Unsupported serialization ${JSON.stringify(ser)}`);
  }

  const repr = t["repr"];
  if (repr !== undefined && repr !== null) {
    const r = obj(repr, `${at}.repr`);
    const kind = r["kind"];
    if (kind !== "rust" && kind !== "c" && kind !== "transparent") fail(`${at}.repr.kind`, "Unsupported repr kind");
    const out: NonNullable<IdlTypeDef["repr"]> = { kind };
    const packed = bool(r["packed"], `${at}.repr.packed`);
    if (packed !== undefined) out.packed = packed;
    if (typeof r["align"] === "number") out.align = r["align"];
    def.repr = out;
  }

  if (t["generics"] !== undefined && t["generics"] !== null) {
    def.generics = arr(t["generics"], `${at}.generics`).map((g, i) => {
      const go = obj(g, `${at}.generics[${i}]`);
      const name = str(go["name"], `${at}.generics[${i}].name`);
      if (go["kind"] === "type") return { kind: "type" as const, name };
      if (go["kind"] === "const") return { kind: "const" as const, name, type: str(go["type"], `${at}.generics[${i}].type`) };
      fail(`${at}.generics[${i}].kind`, 'Expected generic kind "type" or "const"');
    });
  }
  return def;
}

// ---------------------------------------------------------------------------------------------
// Instruction accounts and seeds.

function parseSeed(raw: unknown, at: string, legacy: boolean): IdlSeed {
  const s = obj(raw, at);
  switch (s["kind"]) {
    case "const":
      return { kind: "const", value: legacy ? legacyConstSeed(s, at) : bytes(s["value"], `${at}.value`) };
    case "arg":
      return { kind: "arg", path: str(s["path"], `${at}.path`) };
    case "account": {
      const seed: IdlSeed = { kind: "account", path: str(s["path"], `${at}.path`) };
      if (typeof s["account"] === "string") seed.account = s["account"];
      return seed;
    }
    default:
      fail(`${at}.kind`, `Unsupported seed kind ${JSON.stringify(s["kind"])}`);
  }
}

const INT_SIZES: Record<string, number> = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16 };

function legacyConstSeed(s: Json, at: string): number[] {
  const type = s["type"];
  const value = s["value"];
  if (type === "string") return Array.from(new TextEncoder().encode(str(value, `${at}.value`)));
  if (typeof type === "string" && type in INT_SIZES) {
    const size = INT_SIZES[type] as number;
    if (typeof value !== "number" && typeof value !== "string") fail(`${at}.value`, "Expected an integer seed value");
    let n: bigint;
    try {
      n = BigInt(value);
    } catch {
      fail(`${at}.value`, "Expected an integer seed value");
    }
    const bits = BigInt(size * 8);
    const signed = type.startsWith("i");
    const min = signed ? -(1n << (bits - 1n)) : 0n;
    const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
    if (n < min || n > max) fail(`${at}.value`, `Seed value out of range for ${type}`);
    let u = BigInt.asUintN(size * 8, n);
    const out: number[] = [];
    for (let i = 0; i < size; i++) {
      out.push(Number(u & 0xffn));
      u >>= 8n;
    }
    return out;
  }
  if (type === "bool") {
    if (typeof value !== "boolean") fail(`${at}.value`, "Expected a boolean seed value");
    return [value ? 1 : 0];
  }
  if (type === "publicKey" || type === "pubkey") {
    if (typeof value === "string") {
      const decoded = base58Decode(value, `${at}.value`);
      if (decoded.length !== 32) fail(`${at}.value`, "Public key seed must decode to 32 bytes");
      return decoded;
    }
    return bytes(value, `${at}.value`);
  }
  if (type === "bytes" || (isObject(type) && "array" in type) || Array.isArray(value)) {
    if (typeof value === "string") return Array.from(new TextEncoder().encode(value));
    return bytes(value, `${at}.value`);
  }
  fail(`${at}.type`, `Unsupported legacy seed type ${JSON.stringify(type)}`);
}

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Decode(text: string, at: string): number[] {
  // A 32-byte key is at most 44 characters; refuse longer input before the quadratic decode.
  if (text.length > 44) fail(at, "Public key seed is too long to be a base58 public key");
  const out: number[] = [];
  for (const ch of text) {
    let carry = B58_ALPHABET.indexOf(ch);
    if (carry < 0) fail(at, `Invalid base58 character "${ch}"`);
    for (let i = 0; i < out.length; i++) {
      carry += (out[i] as number) * 58;
      out[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      out.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const ch of text) {
    if (ch !== "1") break;
    out.push(0);
  }
  return out.reverse();
}

function parsePda(raw: unknown, at: string, legacy: boolean): IdlPda {
  const p = obj(raw, at);
  const pda: IdlPda = { seeds: arr(p["seeds"], `${at}.seeds`).map((s, i) => parseSeed(s, `${at}.seeds[${i}]`, legacy)) };
  const programKey = legacy && p["programId"] !== undefined ? "programId" : "program";
  if (p[programKey] !== undefined && p[programKey] !== null) pda.program = parseSeed(p[programKey], `${at}.${programKey}`, legacy);
  return pda;
}

function parseAccountItem(raw: unknown, at: string, legacy: boolean): IdlInstructionAccountItem {
  const a = obj(raw, at);
  const name = str(a["name"], `${at}.name`);
  if (Array.isArray(a["accounts"])) {
    return { name, accounts: a["accounts"].map((x, i) => parseAccountItem(x, `${at}.accounts[${i}]`, legacy)) };
  }
  const acc: IdlInstructionAccount = { name };
  const d = docs(a["docs"], `${at}.docs`);
  if (d) acc.docs = d;
  const writable = bool(legacy ? a["isMut"] : a["writable"], `${at}.${legacy ? "isMut" : "writable"}`);
  const signer = bool(legacy ? a["isSigner"] : a["signer"], `${at}.${legacy ? "isSigner" : "signer"}`);
  const optional = bool(legacy ? a["isOptional"] : a["optional"], `${at}.${legacy ? "isOptional" : "optional"}`);
  if (writable) acc.writable = true;
  if (signer) acc.signer = true;
  if (optional) acc.optional = true;
  if (typeof a["address"] === "string") acc.address = a["address"];
  if (a["pda"] !== undefined && a["pda"] !== null) acc.pda = parsePda(a["pda"], `${at}.pda`, legacy);
  if (a["relations"] !== undefined && a["relations"] !== null) {
    acc.relations = arr(a["relations"], `${at}.relations`).map((r, i) => str(r, `${at}.relations[${i}]`));
  }
  return acc;
}

function parseInstruction(raw: unknown, at: string, legacy: boolean): IdlInstruction {
  const ix = obj(raw, at);
  const name = str(ix["name"], `${at}.name`);
  const out: IdlInstruction = {
    name,
    discriminator:
      !legacy && ix["discriminator"] !== undefined ? bytes(ix["discriminator"], `${at}.discriminator`) : instructionDiscriminator(name),
    accounts: optArr(ix["accounts"], `${at}.accounts`).map((a, i) => parseAccountItem(a, `${at}.accounts[${i}]`, legacy)),
    args: optArr(ix["args"], `${at}.args`).map((f, i) => parseField(f, `${at}.args[${i}]`, legacy)),
  };
  const d = docs(ix["docs"], `${at}.docs`);
  if (d) out.docs = d;
  if (ix["returns"] !== undefined && ix["returns"] !== null) out.returns = parseType(ix["returns"], `${at}.returns`, legacy);
  return out;
}

function parseErrors(raw: unknown, at: string): IdlErrorCode[] {
  return optArr(raw, at).map((e, i) => {
    const eo = obj(e, `${at}[${i}]`);
    const code = eo["code"];
    if (typeof code !== "number" || !Number.isInteger(code)) fail(`${at}[${i}].code`, "Expected an integer error code");
    const out: IdlErrorCode = { code, name: str(eo["name"], `${at}[${i}].name`) };
    if (typeof eo["msg"] === "string") out.msg = eo["msg"];
    return out;
  });
}

function parseConstants(raw: unknown, at: string, legacy: boolean): IdlConst[] {
  return optArr(raw, at).map((c, i) => {
    const co = obj(c, `${at}[${i}]`);
    return {
      name: str(co["name"], `${at}[${i}].name`),
      type: parseType(co["type"], `${at}[${i}].type`, legacy),
      value: String(co["value"]),
    };
  });
}

function named(raw: unknown, at: string, compute: (name: string) => number[], legacy: boolean): { name: string; discriminator: number[] } {
  const o = obj(raw, at);
  const name = str(o["name"], `${at}.name`);
  const discriminator =
    !legacy && o["discriminator"] !== undefined ? bytes(o["discriminator"], `${at}.discriminator`) : compute(name);
  return { name, discriminator };
}

// ---------------------------------------------------------------------------------------------

function normalizeNew(raw: Json): Idl {
  const meta = obj(raw["metadata"], "metadata");
  const metadata: Idl["metadata"] = {
    name: str(meta["name"], "metadata.name"),
    version: str(meta["version"], "metadata.version"),
    spec: str(meta["spec"], "metadata.spec"),
  };
  if (typeof meta["description"] === "string") metadata.description = meta["description"];

  const idl: Idl = {
    address: str(raw["address"], "address"),
    metadata,
    instructions: arr(raw["instructions"], "instructions").map((ix, i) => parseInstruction(ix, `instructions[${i}]`, false)),
  };
  const d = docs(raw["docs"], "docs");
  if (d) idl.docs = d;
  if (raw["accounts"] !== undefined) {
    idl.accounts = optArr(raw["accounts"], "accounts").map((a, i): IdlAccount => named(a, `accounts[${i}]`, accountDiscriminator, false));
  }
  if (raw["events"] !== undefined) {
    idl.events = optArr(raw["events"], "events").map((e, i): IdlEvent => named(e, `events[${i}]`, eventDiscriminator, false));
  }
  if (raw["errors"] !== undefined) idl.errors = parseErrors(raw["errors"], "errors");
  if (raw["types"] !== undefined) idl.types = optArr(raw["types"], "types").map((t, i) => parseTypeDef(t, `types[${i}]`, false));
  if (raw["constants"] !== undefined) idl.constants = parseConstants(raw["constants"], "constants", false);
  return idl;
}

function normalizeLegacy(raw: Json): Idl {
  const meta = isObject(raw["metadata"]) ? raw["metadata"] : {};
  const idl: Idl = {
    address: typeof meta["address"] === "string" ? meta["address"] : "",
    metadata: { name: str(raw["name"], "name"), version: str(raw["version"], "version"), spec: "legacy" },
    instructions: arr(raw["instructions"], "instructions").map((ix, i) => parseInstruction(ix, `instructions[${i}]`, true)),
  };
  const d = docs(raw["docs"], "docs");
  if (d) idl.docs = d;

  const types: IdlTypeDef[] = optArr(raw["types"], "types").map((t, i) => parseTypeDef(t, `types[${i}]`, true));
  const typeNames = new Set(types.map((t) => t.name));

  if (raw["accounts"] !== undefined) {
    idl.accounts = optArr(raw["accounts"], "accounts").map((a, i): IdlAccount => {
      const at = `accounts[${i}]`;
      const ao = obj(a, at);
      const name = str(ao["name"], `${at}.name`);
      if (ao["type"] !== undefined && !typeNames.has(name)) {
        types.push(parseTypeDef(ao, at, true));
        typeNames.add(name);
      }
      return { name, discriminator: accountDiscriminator(name) };
    });
  }
  if (raw["events"] !== undefined) {
    idl.events = optArr(raw["events"], "events").map((e, i): IdlEvent => {
      const at = `events[${i}]`;
      const eo = obj(e, at);
      const name = str(eo["name"], `${at}.name`);
      if (eo["fields"] !== undefined && !typeNames.has(name)) {
        const fields = arr(eo["fields"], `${at}.fields`).map((f, j) => parseField(f, `${at}.fields[${j}]`, true));
        types.push({ name, type: { kind: "struct", fields } });
        typeNames.add(name);
      }
      return { name, discriminator: eventDiscriminator(name) };
    });
  }
  if (raw["errors"] !== undefined) idl.errors = parseErrors(raw["errors"], "errors");
  if (types.length > 0 || raw["types"] !== undefined) idl.types = types;
  if (raw["constants"] !== undefined) idl.constants = parseConstants(raw["constants"], "constants", true);
  return idl;
}

export function normalizeIdl(raw: unknown): Idl {
  if (!isObject(raw)) throw new Error("IDL must be a JSON object");
  const meta = raw["metadata"];
  if (typeof raw["address"] === "string" && isObject(meta) && typeof meta["spec"] === "string") return normalizeNew(raw);
  if (typeof raw["name"] === "string" && typeof raw["version"] === "string") return normalizeLegacy(raw);
  throw new Error(
    "Unrecognized IDL format: expected Anchor 0.30+ (address and metadata.spec) or legacy (top-level name and version)",
  );
}

/** Largest IDL file loadIdl will open (16 MiB). */
export const MAX_IDL_FILE_BYTES = 16 * 1024 * 1024;

/** File names that are Solana keypairs, never IDLs (defense in depth: they must never be opened). */
export function isKeypairFileName(file: string): boolean {
  const lower = file.toLowerCase();
  return lower === "id.json" || lower.endsWith("-keypair.json");
}

export async function loadIdl(filePath: string): Promise<Idl> {
  const file = path.basename(filePath);
  if (isKeypairFileName(file)) throw new Error(`Refusing to open ${file}: it looks like a keypair file, not an IDL`);
  let text: string;
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink()) throw new Error(`Refusing to open ${file}: IDL files must not be symbolic links`);
    if (!info.isFile()) throw new Error(`Cannot read IDL file ${file} (not a regular file)`);
    if (info.size > MAX_IDL_FILE_BYTES) throw new Error(`IDL file ${file} is too large (over 16 MiB)`);
    if (info.nlink > 1) throw new Error(`Refusing to open ${file}: IDL files must not be hard links`);
    text = await readFile(filePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === undefined && err instanceof Error) throw err;
    if (code === "ENOENT") throw new Error(`IDL file not found: ${file}`);
    throw new Error(`Cannot read IDL file ${file}${code ? ` (${code})` : ""}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Never echo the engine message: it can quote a snippet of the file.
    throw new Error(`${file}: invalid JSON`);
  }
  try {
    return normalizeIdl(raw);
  } catch (err) {
    throw new Error(`Invalid IDL in ${file}: ${(err as Error).message}`, { cause: err });
  }
}

// ---------------------------------------------------------------------------------------------
// Formatting and summaries.

export function formatIdlType(type: IdlType): string {
  if (typeof type === "string") {
    if (type === "pubkey") return "Pubkey";
    if (type === "string") return "String";
    if (type === "bytes") return "Vec<u8>";
    return type;
  }
  if ("option" in type) return `Option<${formatIdlType(type.option)}>`;
  if ("coption" in type) return `COption<${formatIdlType(type.coption)}>`;
  if ("vec" in type) return `Vec<${formatIdlType(type.vec)}>`;
  if ("array" in type) {
    const [inner, len] = type.array;
    return `[${formatIdlType(inner)}; ${typeof len === "number" ? len : len.generic}]`;
  }
  if ("defined" in type) {
    const g = type.defined.generics;
    if (!g || g.length === 0) return type.defined.name;
    return `${type.defined.name}<${g.map((a) => (a.kind === "type" ? formatIdlType(a.type) : a.value)).join(", ")}>`;
  }
  return type.generic;
}

export function flattenAccounts(
  items: IdlInstructionAccountItem[],
  prefix = "",
): (IdlInstructionAccount & { path: string })[] {
  const out: (IdlInstructionAccount & { path: string })[] = [];
  for (const item of items) {
    if ("accounts" in item) out.push(...flattenAccounts(item.accounts, `${prefix}${item.name}.`));
    else out.push({ ...item, path: `${prefix}${item.name}` });
  }
  return out;
}

export interface IdlSummary {
  name: string;
  address: string;
  version: string;
  spec: string;
  instructions: { name: string; args: string[]; accounts: string[] }[];
  accounts: string[];
  types: string[];
  events: string[];
  errors: { code: number; name: string; msg?: string }[];
}

export function summarizeIdl(idl: Idl): IdlSummary {
  return {
    name: idl.metadata.name,
    address: idl.address,
    version: idl.metadata.version,
    spec: idl.metadata.spec,
    instructions: idl.instructions.map((ix) => ({
      name: ix.name,
      args: ix.args.map((a) => `${a.name}: ${formatIdlType(a.type)}`),
      accounts: flattenAccounts(ix.accounts).map((a) => {
        const flags: string[] = [];
        if (a.writable) flags.push("writable");
        if (a.signer) flags.push("signer");
        if (a.optional) flags.push("optional");
        if (a.pda) flags.push("pda");
        if (a.address !== undefined) flags.push("fixed address");
        return flags.length > 0 ? `${a.path} (${flags.join(", ")})` : a.path;
      }),
    })),
    accounts: (idl.accounts ?? []).map((a) => a.name),
    types: (idl.types ?? []).map((t) => t.name),
    events: (idl.events ?? []).map((e) => e.name),
    errors: (idl.errors ?? []).map((e) => (e.msg !== undefined ? { code: e.code, name: e.name, msg: e.msg } : { code: e.code, name: e.name })),
  };
}
