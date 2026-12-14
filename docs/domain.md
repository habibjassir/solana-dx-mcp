# Domain

| Term | Meaning |
|---|---|
| Workspace | Directory containing `Anchor.toml`, with programs under `programs/` and generated IDLs under `target/idl/`. |
| IDL | JSON description of a program: instructions, accounts, types, errors, events. Anchor 0.30+ format is canonical here; legacy IDLs are normalized to it. |
| Discriminator | First 8 bytes identifying an account or instruction. Anchor derives it as `sha256("account:<Name>")[0..8]` or `sha256("global:<ix_name>")[0..8]` when the IDL does not include it. |
| Public key | 32 bytes, shown in base58. |
| PDA | Program-derived address: `sha256(seeds ‖ [bump] ‖ programId ‖ "ProgramDerivedAddress")` that is **not** on the ed25519 curve. The canonical bump is the highest value in 255..0 that yields an off-curve point. Max 16 seeds, each at most 32 bytes. |
| Seed | Bytes used to derive a PDA. Typed inputs: UTF-8 string, pubkey, little-endian integers (u8–u128, i8–i128), raw bytes. |
| Rent-exempt minimum | `(128 + dataLen) × lamportsPerByteYear × exemptionThreshold` lamports. Defaults: 3480 and 2, so `(128 + dataLen) × 6960`. Computed offline, so shown as estimated. |
| Account space | 8-byte discriminator plus the Borsh size of the account type. Fixed-size types are summed; `Vec`, `String` and `Option` contents are dynamic and flagged. |
| Compute units | Execution budget consumed by a transaction, reported per instruction in program logs. |
