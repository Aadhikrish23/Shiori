// Proves check-plugin-bundle.mjs bites: each planted fault must be reported, and a clean build must pass.
// Run: node scripts/check-plugin-bundle.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkCss, checkDist, checkJs } from "./check-plugin-bundle.mjs";

const goodJs = 'window.__hinaPlugins={shiori:{}};const r=HinaShared.React;localStorage.getItem(key);';
const goodCss = '#shiori-root{color:red}#shiori-root .p-4{padding:1rem}#shiori-root.dark{color:white}@font-face{font-family:X;src:url(./fonts/a.woff2)}@keyframes spin{from{opacity:0}to{opacity:1}}@property --x{syntax:"*";inherits:false}@media (min-width:768px){#shiori-root .md\\:flex{display:flex}}';

test("a clean script and stylesheet pass", () => {
  assert.deepEqual(checkJs(goodJs), []);
  assert.deepEqual(checkCss(goodCss), []);
});

test("planted bad CSS is rejected: body, html, :root, * and a bare class", () => {
  for (const bad of ["body{margin:0}", "html{font-size:100%}", ":root{--a:1}", "*{box-sizing:border-box}", ".p-4{padding:1rem}", "#shiori-root,body{margin:0}", "@media (min-width:1px){body{margin:0}}", "#shiori-rootx{color:red}"]) {
    assert.notDeepEqual(checkCss(bad), [], bad);
  }
});

test("planted bad CSS is rejected: @layer, @import and a font URL that is not relative to the folder", () => {
  assert.notDeepEqual(checkCss("@layer base{#shiori-root{color:red}}"), []);
  assert.notDeepEqual(checkCss('@import "x.css";'), []);
  assert.notDeepEqual(checkCss("@font-face{src:url(/fonts/a.woff2)}"), []);
  assert.notDeepEqual(checkCss("@font-face{src:url(data:font/woff2;base64,AAAA)}"), []);
});

test("planted bad JS is rejected: createRoot(, socket.io, a bundled React, the host's theme key", () => {
  assert.notDeepEqual(checkJs(`${goodJs}createRoot(el)`), []);
  assert.notDeepEqual(checkJs(`${goodJs}"socket.io-client"`), []);
  assert.notDeepEqual(checkJs(`${goodJs}"react.production.js"`), []);
  assert.notDeepEqual(checkJs(`${goodJs}unstable_scheduleCallback`), []);
  assert.notDeepEqual(checkJs(`${goodJs}localStorage.getItem("theme")`), []);
  assert.notDeepEqual(checkJs(`${goodJs}localStorage.getItem('theme')`), []);
  assert.notDeepEqual(checkJs("const x=1;"), []);
});

test("checkDist: a missing build fails, a clean one passes, a planted fault is reported with its file", () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-check-"));
  try {
    assert.notDeepEqual(checkDist(dir, () => {}), []);
    mkdirSync(join(dir, "fonts"));
    writeFileSync(join(dir, "fonts", "a.woff2"), "x");
    writeFileSync(join(dir, "plugin.js"), goodJs);
    writeFileSync(join(dir, "plugin.css"), goodCss);
    assert.deepEqual(checkDist(dir, () => {}), []);
    writeFileSync(join(dir, "plugin.css"), `${goodCss}body{margin:0}`);
    assert.ok(checkDist(dir, () => {}).some((p) => p.includes("body")));
    writeFileSync(join(dir, "plugin.css"), goodCss);
    writeFileSync(join(dir, "plugin.js"), `${goodJs}createRoot(`);
    assert.ok(checkDist(dir, () => {}).some((p) => p.includes("createRoot(")));
    writeFileSync(join(dir, "plugin.js"), goodJs);
    rmSync(join(dir, "fonts", "a.woff2"));
    assert.ok(checkDist(dir, () => {}).some((p) => p.includes("fonts/a.woff2")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
