import { execSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// The hosted-plugin specs (pluginHosted.spec.ts) load the plugin's built stylesheet and, for the bundle spec, its script, from
// ../Backend/web/dist. Build it once before the run when it is missing or older than the sources, so a bare `npx playwright test`
// works. (It is git-ignored output: CI builds it in its own step, `npm run build:plugin`.)
const newest = (dir: string): number =>
  readdirSync(dir).reduce((latest, name) => {
    const full = join(dir, name);
    const stat = statSync(full);
    return Math.max(latest, stat.isDirectory() ? newest(full) : stat.mtimeMs);
  }, 0);

export default function ensurePluginBuild() {
  const root = process.cwd();
  const built = join(root, "..", "Backend", "web", "dist", "plugin.js");
  const sources = Math.max(newest(join(root, "src")), statSync(join(root, "vite.plugin.config.ts")).mtimeMs);
  if (existsSync(built) && statSync(built).mtimeMs >= sources) return;
  console.log("Building the Hina plugin for the hosted specs (npm run build:plugin)...");
  execSync("npm run build:plugin", { cwd: root, stdio: "inherit" });
}
