import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkModuleGraph } from "../../scripts/check-module-graph";

const real = path.resolve(__dirname, "..");
const temps: string[] = [];
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

// A throwaway source tree: hina.ts and whatever the test writes.
const tree = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shiori-graph-"));
  temps.push(dir);
  for (const [name, content] of Object.entries({ "hina.ts": 'export { a } from "./a";\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
};
const offences = (files: Record<string, string>) => checkModuleGraph(tree(files)).offences.map((o) => `${o.file}:${o.line} ${o.message}`);

test("graph: check-module-graph passes on the real tree", () => {
  const { files, offences } = checkModuleGraph(real);
  assert.deepEqual(offences, []);
  assert.ok(files.includes("hina.ts") && files.includes("module/createModule.ts") && files.includes("jobs/registerJobs.ts"), "it followed the imports");
  for (const standaloneOnly of ["app.ts", "standalone.ts", "server.ts", "controllers/authController.ts", "controllers/standaloneConnectController.ts", "routes/standaloneConnectRoutes.ts"]) {
    assert.ok(!files.includes(standaloneOnly), `${standaloneOnly} is not reachable from hina.ts`);
  }
  assert.ok(!files.some((f) => f.startsWith("standalone/") || f.startsWith("config/")));
});

test("graph: it fails on a planted process.env", () => {
  assert.deepEqual(offences({ "a.ts": "export const a = process.env.SECRET;\n" }), ["a.ts:1 reads process.env"]);
  assert.deepEqual(offences({ "a.ts": 'export const a = process["env"].X;\n' }), ["a.ts:1 reads process.env"]);
});

test("graph: it fails on console, dotenv, sessions, sockets, Redis, cron and bullmq", () => {
  assert.deepEqual(offences({ "a.ts": 'export const a = 1;\nconsole.log("x");\n' }), ["a.ts:2 uses console.log"]);
  for (const pkg of ["dotenv/config", "express-session", "socket.io", "node-cron", "ioredis", "redis", "bullmq"]) {
    assert.deepEqual(offences({ "a.ts": `import x from "${pkg}";\nexport const a = x;\n` }), [`a.ts:1 imports "${pkg}"`], pkg);
  }
  assert.deepEqual(offences({ "a.ts": 'export const a = require("ioredis");\n' }), ['a.ts:1 imports "ioredis"']);
  assert.deepEqual(offences({ "a.ts": 'export const a = () => import("node-cron");\n' }), ['a.ts:1 imports "node-cron"']);
});

test("graph: bullmq is allowed only as the UnrecoverableError import of the two job files", () => {
  const ok = 'import { UnrecoverableError } from "bullmq";\nexport const a = UnrecoverableError;\n';
  assert.deepEqual(offences({ "a.ts": 'export { a } from "./jobs/processEmailsJob";\n', "jobs/processEmailsJob.ts": ok }), []);
  assert.deepEqual(offences({ "a.ts": 'export { a } from "./jobs/registerJobs";\n', "jobs/registerJobs.ts": ok }), []);
  assert.deepEqual(offences({ "jobs/other.ts": ok, "a.ts": 'export { a } from "./jobs/other";\n' }), ['jobs/other.ts:1 imports "bullmq"']);
  assert.deepEqual(
    offences({ "a.ts": 'export { a } from "./jobs/processEmailsJob";\n', "jobs/processEmailsJob.ts": 'import { Queue } from "bullmq";\nexport const a = Queue;\n' }),
    ['jobs/processEmailsJob.ts:1 imports "bullmq"'],
  );
});

test("graph: it fails on standalone files, the Prisma singleton and the standalone config, however they are spelled", () => {
  const bad = {
    "a.ts": 'import "./db/prisma";\nimport "./config";\nimport "./config/index";\nimport "./standalone/logger";\nimport "./app";\nexport const a = 1;\n',
    "db/prisma.ts": "export const prisma = 1;\n",
    "config/index.ts": "export const config = 1;\n",
    "standalone/logger.ts": "export const l = 1;\n",
    "app.ts": "export const app = 1;\n",
  };
  assert.deepEqual(offences(bad), [
    "a.ts:1 imports db/prisma.ts (standalone only)",
    "a.ts:2 imports config/index.ts (standalone only)",
    "a.ts:3 imports config/index.ts (standalone only)",
    "a.ts:4 imports standalone/logger.ts (standalone only)",
    "a.ts:5 imports app.ts (standalone only)",
  ]);
});

test("graph: comments, strings and type-only imports do not trip it; the offence is found through a chain of imports", () => {
  assert.deepEqual(
    offences({
      "a.ts": '// process.env and console.log and import "ioredis"\nimport type { X } from "ioredis";\nexport const a = "process.env console.log";\n',
    }),
    [],
  );
  assert.deepEqual(offences({ "a.ts": 'export { b } from "./b";\n', "b.ts": 'export { c } from "./c";\n', "c.ts": "export const c = process.env.X;\n" }), ["c.ts:1 reads process.env"]);
});
