import { test } from "node:test";
import assert from "node:assert/strict";
import { computeUnitsByInstruction, parseAnchorErrorLine, parseLogs } from "../src/solana/logs.ts";

const PROG = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const CB = "ComputeBudget111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const ALICE = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const BOB = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";

test("successful Anchor instruction with CPI to System program", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: Instruction: Initialize",
    `Program ${SYSTEM} invoke [2]`,
    `Program ${SYSTEM} success`,
    "Program log: Counter initialized",
    `Program ${PROG} consumed 6512 of 200000 compute units`,
    `Program ${PROG} success`,
  ]);
  assert.equal(parsed.truncated, false);
  assert.deepEqual(parsed.unparsed, []);
  assert.equal(parsed.frames.length, 1);
  const f = parsed.frames[0]!;
  assert.equal(f.programId, PROG);
  assert.equal(f.depth, 1);
  assert.equal(f.topLevelIndex, 0);
  assert.equal(f.result, "success");
  assert.equal(f.consumed, 6512);
  assert.equal(f.limit, 200000);
  assert.deepEqual(f.logs, ["Instruction: Initialize", "Counter initialized"]);
  assert.equal(f.children.length, 1);
  const child = f.children[0]!;
  assert.equal(child.programId, SYSTEM);
  assert.equal(child.depth, 2);
  assert.equal(child.topLevelIndex, 0);
  assert.equal(child.result, "success");
  assert.equal(child.consumed, undefined);
  assert.deepEqual(computeUnitsByInstruction(parsed), [
    { index: 0, programId: PROG, consumed: 6512, limit: 200000 },
  ]);
});

test("Anchor constraint error with pubkey Left/Right lines", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: Instruction: Withdraw",
    "Program log: AnchorError caused by account: authority. Error Code: ConstraintHasOne. Error Number: 2001. Error Message: A has one constraint was violated.",
    "Program log: Left:",
    `Program log: ${ALICE}`,
    "Program log: Right:",
    `Program log: ${BOB}`,
    `Program ${PROG} consumed 4120 of 200000 compute units`,
    `Program ${PROG} failed: custom program error: 0x7d1`,
  ]);
  const f = parsed.frames[0]!;
  assert.equal(f.result, "failed");
  assert.equal(f.failure, "custom program error: 0x7d1");
  assert.deepEqual(f.anchorError, {
    name: "ConstraintHasOne",
    code: 2001,
    message: "A has one constraint was violated",
    account: "authority",
    left: ALICE,
    right: BOB,
  });
  assert.deepEqual(parsed.unparsed, []);
});

test("Anchor error with inline Left/Right values and source location", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: AnchorError thrown in programs/vault/src/lib.rs:42. Error Code: RequireEqViolated. Error Number: 2501. Error Message: A require_eq expression was violated.",
    "Program log: Left: 5",
    "Program log: Right: 7",
    `Program ${PROG} consumed 3000 of 200000 compute units`,
    `Program ${PROG} failed: custom program error: 0x9c5`,
  ]);
  assert.deepEqual(parsed.frames[0]!.anchorError, {
    name: "RequireEqViolated",
    code: 2501,
    message: "A require_eq expression was violated",
    location: "programs/vault/src/lib.rs:42",
    left: "5",
    right: "7",
  });
});

test("AnchorError occurred with a custom 6000 error", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: Instruction: Increment",
    "Program log: AnchorError occurred. Error Code: Overflow. Error Number: 6000. Error Message: Counter overflowed. Try again.",
    `Program ${PROG} consumed 2210 of 200000 compute units`,
    `Program ${PROG} failed: custom program error: 0x1770`,
  ]);
  const f = parsed.frames[0]!;
  assert.deepEqual(f.anchorError, {
    name: "Overflow",
    code: 6000,
    message: "Counter overflowed. Try again",
  });
  assert.equal(f.failure, "custom program error: 0x1770");
});

test("SPL Token transfer failing with custom program error 0x1 inside a CPI", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: Instruction: Pay",
    `Program ${TOKEN} invoke [2]`,
    "Program log: Instruction: Transfer",
    "Program log: Error: insufficient funds",
    `Program ${TOKEN} consumed 4381 of 192000 compute units`,
    `Program ${TOKEN} failed: custom program error: 0x1`,
    `Program ${PROG} consumed 12381 of 200000 compute units`,
    `Program ${PROG} failed: custom program error: 0x1`,
  ]);
  const f = parsed.frames[0]!;
  assert.equal(f.result, "failed");
  assert.equal(f.consumed, 12381);
  const token = f.children[0]!;
  assert.equal(token.programId, TOKEN);
  assert.equal(token.result, "failed");
  assert.equal(token.failure, "custom program error: 0x1");
  assert.equal(token.consumed, 4381);
  assert.equal(token.limit, 192000);
  assert.deepEqual(token.logs, ["Instruction: Transfer", "Error: insufficient funds"]);
  assert.equal(token.anchorError, undefined);
});

test("multiple top-level instructions including Compute Budget", () => {
  const parsed = parseLogs([
    `Program ${CB} invoke [1]`,
    `Program ${CB} success`,
    `Program ${CB} invoke [1]`,
    `Program ${CB} success`,
    `Program ${PROG} invoke [1]`,
    `Program ${PROG} consumed 5000 of 399700 compute units`,
    `Program ${PROG} success`,
    `Program ${MEMO} invoke [1]`,
    "Program log: Memo (len 5): \"hello\"",
    `Program ${MEMO} consumed 7000 of 394700 compute units`,
    `Program ${MEMO} success`,
  ]);
  assert.equal(parsed.frames.length, 4);
  assert.deepEqual(
    parsed.frames.map((f) => f.topLevelIndex),
    [0, 1, 2, 3],
  );
  assert.deepEqual(computeUnitsByInstruction(parsed), [
    { index: 0, programId: CB, consumed: null, limit: null },
    { index: 1, programId: CB, consumed: null, limit: null },
    { index: 2, programId: PROG, consumed: 5000, limit: 399700 },
    { index: 3, programId: MEMO, consumed: 7000, limit: 394700 },
  ]);
});

test("events via Program data, including several chunks on one line", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program data: Dm8Ue9ZkJdQBAAAAAAAAAA==",
    "Program data: AQID BAUG",
    `Program ${PROG} success`,
  ]);
  assert.deepEqual(parsed.frames[0]!.data, ["Dm8Ue9ZkJdQBAAAAAAAAAA==", "AQID", "BAUG"]);
});

test("return data is attached to the returning frame", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    `Program ${PROG} invoke [2]`,
    `Program return: ${PROG} KgAAAAAAAAA=`,
    `Program ${PROG} consumed 900 of 190000 compute units`,
    `Program ${PROG} success`,
    `Program return: ${PROG} AQ==`,
    `Program ${PROG} consumed 2000 of 200000 compute units`,
    `Program ${PROG} success`,
  ]);
  const f = parsed.frames[0]!;
  assert.equal(f.returnData, "AQ==");
  assert.equal(f.children[0]!.returnData, "KgAAAAAAAAA=");
  assert.equal(f.children[0]!.consumed, 900);
  assert.equal(f.consumed, 2000);
  assert.equal(f.result, "success");
  assert.equal(f.children[0]!.result, "success");
});

test("truncated logs leave open frames as unknown", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    "Program log: Instruction: Big",
    `Program ${SYSTEM} invoke [2]`,
    `Program ${SYSTEM} success`,
    "Log truncated",
  ]);
  assert.equal(parsed.truncated, true);
  const f = parsed.frames[0]!;
  assert.equal(f.result, "unknown");
  assert.equal(f.consumed, undefined);
  assert.equal(f.children[0]!.result, "success");
  assert.deepEqual(computeUnitsByInstruction(parsed), [
    { index: 0, programId: PROG, consumed: null, limit: null },
  ]);
});

test("frame without a closing line stays unknown when the next instruction starts", () => {
  const parsed = parseLogs([
    `Program ${PROG} invoke [1]`,
    `Program ${SYSTEM} invoke [2]`,
    `Program ${MEMO} invoke [1]`,
    `Program ${MEMO} success`,
  ]);
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[0]!.result, "unknown");
  assert.equal(parsed.frames[0]!.children[0]!.result, "unknown");
  assert.equal(parsed.frames[1]!.topLevelIndex, 1);
  assert.equal(parsed.frames[1]!.result, "success");
});

test("logs cut at the start: orphan CPI frame becomes a root frame", () => {
  const parsed = parseLogs([
    `Program ${SYSTEM} invoke [2]`,
    `Program ${SYSTEM} success`,
    `Program ${PROG} consumed 100 of 200000 compute units`,
    `Program ${PROG} success`,
  ]);
  assert.equal(parsed.frames.length, 1);
  assert.equal(parsed.frames[0]!.depth, 2);
  assert.equal(parsed.frames[0]!.topLevelIndex, -1);
  assert.deepEqual(computeUnitsByInstruction(parsed), []);
  assert.equal(parsed.unparsed.length, 2);
});

test("garbage lines go to unparsed and never throw", () => {
  const garbage = [
    "",
    "hello world",
    "Program log: orphan message",
    "Program notanid invoke [1]",
    `Program ${PROG} invoke [x]`,
    "Program consumption: 1234 units remaining",
  ];
  const parsed = parseLogs([
    ...garbage,
    `Program ${PROG} invoke [1]`,
    "Program consumption: 199000 units remaining",
    "Program log: AnchorError occurred. Error Code: broken",
    `Program ${PROG} success`,
  ]);
  assert.deepEqual(parsed.unparsed, garbage.slice(0, 5));
  assert.equal(parsed.frames.length, 1);
  assert.equal(parsed.frames[0]!.anchorError, undefined);
  assert.deepEqual(parsed.frames[0]!.logs, ["AnchorError occurred. Error Code: broken"]);
  assert.deepEqual(parseLogs([]), { frames: [], truncated: false, unparsed: [] });
  assert.doesNotThrow(() => parseLogs([42 as unknown as string, null as unknown as string]));
});

test("parseAnchorErrorLine variants", () => {
  assert.deepEqual(
    parseAnchorErrorLine(
      "Program log: AnchorError caused by account: vault. Error Code: AccountNotInitialized. Error Number: 3012. Error Message: The program expected this account to be already initialized.",
    ),
    {
      name: "AccountNotInitialized",
      code: 3012,
      message: "The program expected this account to be already initialized",
      account: "vault",
    },
  );
  assert.deepEqual(
    parseAnchorErrorLine(
      "AnchorError thrown in src/lib.rs:7. Error Code: Unauthorized. Error Number: 6001. Error Message: Not allowed.",
    ),
    { name: "Unauthorized", code: 6001, message: "Not allowed", location: "src/lib.rs:7" },
  );
  assert.equal(parseAnchorErrorLine("Program log: Instruction: Initialize"), null);
  assert.equal(parseAnchorErrorLine(""), null);
});

test("20000 nested invokes are flattened beyond depth 64 without throwing", () => {
  const lines: string[] = [];
  for (let d = 1; d <= 20_000; d++) lines.push(`Program ${PROG} invoke [${d}]`);
  for (let d = 20_000; d >= 1; d--) lines.push(`Program ${PROG} success`);
  const parsed = parseLogs(lines);
  let depth = 0;
  let f = parsed.frames[0];
  while (f) {
    depth++;
    f = f.children[0];
  }
  assert.equal(depth, 64);
  assert.equal(parsed.frames[0]?.result, "success");
  assert.equal(parsed.unparsed.length, 1);
  assert.match(parsed.unparsed[0] ?? "", /19936 invocation\(s\) nested deeper than 64/);
});
