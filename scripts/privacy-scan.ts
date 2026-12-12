// Fails if tracked files contain personal paths, emails or keypair-like arrays.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const rules: { name: string; re: RegExp }[] = [
  { name: "Windows user path", re: /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+/i },
  { name: "macOS user path", re: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: "Linux home path", re: /\/home\/[A-Za-z0-9._-]+\// },
  // Reserved names (RFC 2606/6761: example.*, *.example, *.test, *.invalid, *.localhost) are not real addresses.
  { name: "email address", re: /[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com|example\.(?:com|org|net)|noble)(?![A-Za-z0-9.-]*\.(?:example|test|invalid|localhost)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: "keypair-like byte array", re: /\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){63}\s*\]/ },
];
const skip = [/^package-lock\.json$/, /^scripts\/privacy-scan\.ts$/, /^LICENSE$/];

const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" })
  .split("\n").filter((f) => f && !skip.some((s) => s.test(f)));
let found = 0;
for (const file of files) {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  text.split(/\r?\n/).forEach((line, i) => {
    for (const { name, re } of rules) {
      if (re.test(line)) { found++; console.error(`${file}:${i + 1}: ${name}`); }
    }
  });
}
if (found) { console.error(`privacy-scan: ${found} finding(s)`); process.exit(1); }
console.log(`privacy-scan: ${files.length} files clean`);
