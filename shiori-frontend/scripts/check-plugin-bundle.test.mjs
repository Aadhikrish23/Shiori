// Proves check-plugin-bundle.mjs bites: each planted fault must be reported, and a clean build must pass.
// Run: node scripts/check-plugin-bundle.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkCss, checkDist, checkJs, cssInventory } from "./check-plugin-bundle.mjs";

const goodJs = 'window.__hinaPlugins={shiori:{}};const r=HinaShared.React;localStorage.getItem(key);';
const goodCss = '#shiori-root{color:red}#shiori-root .p-4{padding:1rem}#shiori-root.dark{color:white}@font-face{font-family:X;src:url(./fonts/a.woff2)}@keyframes spin{from{opacity:0}to{opacity:1}}@property --tw-x{syntax:"*";inherits:false}@media (min-width:768px){#shiori-root .md\\:flex{display:flex}}';

test("a clean script and stylesheet pass", () => {
  assert.deepEqual(checkJs(goodJs), []);
  assert.deepEqual(checkCss(goodCss), []);
});

/** Asserts that exactly one problem is reported and that it names the planted fault. */
const reports = (problems, pattern, what) => {
  assert.equal(problems.length, 1, `${what}: expected one problem, got ${JSON.stringify(problems)}`);
  assert.match(problems[0], pattern, what);
};

test("planted bad CSS is rejected, and the problem names the selector", () => {
  const bad = {
    "body{margin:0}": /selector does not start with #shiori-root: body/,
    "html{font-size:100%}": /selector does not start with #shiori-root: html/,
    ":root{--a:1}": /selector does not start with #shiori-root: :root/,
    "*{box-sizing:border-box}": /selector does not start with #shiori-root: \*/,
    ".p-4{padding:1rem}": /selector does not start with #shiori-root: \.p-4/,
    "#shiori-root,body{margin:0}": /selector does not start with #shiori-root: body/,
    "@media (min-width:1px){body{margin:0}}": /selector does not start with #shiori-root: body/,
    "#shiori-rootx{color:red}": /selector does not start with #shiori-root: #shiori-rootx/,
  };
  for (const [css, pattern] of Object.entries(bad)) reports(checkCss(css), pattern, css);
});

test("planted bad CSS is rejected: a sibling combinator right after the root reaches the host's elements", () => {
  for (const css of ["#shiori-root ~ .x{color:red}", "#shiori-root + .x{color:red}", "#shiori-root~.x{color:red}", "#shiori-root+.x{color:red}", "#shiori-root.dark ~ .x{color:red}", "#shiori-root:not(.a) + p{color:red}"]) {
    reports(checkCss(css), /reaches the root's siblings with a ~ or \+ combinator/, css);
  }
  // Siblings inside the root, or inside :where() / :not(), are the app's own markup.
  for (const css of ["#shiori-root .a ~ .b{color:red}", "#shiori-root :where(.a + .b){color:red}", "#shiori-root > .a + .b{color:red}", '#shiori-root [data-x="a ~ b"]{color:red}']) {
    assert.deepEqual(checkCss(css), [], css);
  }
});

test("planted bad CSS is rejected: @layer, @import and a font URL that is not relative to the folder", () => {
  reports(checkCss("@layer base{#shiori-root{color:red}}"), /has an @layer/, "@layer");
  reports(checkCss('@import "x.css";'), /has an @import/, "@import");
  reports(checkCss("@font-face{src:url(/fonts/a.woff2)}"), /url\(\) that is not relative.*\/fonts\/a\.woff2/, "absolute font url");
  reports(checkCss("@font-face{src:url(data:font/woff2;base64,AAAA)}"), /url\(\) that is not relative.*data:font/, "inlined font");
});

test("planted bad CSS is rejected: at-rules that are not on the allow-list", () => {
  const bad = {
    page: "@page{margin:0}",
    scope: "@scope (.a){#shiori-root{color:red}}",
    "view-transition": "@view-transition{navigation:auto}",
    namespace: "@namespace svg url(http://www.w3.org/2000/svg);",
    container: "@container (min-width:1px){#shiori-root{color:red}}",
    "counter-style": "@counter-style x{system:cyclic;symbols:'*'}",
    "starting-style": "@starting-style{#shiori-root{opacity:0}}",
  };
  for (const [name, css] of Object.entries(bad)) reports(checkCss(css), new RegExp(`has an @${name} rule`), `@${name}`);
  // Vendor forms of @keyframes are allowed only under the same name rule; any other vendor at-rule is not.
  assert.deepEqual(checkCss("@-webkit-keyframes shiori-rise{from{opacity:0}}@-moz-keyframes spin{to{opacity:1}}"), []);
  reports(checkCss("@-webkit-keyframes fade{from{opacity:0}}"), /@-webkit-keyframes fade: keyframe names are global/, "@-webkit-keyframes fade");
  reports(checkCss("@-moz-keyframes slide{from{opacity:0}}"), /@-moz-keyframes slide: keyframe names are global/, "@-moz-keyframes slide");
  reports(checkCss("@-webkit-viewport{width:1px}"), /has an @-webkit-viewport rule/, "@-webkit-viewport");
  // The allowed ones, also nested.
  assert.deepEqual(checkCss("@media (min-width:1px){@supports (display:grid){#shiori-root{display:grid}}}"), []);
});

test("planted bad CSS is rejected: @keyframes and @property names are global", () => {
  reports(checkCss("@keyframes fade{from{opacity:0}to{opacity:1}}"), /@keyframes fade: keyframe names are global/, "keyframes fade");
  reports(checkCss("@keyframes slide-in{0%{opacity:0}100%{opacity:1}}"), /@keyframes slide-in/, "keyframes slide-in");
  reports(checkCss("@property --brand{syntax:'*';inherits:false}"), /@property --brand: registered properties are global/, "@property --brand");
  for (const css of ["@keyframes spin{to{opacity:1}}", "@keyframes shiori-rise{from{opacity:0}}", "@keyframes pulse{50%{opacity:.5}}", "@property --tw-ring-color{syntax:'*';inherits:false}", "@property --shiori-x{syntax:'*';inherits:false}"]) {
    assert.deepEqual(checkCss(css), [], css);
  }
});

test("cssInventory lists the global names the check prints", () => {
  const inventory = cssInventory("@keyframes spin{to{opacity:1}}@keyframes shiori-fade{to{opacity:1}}@property --tw-a{syntax:'*';inherits:false}@media (min-width:1px){#shiori-root{color:red}}");
  assert.deepEqual(inventory.keyframes, ["spin", "shiori-fade"]);
  assert.deepEqual(inventory.properties, ["--tw-a"]);
  assert.deepEqual(inventory.atRules, { keyframes: 2, property: 1, media: 1 });
});

test("planted bad JS is rejected, and the problem names the fault", () => {
  reports(checkJs(`${goodJs}createRoot(el)`), /contains createRoot\(/, "createRoot(");
  reports(checkJs(`${goodJs}"socket.io-client"`), /contains socket\.io/, "socket.io");
  reports(checkJs(`${goodJs}"react.production.js"`), /contains react\.production/, "react.production");
  reports(checkJs(`${goodJs}baseURL:"http://localhost:3000/api"`), /localhost:<port> address \(such as localhost:3000\)/, "build-time backend address");
  const leaked = (js) => checkJs(`${goodJs}${js}`);
  assert.ok(leaked('x="http://localhost:5173/api"').some((p) => /localhost:<port>/.test(p)), "localhost:5173");
  assert.ok(leaked('x="http://127.0.0.1:3000"').some((p) => /127\.0\.0\.1/.test(p)), "127.0.0.1");
  assert.ok(leaked('x="http://127.0.0.1"').some((p) => /127\.0\.0\.1/.test(p)), "127.0.0.1 without a port");
  assert.deepEqual(leaked('x="http://localhost"'), [], "a plain localhost (axios's URL base) is allowed");
  reports(checkJs(`${goodJs}unstable_scheduleCallback`), /scheduler package/, "scheduler");
  reports(checkJs(`${goodJs}localStorage.getItem("theme")`), /reads localStorage\.getItem\("theme"\)/, "theme key (double quotes)");
  reports(checkJs(`${goodJs}localStorage.getItem('theme')`), /reads localStorage\.getItem\("theme"\)/, "theme key (single quotes)");
  const unregistered = checkJs("const x=1;");
  assert.ok(unregistered.some((p) => /never mentions __hinaPlugins/.test(p)));
  assert.ok(unregistered.some((p) => /does not use HinaShared\.React/.test(p)));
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
