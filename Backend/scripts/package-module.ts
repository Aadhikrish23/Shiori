// Writes the folder `hina module pack` turns into shiori-<version>.hinapkg (E:\Hina\docs\module-package.md).
//
// Run: npm run package:module [-- <folder>]   (default dist/hinapkg). Needs `npm ci` here and in ../shiori-frontend.
// Then, with Hina's CLI: hina module pack <folder> <out>
//
// The folder must load with nothing beside it: compiled src (server/), the manifest pointing at it, the migrations, the
// built plugin (web/dist), font licences and production node_modules installed from this lockfile. It holds no native
// add-ons, so one package serves Hina on Windows and on a Linux server.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backend = path.resolve(__dirname, "..");
const frontend = path.resolve(backend, "..", "shiori-frontend");

// Runs a JavaScript CLI with this Node, so no shell is involved and no path needs quoting.
function node(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): void {
  const r = spawnSync(process.execPath, args, { cwd, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`failed (${r.status ?? r.error?.message}): node ${args.join(" ")}`);
}

// Everything a package folder holds (the lockfile only while installing).
const PARTS = ["hina.module.json", "licenses", "node_modules", "package.json", "package-lock.json", "prisma", "server", "web"];

const bin = (project: string, pkg: string, file: string) => path.join(project, "node_modules", pkg, file);

function main(): void {
  // The one build that is tried; the result does not depend on the platform.
  if (process.platform !== "win32" || process.arch !== "x64" || !process.versions.node.startsWith("24.")) {
    throw new Error(`Package on Windows x64 with Node 24 (what Hina ships), not ${process.platform} ${process.arch} ${process.version}.`);
  }
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run this as `npm run package:module`.");

  const out = path.resolve(backend, process.argv[2] ?? path.join("dist", "hinapkg"));
  // The folder is emptied first, so never one that holds something else (a failed earlier run is fine).
  const others = fs.existsSync(out) ? fs.readdirSync(out).filter((name) => !PARTS.includes(name)) : [];
  if (others.length) throw new Error(`${out} is not a package folder: it holds ${others.join(", ")}.`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const at = (...parts: string[]) => path.join(out, ...parts);

  // The generated client is not in git; generating reads no database, but the config insists on a URL.
  node(backend, [bin(backend, "prisma", "build/index.js"), "generate"], {
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://unused@127.0.0.1:1/unused",
  });
  node(backend, [bin(backend, "typescript", "bin/tsc"), "-p", "tsconfig.package.json", "--outDir", at("server")]);

  node(frontend, [npm, "run", "build:plugin"]);
  node(frontend, [npm, "run", "check:plugin"]);
  fs.cpSync(path.join(backend, "web", "dist"), at("web", "dist"), { recursive: true });

  fs.cpSync(path.join(backend, "prisma", "migrations"), at("prisma", "migrations"), { recursive: true });

  // Every font the frontend ships goes out with its licence text.
  const dependencies = JSON.parse(fs.readFileSync(path.join(frontend, "package.json"), "utf8")).dependencies as Record<string, string>;
  fs.mkdirSync(at("licenses"));
  for (const font of Object.keys(dependencies).filter((name) => name.startsWith("@fontsource"))) {
    fs.copyFileSync(path.join(frontend, "node_modules", font, "LICENSE"), at("licenses", `${font.split("/")[1]}.txt`));
  }

  for (const file of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(backend, file), at(file));
  node(out, [npm, "ci", "--omit=dev", "--no-audit", "--no-fund"]);
  // Command shims the module never runs.
  fs.rmSync(at("node_modules", ".bin"), { recursive: true, force: true });
  // msgpackr's optional native add-on: without it msgpackr uses its own JavaScript.
  for (const name of ["msgpackr-extract", "@msgpackr-extract"]) fs.rmSync(at("node_modules", name), { recursive: true, force: true });
  const native = fs.readdirSync(at("node_modules"), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".node"));
  if (native.length) throw new Error(`These load on one platform only: ${native.join(", ")}`);
  fs.rmSync(at("package-lock.json"));
  fs.writeFileSync(at("package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);

  // Last, so `hina module pack` refuses a folder whose build stopped half way.
  const manifest = JSON.parse(fs.readFileSync(path.join(backend, "hina.module.json"), "utf8"));
  manifest.server.entry = "server/hina.js";
  fs.writeFileSync(at("hina.module.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`\nPackage folder ready: ${out}\nNext: hina module pack "${out}" <out folder>`);
}

main();
