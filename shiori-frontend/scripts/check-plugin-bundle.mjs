// Checks the Hina plugin build (`npm run build:plugin` writes it to ../Backend/web/dist) before it is shipped:
// the script must not carry its own React, a socket, or a React root, and the stylesheet must not reach the host page.
// Usage: node scripts/check-plugin-bundle.mjs [dist folder]. Exit code 1 and a list of problems when something is wrong.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import postcss from "postcss";

const ROOT = "#shiori-root";

/** Problems with the script. `js` is the text of plugin.js. */
export function checkJs(js) {
  const problems = [];
  const mustNotContain = [
    ["socket.io", "plugin.js contains socket.io: the plugin must not open a socket (identity and events come from the host)"],
    ["createRoot(", "plugin.js contains createRoot(: the plugin renders into the host's React, it never creates a root"],
    ["react.production", "plugin.js contains react.production: React is bundled instead of using HinaShared.React"],
    ["react-dom.production", "plugin.js contains react-dom.production: ReactDOM is bundled instead of using HinaShared.ReactDOM"],
    ["react.transitional.element", "plugin.js contains React's element symbol: a copy of React is bundled"],
    ["unstable_scheduleCallback", "plugin.js contains the scheduler package: a copy of React is bundled"],
  ];
  for (const [needle, message] of mustNotContain) if (js.includes(needle)) problems.push(message);
  // The host's own storage key: the plugin keeps its theme under its own name (store/themeStorage.ts, plugin/hostedSetup.ts).
  if (/localStorage\s*\.\s*getItem\(\s*["'`]theme["'`]\s*\)/.test(js)) problems.push('plugin.js reads localStorage.getItem("theme"): that is the host\'s key, not Shiori\'s');
  if (!js.includes("__hinaPlugins")) problems.push("plugin.js never mentions __hinaPlugins: it does not register itself with the shell");
  if (!js.includes("HinaShared.React")) problems.push("plugin.js does not use HinaShared.React: the externals are not mapped to the shell's copies");
  return problems;
}

const AT_RULES_WITHOUT_SELECTORS = /^(-\w+-)?(keyframes)$/i;

/** Problems with the stylesheet. `css` is the text of plugin.css. */
export function checkCss(css) {
  const problems = [];
  let root;
  try {
    root = postcss.parse(css);
  } catch (error) {
    return [`plugin.css does not parse: ${error.message}`];
  }
  root.walkAtRules((atRule) => {
    if (atRule.name === "layer") problems.push("plugin.css has an @layer: a layered rule always loses to the host's own (unlayered) rules");
    if (atRule.name === "import") problems.push(`plugin.css has an @import (${atRule.params}): everything must be in the one file`);
  });
  root.walkRules((rule) => {
    // The steps of a @keyframes (from, to, 50%) are not selectors.
    if (rule.parent?.type === "atrule" && AT_RULES_WITHOUT_SELECTORS.test(rule.parent.name)) return;
    for (const selector of rule.selectors) {
      const s = selector.trim();
      if (s !== ROOT && !s.startsWith(`${ROOT} `) && !s.startsWith(`${ROOT}.`) && !s.startsWith(`${ROOT}:`) && !s.startsWith(`${ROOT}[`) && !s.startsWith(`${ROOT}>`)) {
        problems.push(`plugin.css selector does not start with ${ROOT}: ${s}`);
      }
    }
  });
  root.walkDecls((decl) => {
    for (const match of decl.value.matchAll(/url\(\s*(["']?)([^)"']+)\1\s*\)/g)) {
      const url = match[2];
      if (!url.startsWith("./fonts/")) problems.push(`plugin.css has a url() that is not relative to the plugin folder (./fonts/...): ${url.slice(0, 60)}`);
    }
  });
  return problems;
}

/** Files in the dist folder that plugin.css points at. */
export function fontFiles(css) {
  return [...css.matchAll(/url\(\s*["']?\.\/(fonts\/[^)"']+)["']?\s*\)/g)].map((m) => m[1]);
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;

/** Runs every check on a dist folder and prints what it found. Returns the problems. */
export function checkDist(dist, log = console.log) {
  const problems = [];
  const jsFile = join(dist, "plugin.js");
  const cssFile = join(dist, "plugin.css");
  if (!existsSync(jsFile)) problems.push(`${jsFile} does not exist (run npm run build:plugin)`);
  if (!existsSync(cssFile)) problems.push(`${cssFile} does not exist (run npm run build:plugin)`);
  if (problems.length) return problems;

  const js = readFileSync(jsFile, "utf8");
  const css = readFileSync(cssFile, "utf8");
  problems.push(...checkJs(js), ...checkCss(css));
  const fonts = fontFiles(css);
  for (const font of new Set(fonts)) if (!existsSync(join(dist, font))) problems.push(`plugin.css points at ${font}, which is not in the plugin folder`);

  const fontDir = join(dist, "fonts");
  const fontBytes = existsSync(fontDir) ? readdirSync(fontDir).reduce((sum, name) => sum + statSync(join(fontDir, name)).size, 0) : 0;
  log(`plugin.js   ${kb(Buffer.byteLength(js))}  (gzip ${kb(gzipSync(js).length)})`);
  log(`plugin.css  ${kb(Buffer.byteLength(css))}  (gzip ${kb(gzipSync(css).length)})`);
  log(`fonts/      ${kb(fontBytes)} in ${new Set(fonts).size} files (fetched on demand, by unicode range)`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "Backend", "web", "dist"));
  const problems = checkDist(dist);
  if (problems.length) {
    console.error(`\nThe plugin build in ${dist} has ${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`The plugin build in ${dist} passes.`);
}
