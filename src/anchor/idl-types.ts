// Frozen contract: normalized Anchor IDL (0.30+ spec). Legacy IDLs are converted to this shape by loadIdl.

export type IdlPrimitive =
  | "bool" | "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "f32" | "u64" | "i64" | "f64"
  | "u128" | "i128" | "u256" | "i256" | "bytes" | "string" | "pubkey";

export type IdlType =
  | IdlPrimitive
  | { option: IdlType }
  | { coption: IdlType }
  | { vec: IdlType }
  | { array: [IdlType, number | { generic: string }] }
  | { defined: { name: string; generics?: IdlGenericArg[] } }
  | { generic: string };

export type IdlGenericArg = { kind: "type"; type: IdlType } | { kind: "const"; value: string };

export interface IdlField {
  name: string;
  docs?: string[];
  type: IdlType;
}

export type IdlDefinedFields = IdlField[] | IdlType[];

export type IdlTypeDefTy =
  | { kind: "struct"; fields?: IdlDefinedFields }
  | { kind: "enum"; variants: { name: string; fields?: IdlDefinedFields }[] }
  | { kind: "type"; alias: IdlType };

export interface IdlTypeDef {
  name: string;
  docs?: string[];
  serialization?: "borsh" | "bytemuck" | "bytemuckunsafe" | { custom: string };
  repr?: { kind: "rust" | "c" | "transparent"; packed?: boolean; align?: number };
  generics?: ({ kind: "type"; name: string } | { kind: "const"; name: string; type: string })[];
  type: IdlTypeDefTy;
}

export type IdlSeed =
  | { kind: "const"; value: number[] }
  | { kind: "arg"; path: string }
  | { kind: "account"; path: string; account?: string };

export interface IdlPda {
  seeds: IdlSeed[];
  program?: IdlSeed;
}

export interface IdlInstructionAccount {
  name: string;
  docs?: string[];
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
  pda?: IdlPda;
  relations?: string[];
}

export interface IdlInstructionAccounts {
  name: string;
  accounts: IdlInstructionAccountItem[];
}

export type IdlInstructionAccountItem = IdlInstructionAccount | IdlInstructionAccounts;

export interface IdlInstruction {
  name: string;
  docs?: string[];
  discriminator: number[];
  accounts: IdlInstructionAccountItem[];
  args: IdlField[];
  returns?: IdlType;
}

export interface IdlAccount {
  name: string;
  discriminator: number[];
}

export interface IdlEvent {
  name: string;
  discriminator: number[];
}

export interface IdlErrorCode {
  code: number;
  name: string;
  msg?: string;
}

export interface IdlConst {
  name: string;
  type: IdlType;
  value: string;
}

export interface Idl {
  address: string;
  metadata: { name: string; version: string; spec: string; description?: string };
  docs?: string[];
  instructions: IdlInstruction[];
  accounts?: IdlAccount[];
  events?: IdlEvent[];
  errors?: IdlErrorCode[];
  types?: IdlTypeDef[];
  constants?: IdlConst[];
}
