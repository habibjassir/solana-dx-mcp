import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  accountDiscriminator,
  eventDiscriminator,
  instructionDiscriminator,
  toSnakeCase,
} from "../src/anchor/discriminator.ts";
import { flattenAccounts, formatIdlType, loadIdl, MAX_IDL_FILE_BYTES, normalizeIdl, summarizeIdl } from "../src/anchor/idl.ts";
import type { IdlInstructionAccount, IdlType } from "../src/anchor/idl-types.ts";

const idlDir = path.join(import.meta.dirname, "fixtures", "workspace-basic", "target", "idl");
const counterPath = path.join(idlDir, "counter.json");
const legacyPath = path.join(idlDir, "legacy_vault.json");

const hash8 = (s: string): number[] => Array.from(sha256(new TextEncoder().encode(s))).slice(0, 8);
const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s));

// ---------------------------------------------------------------------------- discriminators

test("discriminators match sha256 prefixes", () => {
  assert.deepEqual(accountDiscriminator("Counter"), hash8("account:Counter"));
  assert.deepEqual(eventDiscriminator("CounterIncremented"), hash8("event:CounterIncremented"));
  assert.deepEqual(instructionDiscriminator("initialize"), hash8("global:initialize"));
  assert.deepEqual(instructionDiscriminator("initializeVault"), hash8("global:initialize_vault"));
  assert.deepEqual(instructionDiscriminator("initialize_vault"), hash8("global:initialize_vault"));
  assert.equal(accountDiscriminator("Counter").length, 8);
});

test("known Anchor discriminator: global:initialize", () => {
  // Widely published value for the `initialize` instruction.
  assert.deepEqual(instructionDiscriminator("initialize"), [175, 175, 109, 31, 13, 152, 155, 237]);
});

test("toSnakeCase", () => {
  assert.equal(toSnakeCase("initializeVault"), "initialize_vault");
  assert.equal(toSnakeCase("initialize_vault"), "initialize_vault");
  assert.equal(toSnakeCase("initialize"), "initialize");
  assert.equal(toSnakeCase("InitializeVault"), "initialize_vault");
  assert.equal(toSnakeCase("HTTPServer"), "http_server");
  assert.equal(toSnakeCase("setV2Config"), "set_v2_config");
  assert.equal(toSnakeCase("withdraw2"), "withdraw2");
});

// ---------------------------------------------------------------------------- new format

test("loads the 0.30+ fixture as-is", async () => {
  const idl = await loadIdl(counterPath);
  assert.equal(idl.address, "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");
  assert.deepEqual(idl.metadata, { name: "counter", version: "0.1.0", spec: "0.1.0", description: "Created with Anchor" });
  assert.deepEqual(
    idl.instructions.map((i) => i.name),
    ["deposit_to_vault", "increment", "initialize", "set_mode"],
  );
  for (const ix of idl.instructions) assert.deepEqual(ix.discriminator, instructionDiscriminator(ix.name));
  assert.deepEqual(idl.accounts?.find((a) => a.name === "Counter")?.discriminator, accountDiscriminator("Counter"));
  assert.deepEqual(idl.events?.[0]?.discriminator, eventDiscriminator("CounterIncremented"));
  const init = idl.instructions.find((i) => i.name === "initialize");
  assert.deepEqual(init?.docs, ["Creates the counter PDA for the authority."]);
  const counterAcc = init?.accounts[0] as IdlInstructionAccount;
  assert.deepEqual(counterAcc.pda, {
    seeds: [
      { kind: "const", value: utf8("counter") },
      { kind: "account", path: "authority" },
    ],
  });
  const oracle = idl.types?.find((t) => t.name === "Oracle");
  assert.equal(oracle?.serialization, "bytemuck");
  assert.deepEqual(oracle?.repr, { kind: "c" });
  const ring = idl.types?.find((t) => t.name === "Ring");
  assert.deepEqual(ring?.generics, [
    { kind: "type", name: "T" },
    { kind: "const", name: "N", type: "usize" },
  ]);
});

test("fills missing discriminators in the new format", () => {
  const idl = normalizeIdl({
    address: "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS",
    metadata: { name: "p", version: "0.1.0", spec: "0.1.0" },
    instructions: [{ name: "do_thing", accounts: [], args: [] }],
    accounts: [{ name: "State" }],
    events: [{ name: "Done" }],
  });
  assert.deepEqual(idl.instructions[0]?.discriminator, hash8("global:do_thing"));
  assert.deepEqual(idl.accounts?.[0]?.discriminator, hash8("account:State"));
  assert.deepEqual(idl.events?.[0]?.discriminator, hash8("event:Done"));
  assert.equal(idl.types, undefined);
});

test("new-format validation errors include the JSON path", () => {
  const base = { address: "x", metadata: { name: "p", version: "1", spec: "0.1.0" } };
  assert.throws(
    () => normalizeIdl({ ...base, instructions: [{ name: "a", accounts: [], args: [{ name: "x", type: "u7" }] }] }),
    /Unsupported IDL type "u7" at instructions\[0\]\.args\[0\]\.type/,
  );
  assert.throws(
    () => normalizeIdl({ ...base, instructions: [{ name: "a", accounts: [], args: [{ name: "x", type: { vec: { map: "u8" } } }] }] }),
    /at instructions\[0\]\.args\[0\]\.type\.vec/,
  );
  assert.throws(() => normalizeIdl({ ...base, instructions: [{ name: 5 }] }), /Expected a string at instructions\[0\]\.name/);
  assert.throws(() => normalizeIdl({ ...base }), /Expected an array at instructions/);
  assert.throws(
    () => normalizeIdl({ ...base, instructions: [], accounts: [{ name: "A", discriminator: [1, 256] }] }),
    /Expected a byte \(0-255\) at accounts\[0\]\.discriminator\[1\]/,
  );
  assert.throws(
    () => normalizeIdl({ ...base, instructions: [], types: [{ name: "T", type: { kind: "union" } }] }),
    /Unsupported type definition kind "union" at types\[0\]\.type\.kind/,
  );
  assert.throws(() => normalizeIdl("nope"), /IDL must be a JSON object/);
  assert.throws(() => normalizeIdl({ foo: 1 }), /Unrecognized IDL format/);
});

// ---------------------------------------------------------------------------- legacy format

test("converts the legacy fixture to the frozen shape", async () => {
  const idl = await loadIdl(legacyPath);
  assert.equal(idl.address, "BPFLoaderUpgradeab1e11111111111111111111111");
  assert.deepEqual(idl.metadata, { name: "legacy_vault", version: "0.1.0", spec: "legacy" });
  assert.deepEqual(idl.docs, ["Simple vault written with Anchor 0.29."]);

  const init = idl.instructions[0];
  assert.equal(init?.name, "initializeVault");
  assert.deepEqual(init?.discriminator, hash8("global:initialize_vault"));
  assert.deepEqual(init?.accounts, [
    {
      name: "vault",
      writable: true,
      pda: {
        seeds: [
          { kind: "const", value: utf8("vault") },
          { kind: "account", path: "owner" },
          { kind: "arg", path: "vault_id" },
        ],
      },
    },
    { name: "owner", writable: true, signer: true },
    { name: "systemProgram" },
  ]);
  assert.deepEqual(init?.args, [
    { name: "vaultId", type: "u64" },
    { name: "bump", type: "u8" },
  ]);

  const withdraw = idl.instructions[1];
  assert.deepEqual(withdraw?.args[1], { name: "memo", type: { option: "string" } });
  const vault = withdraw?.accounts[0] as IdlInstructionAccount;
  assert.deepEqual(vault.pda?.seeds, [
    { kind: "const", value: utf8("vault") },
    { kind: "const", value: [1, 2] }, // u16 513 little-endian
    { kind: "const", value: new Array<number>(32).fill(0) }, // system program id
  ]);
  const program = vault.pda?.program;
  assert.equal(program?.kind, "const");
  assert.equal(program?.kind === "const" ? program.value.length : 0, 32);
  assert.deepEqual(withdraw?.accounts[2], { name: "destination", writable: true, optional: true });
  assert.deepEqual(withdraw?.accounts[3], { name: "common", accounts: [{ name: "clock" }] });

  assert.deepEqual(idl.accounts, [{ name: "Vault", discriminator: hash8("account:Vault") }]);
  assert.deepEqual(idl.events, [{ name: "Withdrawn", discriminator: hash8("event:Withdrawn") }]);
  assert.deepEqual(
    idl.types?.map((t) => t.name),
    ["VaultState", "Vault", "Withdrawn"],
  );
  const vaultType = idl.types?.find((t) => t.name === "Vault");
  assert.deepEqual(vaultType?.type, {
    kind: "struct",
    fields: [
      { name: "owner", type: "pubkey" },
      { name: "vaultId", type: "u64" },
      { name: "balance", type: "u64" },
      { name: "bump", type: "u8" },
      { name: "state", type: { defined: { name: "VaultState" } } },
      { name: "delegates", type: { vec: "pubkey" } },
    ],
  });
  const state = idl.types?.find((t) => t.name === "VaultState");
  assert.deepEqual(state?.type, {
    kind: "enum",
    variants: [
      { name: "Active" },
      { name: "Locked", fields: ["i64"] },
      { name: "Closing", fields: [{ name: "by", type: "pubkey" }] },
    ],
  });
  assert.deepEqual(idl.errors, [
    { code: 6000, name: "InsufficientFunds", msg: "Insufficient funds" },
    { code: 6001, name: "VaultLocked", msg: "Vault is locked" },
  ]);
});

test("legacy const seeds: integer encodings, bool, bytes, and errors", () => {
  const legacy = (seed: unknown) =>
    normalizeIdl({
      name: "p",
      version: "0.1.0",
      instructions: [{ name: "a", accounts: [{ name: "x", isMut: false, isSigner: false, pda: { seeds: [seed] } }], args: [] }],
    });
  const seedOf = (seed: unknown) => ((legacy(seed).instructions[0]?.accounts[0] as IdlInstructionAccount).pda?.seeds[0]);
  assert.deepEqual(seedOf({ kind: "const", type: "u8", value: 7 }), { kind: "const", value: [7] });
  assert.deepEqual(seedOf({ kind: "const", type: "i16", value: -2 }), { kind: "const", value: [0xfe, 0xff] });
  assert.deepEqual(seedOf({ kind: "const", type: "u64", value: "258" }), { kind: "const", value: [2, 1, 0, 0, 0, 0, 0, 0] });
  assert.deepEqual(seedOf({ kind: "const", type: "bool", value: true }), { kind: "const", value: [1] });
  assert.deepEqual(seedOf({ kind: "const", type: { array: ["u8", 2] }, value: [9, 8] }), { kind: "const", value: [9, 8] });
  assert.deepEqual(seedOf({ kind: "const", type: "bytes", value: [1, 2, 3] }), { kind: "const", value: [1, 2, 3] });
  assert.deepEqual(seedOf({ kind: "account", type: "publicKey", account: "Vault", path: "vault.owner" }), {
    kind: "account",
    path: "vault.owner",
    account: "Vault",
  });
  assert.throws(() => seedOf({ kind: "const", type: "u8", value: 256 }), /out of range for u8 at instructions\[0\]\.accounts\[0\]\.pda\.seeds\[0\]\.value/);
  assert.throws(() => seedOf({ kind: "const", type: "f32", value: 1 }), /Unsupported legacy seed type "f32" at .*seeds\[0\]\.type/);
  assert.throws(() => seedOf({ kind: "const", type: "publicKey", value: "0OIl" }), /Invalid base58 character/);
  assert.throws(() => seedOf({ kind: "magic" }), /Unsupported seed kind "magic"/);
});

test("legacy: missing metadata.address gives empty address; unknown types fail with the path", () => {
  const idl = normalizeIdl({ name: "p", version: "0.0.1", instructions: [] });
  assert.equal(idl.address, "");
  assert.throws(
    () =>
      normalizeIdl({
        name: "p",
        version: "0.0.1",
        instructions: [],
        accounts: [{ name: "A", type: { kind: "struct", fields: [{ name: "m", type: { hashMap: ["u8", "u8"] } }] } }],
      }),
    /Unsupported IDL type .* at accounts\[0\]\.type\.fields\[0\]\.type/,
  );
  // Legacy alias definitions.
  const alias = normalizeIdl({ name: "p", version: "1", instructions: [], types: [{ name: "Id", type: { kind: "alias", value: "publicKey" } }] });
  assert.deepEqual(alias.types?.[0]?.type, { kind: "type", alias: "pubkey" });
});

// ---------------------------------------------------------------------------- loadIdl errors

test("loadIdl errors mention only the file name", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-idl-"));
  try {
    const missing = path.join(dir, "missing.json");
    await assert.rejects(loadIdl(missing), (err: Error) => err.message === "IDL file not found: missing.json");
    const bad = path.join(dir, "bad.json");
    await writeFile(bad, "{ not json SECRET-SNIPPET");
    await assert.rejects(
      loadIdl(bad),
      (err: Error) => err.message === "bad.json: invalid JSON" && !err.message.includes(dir) && !err.message.includes("SECRET"),
    );
    const wrong = path.join(dir, "wrong.json");
    await writeFile(wrong, JSON.stringify({ address: "x", metadata: { name: "a", version: "1", spec: "0.1.0" }, instructions: {} }));
    await assert.rejects(loadIdl(wrong), /^Error: Invalid IDL in wrong\.json: Expected an array at instructions$/);
    const bom = path.join(dir, "bom.json");
    await writeFile(bom, "﻿" + JSON.stringify({ name: "p", version: "1", instructions: [] }));
    assert.equal((await loadIdl(bom)).metadata.name, "p");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------- formatting

test("formatIdlType", () => {
  const cases: [IdlType, string][] = [
    ["u64", "u64"],
    ["pubkey", "Pubkey"],
    ["string", "String"],
    ["bytes", "Vec<u8>"],
    [{ vec: "u8" }, "Vec<u8>"],
    [{ option: "pubkey" }, "Option<Pubkey>"],
    [{ coption: "u64" }, "COption<u64>"],
    [{ array: ["u8", 32] }, "[u8; 32]"],
    [{ array: [{ generic: "T" }, { generic: "N" }] }, "[T; N]"],
    [{ defined: { name: "MyStruct" } }, "MyStruct"],
    [{ defined: { name: "Wrapper", generics: [{ kind: "type", type: "u8" }] } }, "Wrapper<u8>"],
    [{ defined: { name: "Ring", generics: [{ kind: "type", type: "u32" }, { kind: "const", value: "3" }] } }, "Ring<u32, 3>"],
    [{ vec: { option: { defined: { name: "Item" } } } }, "Vec<Option<Item>>"],
  ];
  for (const [type, expected] of cases) assert.equal(formatIdlType(type), expected);
});

test("flattenAccounts uses group.account paths", async () => {
  const idl = await loadIdl(counterPath);
  const deposit = idl.instructions.find((i) => i.name === "deposit_to_vault");
  assert.deepEqual(
    flattenAccounts(deposit?.accounts ?? []).map((a) => a.path),
    ["authority", "vault_accounts.vault", "vault_accounts.config", "fee_receiver", "system_program"],
  );
  assert.deepEqual(flattenAccounts([{ name: "x" }], "outer.").map((a) => a.path), ["outer.x"]);
});

test("summarizeIdl for the 0.30+ fixture", async () => {
  const summary = summarizeIdl(await loadIdl(counterPath));
  assert.equal(summary.name, "counter");
  assert.equal(summary.address, "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");
  assert.equal(summary.version, "0.1.0");
  assert.equal(summary.spec, "0.1.0");
  assert.deepEqual(summary.instructions, [
    {
      name: "deposit_to_vault",
      args: ["vault_id: u64", "amount: u64"],
      accounts: [
        "authority (writable, signer)",
        "vault_accounts.vault (writable, pda)",
        "vault_accounts.config (pda)",
        "fee_receiver (writable, optional)",
        "system_program (fixed address)",
      ],
    },
    { name: "increment", args: ["amount: u64"], accounts: ["counter (writable, pda)", "authority (signer)"] },
    {
      name: "initialize",
      args: ["name: String"],
      accounts: ["counter (writable, pda)", "authority (writable, signer)", "system_program (fixed address)"],
    },
    { name: "set_mode", args: ["mode: Mode", "limit: Wrapper<u8>"], accounts: ["config (writable)", "admin (signer)"] },
  ]);
  assert.deepEqual(summary.accounts, ["Config", "Counter", "Oracle", "Registry"]);
  assert.deepEqual(summary.types, ["Config", "Counter", "CounterIncremented", "Item", "Mode", "Oracle", "Registry", "Ring", "Wrapper"]);
  assert.deepEqual(summary.events, ["CounterIncremented"]);
  assert.deepEqual(summary.errors, [
    { code: 6000, name: "Overflow", msg: "Counter overflow" },
    { code: 6001, name: "Unauthorized", msg: "Signer is not the counter authority" },
    { code: 6002, name: "NameTooLong" },
  ]);
});

test("summarizeIdl for the legacy fixture", async () => {
  const summary = summarizeIdl(await loadIdl(legacyPath));
  assert.equal(summary.spec, "legacy");
  assert.deepEqual(summary.instructions[1], {
    name: "withdraw",
    args: ["amount: u64", "memo: Option<String>"],
    accounts: ["vault (writable, pda)", "owner (signer)", "destination (writable, optional)", "common.clock"],
  });
  assert.deepEqual(summary.events, ["Withdrawn"]);
});

test("loadIdl refuses keypair files, symlinks and oversized files without reading them", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solana-dx-idl-"));
  try {
    const secret = "[1,2,3,SECRET-KEY-BYTES]";
    for (const name of ["id.json", "ID.json", "program-keypair.json", "counter-KEYPAIR.json"]) {
      const file = path.join(dir, name);
      await writeFile(file, secret);
      await assert.rejects(
        loadIdl(file),
        (err: Error) => /^Refusing to open .*keypair file/.test(err.message) && !err.message.includes("SECRET"),
      );
    }
    // A missing keypair-named path is refused by name too (never touched on disk).
    await assert.rejects(loadIdl(path.join(dir, "nope", "id.json")), /keypair file/);

    const big = path.join(dir, "big.json");
    await writeFile(big, Buffer.alloc(MAX_IDL_FILE_BYTES + 1, 0x20));
    await assert.rejects(loadIdl(big), /^Error: IDL file big\.json is too large/);

    await assert.rejects(loadIdl(dir), /^Error: Cannot read IDL file /);

    const target = path.join(dir, "outside.json");
    await writeFile(target, JSON.stringify({ name: "SECRET-OUTSIDE", version: "1", instructions: [] }));
    const link = path.join(dir, "link.json");
    let linked = true;
    try {
      await symlink(target, link, "file");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      linked = false;
    }
    if (linked) {
      await assert.rejects(loadIdl(link), (err: Error) => /symbolic link/.test(err.message) && !err.message.includes("SECRET"));
    } else {
      // Symlink creation needs Developer Mode or admin rights on Windows.
      t.diagnostic("symlink check skipped: symlink creation not permitted (EPERM)");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("legacy publicKey seeds longer than 44 characters are refused before decoding", () => {
  const started = Date.now();
  assert.throws(
    () => normalizeIdl({
      version: "0.1.0", name: "x",
      instructions: [{ name: "a", accounts: [{ name: "p", isMut: false, isSigner: false, pda: { seeds: [{ kind: "const", type: "publicKey", value: "z".repeat(100_000) }] } }], args: [] }],
    }),
    /too long/,
  );
  assert.ok(Date.now() - started < 100);
});
