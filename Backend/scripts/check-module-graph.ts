// Fails when the files Shiori ships inside Hina (everything reachable from src/hina.ts through relative imports) touch
// something only standalone may touch: the environment, the console, a session, a socket, Redis, BullMQ, node-cron, the
// standalone Prisma singleton or the standalone config. The host passes all of those in through the module context.
//
// Run: npm run check:module. The check parses the files (comments and strings never trip it).
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface Offence {
  file: string; // relative to the source root, forward slashes
  line: number;
  message: string;
}

export interface CheckResult {
  files: string[];
  offences: Offence[];
}

// Packages the module graph may not import (a subpath such as "socket.io/x" counts).
const BANNED_PACKAGES = ["express-session", "socket.io", "node-cron", "ioredis", "redis", "dotenv", "bullmq"];

// bullmq is allowed in exactly these files, and only for the one class they use to tell "retrying cannot help".
const BULLMQ_UNRECOVERABLE_ONLY = new Set(["jobs/processEmailsJob.ts", "jobs/registerJobs.ts"]);

// Files (relative to the source root) the graph may never reach: the standalone shell and everything that only exists
// because standalone owns sign-in, the HTTP app and the process.
const BANNED_FILES = [
  /^standalone\//,
  /^standalone\.ts$/,
  /^server\.ts$/,
  /^app\.ts$/,
  /^config\//, // process.env readers (config/index, redis, postgres, socket)
  /^db\/prisma\.ts$/, // the standalone Prisma singleton (reads DATABASE_URL, connects on import)
  /^controllers\/authController\.ts$/,
  /^routes\/authRoutes\.ts$/,
  /^middlewares\/auth\.middleware\.ts$/,
];

const toPosix = (p: string) => p.split(path.sep).join("/");

const resolveRelative = (from: string, spec: string): string | null => {
  const base = path.resolve(path.dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.d.ts`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
};

const packageOf = (spec: string): string => {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
};

export function checkModuleGraph(srcRoot: string, entry = "hina.ts"): CheckResult {
  const root = path.resolve(srcRoot);
  const rel = (file: string) => toPosix(path.relative(root, file));
  const offences: Offence[] = [];
  const seen = new Set<string>();
  const order: string[] = [];
  const queue: string[] = [path.join(root, entry)];

  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    order.push(file);
    const name = rel(file);
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.ES2020, true);
    const at = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const offend = (node: ts.Node, message: string) => offences.push({ file: name, line: at(node), message });

    // `statement` is the whole import (for the bullmq exception); `spec` its module specifier.
    const visitSpecifier = (node: ts.Node, spec: string, onlyUnrecoverable: boolean) => {
      if (spec.startsWith(".")) {
        const target = resolveRelative(file, spec);
        if (!target) {
          offend(node, `cannot resolve "${spec}"`);
          return;
        }
        // Declarations carry types only: nothing to load.
        if (target.endsWith(".d.ts")) return;
        const targetRel = rel(target);
        const banned = BANNED_FILES.find((re) => re.test(targetRel));
        if (banned) offend(node, `imports ${targetRel} (standalone only)`);
        else queue.push(target);
        return;
      }
      if (spec.startsWith("node:")) return;
      const pkg = packageOf(spec);
      if (!BANNED_PACKAGES.includes(pkg)) return;
      if (pkg === "bullmq" && BULLMQ_UNRECOVERABLE_ONLY.has(name) && onlyUnrecoverable) return;
      offend(node, `imports "${spec}"`);
    };

    // True for `import { UnrecoverableError } from ...` and nothing else.
    const onlyUnrecoverable = (node: ts.Node): boolean => {
      if (!ts.isImportDeclaration(node)) return false;
      const clause = node.importClause;
      if (!clause || clause.isTypeOnly || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return false;
      const els = clause.namedBindings.elements;
      return els.length === 1 && els[0]!.name.text === "UnrecoverableError" && !els[0]!.propertyName;
    };

    const walk = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        // A type-only import is erased at compile time and loads nothing.
        const typeOnly = ts.isImportDeclaration(node) ? !!node.importClause?.isTypeOnly : node.isTypeOnly;
        if (!typeOnly) visitSpecifier(node, node.moduleSpecifier.text, onlyUnrecoverable(node));
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
        visitSpecifier(node, node.moduleReference.expression.text, false);
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const isRequire = ts.isIdentifier(callee) && callee.text === "require";
        const isDynamic = callee.kind === ts.SyntaxKind.ImportKeyword;
        const arg = node.arguments[0];
        if ((isRequire || isDynamic) && arg && ts.isStringLiteralLike(arg)) visitSpecifier(node, arg.text, false);
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const target = node.expression;
        if (ts.isIdentifier(target)) {
          const prop = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : "";
          if (target.text === "process" && prop === "env") offend(node, "reads process.env");
          if (target.text === "console") offend(node, `uses console.${prop || "*"}`);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  }

  offences.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  return { files: order.map(rel).sort(), offences };
}

if (require.main === module) {
  const srcRoot = path.resolve(__dirname, "..", "src");
  const { files, offences } = checkModuleGraph(srcRoot);
  if (offences.length) {
    for (const o of offences) console.error(`${o.file}:${o.line}  ${o.message}`);
    console.error(`\nmodule graph check FAILED: ${offences.length} problem(s) in ${files.length} files reachable from src/hina.ts`);
    process.exit(1);
  }
  console.log(`module graph check passed: ${files.length} files reachable from src/hina.ts`);
}
