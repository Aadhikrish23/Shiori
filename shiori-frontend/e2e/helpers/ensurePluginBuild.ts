import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The hosted-plugin specs (pluginHosted.spec.ts) load the plugin's built stylesheet and, for the bundle spec, its script, from
// ../Backend/web/dist. Build it once before the run when it is missing or older than the sources, so a bare `npx playwright test`
// works. (It is git-ignored output: CI builds it in its own step, `npm run build:plugin`.)
//
// The folders come from where this file is, never from the working directory, so `npx playwright test -c shiori-frontend/playwright.config.ts`
// from the repository's root builds the right thing. Two runs that start together (two terminals, a watcher and a CI step) must
// not build into the same folder at once (the build empties it first): a lock file in the temp folder lets one build while the
// other waits, and then finds the build done.
const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const built = join(frontend, "..", "Backend", "web", "dist", "plugin.js");
const lockFile = join(tmpdir(), `shiori-plugin-build-${createHash("sha1").update(built).digest("hex").slice(0, 10)}.lock`);
const STALE_MS = 10 * 60 * 1000;

const newest = (dir: string): number =>
  readdirSync(dir).reduce((latest, name) => {
    const full = join(dir, name);
    const stat = statSync(full);
    return Math.max(latest, stat.isDirectory() ? newest(full) : stat.mtimeMs);
  }, 0);

const upToDate = () => {
  if (!existsSync(built)) return false;
  const sources = Math.max(newest(join(frontend, "src")), statSync(join(frontend, "vite.plugin.config.ts")).mtimeMs, statSync(join(frontend, "package.json")).mtimeMs);
  return statSync(built).mtimeMs >= sources;
};

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether the process that wrote the lock is gone (its pid no longer exists). An unreadable lock is not judged here (the age rule decides). */
const holderIsDead = (): boolean => {
  try {
    const pid = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

/** Takes the lock, waiting while another run holds it. A lock whose holder is gone, or that is older than STALE_MS, belongs to a run that died. */
const acquire = () => {
  for (;;) {
    try {
      const fd = openSync(lockFile, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (holderIsDead() || Date.now() - statSync(lockFile).mtimeMs > STALE_MS) rmSync(lockFile, { force: true });
      } catch {
        // the other run just released it
      }
      sleep(500);
    }
  }
};

export default function ensurePluginBuild() {
  if (!existsSync(lockFile) && upToDate()) return; // a lock means a build is running: wait for it
  acquire();
  try {
    // Another run may have built it while this one waited for the lock.
    if (upToDate()) return;
    console.log("Building the Hina plugin for the hosted specs (npm run build:plugin)...");
    execSync("npm run build:plugin", { cwd: frontend, stdio: "inherit" });
  } finally {
    rmSync(lockFile, { force: true });
  }
}
