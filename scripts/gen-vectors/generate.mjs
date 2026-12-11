// Generates PDA and on-curve test vectors with the reference implementation @solana/kit.
// Runs only inside a throwaway Docker container (see README.md); prints JSON to stdout.
import {
  address,
  generateKeyPairSigner,
  getAddressEncoder,
  getAddressDecoder,
  getProgramDerivedAddress,
} from "@solana/kit";
import { readFileSync } from "node:fs";

const kitVersion = JSON.parse(readFileSync("node_modules/@solana/kit/package.json", "utf8")).version;

const encoder = getAddressEncoder();
const decoder = getAddressDecoder();

// Deterministic PRNG (mulberry32) with a fixed seed so the output is reproducible.
let state = 0x5eed1234;
function rand() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (max) => Math.floor(rand() * (max + 1)); // 0..max inclusive
const randBytes = (n) => Uint8Array.from({ length: n }, () => randInt(255));
const toHex = (bytes) => Buffer.from(bytes).toString("hex");
const utf8 = (s) => new TextEncoder().encode(s);

const WELL_KNOWN = [
  "11111111111111111111111111111111", // System program
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // Token program
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022 program
  "ATokenGPvbdGVxr1b2hvZbsiqW4xWqLzKqHaMjkcfBH", // Associated Token program
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", // Token Metadata program
  "BPFLoaderUpgradeab1e11111111111111111111111", // Upgradeable loader
];

async function derive(programId, seeds) {
  const [pda, bump] = await getProgramDerivedAddress({ programAddress: address(programId), seeds });
  return { programId, seedsHex: seeds.map(toHex), address: pda, bump };
}

const pda = [];

// Edge cases.
for (const programId of WELL_KNOWN) {
  pda.push(await derive(programId, []));
  pda.push(await derive(programId, [utf8("vault")]));
  pda.push(await derive(programId, [new Uint8Array(0)]));
}
const token = WELL_KNOWN[1];
const ata = WELL_KNOWN[3];
pda.push(await derive(token, Array.from({ length: 15 }, () => randBytes(32))));
pda.push(await derive(ata, Array.from({ length: 15 }, () => new Uint8Array(0))));
pda.push(await derive(ata, [utf8("metadata"), encoder.encode(address(WELL_KNOWN[4])), randBytes(32)]));
// Associated token account shape: [wallet, tokenProgram, mint].
for (let i = 0; i < 5; i++) {
  pda.push(await derive(ata, [randBytes(32), encoder.encode(address(token)), randBytes(32)]));
}

// Random cases: varied seed counts (0..15) and lengths (0..32).
while (pda.length < 200) {
  const programId = rand() < 0.2 ? WELL_KNOWN[randInt(WELL_KNOWN.length - 1)] : decoder.decode(randBytes(32));
  const count = randInt(15);
  const seeds = Array.from({ length: count }, () => randBytes(randInt(32)));
  pda.push(await derive(programId, seeds));
}

// Bumps below 255 make sure the "highest valid bump" search is exercised.
const lowBumps = pda.filter((c) => c.bump < 255).length;

// On-curve cases: keypair addresses are on curve, PDAs are off curve.
const onCurve = [];
for (let i = 0; i < 20; i++) {
  const signer = await generateKeyPairSigner();
  onCurve.push({ key: signer.address, onCurve: true });
}
for (const c of pda.slice(0, 20)) onCurve.push({ key: c.address, onCurve: false });

// createProgramAddress failures: a bump below the canonical one whose hash is on curve.
// For a case with canonical bump b < 255, bump 255 (and every bump above b) is on curve.
const onCurveBumps = [];
for (const c of pda) {
  if (c.bump < 255 && onCurveBumps.length < 10) {
    onCurveBumps.push({ programId: c.programId, seedsHex: [...c.seedsHex, "ff"], onCurve: true });
  }
}


process.stdout.write(
  JSON.stringify(
    {
      generator: `@solana/kit ${kitVersion}`,
      prngSeed: "0x5eed1234",
      lowBumpCases: lowBumps,
      pda,
      onCurve,
      createProgramAddressOnCurve: onCurveBumps,
    },
    null,
    2,
  ) + "\n",
);
