// Checks Docs/hina-conformance.md: it exists, has the eight sections the Hina guide and the plan ask for, names every tool and
// every config key of the manifest, holds nothing that looks like a secret, a machine path or an email address, and is not
// git-ignored (the repo ignores Docs/* except this file).
//
//   node scripts/check-conformance-doc.mjs
//
// Exit 0 when everything holds, 1 with one line per problem otherwise.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = "Docs/hina-conformance.md";
const MANIFEST = "Backend/hina.module.json";

const SECTIONS = [
  "1. Command and output",
  "2. Manual items",
  "3. Departures from the guide",
  "4. Schema changes",
  "5. Needed from the owner",
  "6. Not verified",
  "7. Not built",
  "8. Questions for Hina",
];

// Lines that may match the secret pattern. Empty on purpose: the doc names settings by key and never quotes a value. The
// conformance fixture's own throwaway test values stay out of the doc. Add a line here only with a reason.
const ALLOWED_SECRET_LINES = [];

const SECRET = /(secret|token|password|key)\s*[:=]\s*\S{12,}/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/;
const DRIVE_PATH = /\b[A-Za-z]:[\\/]/;

function check(text, manifest, ignoredOutput) {
  const problems = [];
  const lines = text.split(/\r?\n/);

  for (const title of SECTIONS) {
    const heading = new RegExp(`^##\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
    if (!lines.some((l) => heading.test(l))) problems.push(`missing section heading: "## ${title}"`);
  }

  for (const tool of manifest.tools.map((t) => t.name)) {
    if (!text.includes(tool)) problems.push(`tool not mentioned: ${tool}`);
  }
  for (const key of manifest.config.map((c) => c.key)) {
    if (!text.includes(key)) problems.push(`config key not mentioned: ${key}`);
  }

  lines.forEach((line, i) => {
    const n = i + 1;
    if (SECRET.test(line) && !ALLOWED_SECRET_LINES.includes(line.trim())) {
      problems.push(`line ${n} looks like a secret value: ${line.trim().slice(0, 60)}`);
    }
    if (EMAIL.test(line)) problems.push(`line ${n} holds an email address`);
    if (DRIVE_PATH.test(line)) problems.push(`line ${n} holds a machine path`);
  });

  if (ignoredOutput.trim() !== "") problems.push(`git ignores ${DOC} (check-ignore printed: ${ignoredOutput.trim()})`);
  return problems;
}

function gitCheckIgnore() {
  try {
    return execFileSync("git", ["check-ignore", DOC], { cwd: root, encoding: "utf8" });
  } catch (e) {
    // Exit code 1 means "not ignored" and prints nothing. Anything else (git missing, not a repo) is a real problem.
    if (e && e.status === 1) return "";
    throw e;
  }
}

const docPath = join(root, DOC);
if (!existsSync(docPath)) {
  console.error(`FAIL: ${DOC} does not exist`);
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
const problems = check(readFileSync(docPath, "utf8"), manifest, gitCheckIgnore());
if (problems.length) {
  for (const p of problems) console.error(`FAIL: ${p}`);
  process.exit(1);
}
console.log(`ok: ${DOC} has the ${SECTIONS.length} sections, ${manifest.tools.length} tools and ${manifest.config.length} config keys, nothing that looks like a secret, and is not ignored`);
