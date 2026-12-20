import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TONES,
  capForModel,
  cleanModelText,
  extractAddress,
  flattenHeaderText,
  isTone,
  isValidAddress,
  prepareEmailForModel,
  replySubject,
  stripInvisible,
  toPlainText,
} from "../utils/replyText";

test("tones: neutral, friendly, formal, brief; isTone rejects everything else", () => {
  assert.deepEqual([...TONES], ["neutral", "friendly", "formal", "brief"]);
  for (const t of TONES) assert.equal(isTone(t), true);
  for (const bad of ["", "Neutral", "angry", null, undefined, 3, {}, ["formal"]]) assert.equal(isTone(bad), false);
});

test("toPlainText keeps text, drops style/script/head, turns <br> and </p> into newlines, decodes entities", () => {
  const html =
    "<html><head><title>T</title><style>p{color:red}</style></head><body>" +
    "<script>alert(1)</script><p>Hello&nbsp;world &amp; co &lt;3 &gt; &quot;q&quot; it&#39;s</p>" +
    "<p>Line<br>two<br/>three</p><div>A</div><div>B</div><p>&#65;&#x42;&#128512;</p></body></html>";
  const out = toPlainText(html);
  for (const gone of ["color:red", "alert", "<p>", "<br", "<div", "<head", "<title"]) assert.ok(!out.includes(gone), gone);
  assert.ok(!/^T\b/.test(out), "head content dropped");
  assert.match(out, /Hello world & co <3 > "q" it's/);
  assert.match(out, /Line\ntwo\nthree/);
  assert.match(out, /A\nB/);
  assert.match(out, /AB😀/);
  assert.equal(out, out.trim());
});

test('plain text with "<3 and a < b" is unchanged', () => {
  for (const t of ["I <3 this", "if a < b and c > d then go", "line one\nline two  with  spaces", "Thanks!\n\n-- \nBob"]) {
    assert.equal(toPlainText(t), t);
  }
});

test("a malformed tag never swallows text or throws", () => {
  assert.equal(toPlainText("<p>unclosed <b"), "unclosed <b");
  assert.equal(toPlainText("<div><span>hi</div>"), "hi");
  assert.equal(toPlainText("<p>&#99999999999;&#xZZ;</p>"), "&#99999999999;&#xZZ;", "bad numeric entities stay as typed");
});

test("huge html newsletter (300 KB with tables) becomes capped plain text under 6020 chars", () => {
  const row = '<tr><td style="padding:4px"><a href="https://x.test/very/long/tracking/url?utm=abcdef">Offer &amp; deal</a></td><td>Price&nbsp;9.99</td></tr>';
  const html = `<html><head><style>${"a{b:c}".repeat(2000)}</style></head><body><table>${row.repeat(2400)}</table></body></html>`;
  assert.ok(html.length > 300_000, `${html.length}`);
  const body = capForModel(toPlainText(html), 6000);
  assert.ok(body.length < 6020, `${body.length}`);
  assert.ok(body.endsWith("\n[...truncated]"));
  assert.ok(!body.includes("<td"));
  assert.ok(!body.includes("a{b:c}"));
});

test("body over 6000 chars is cut and marked", () => {
  const out = capForModel("A".repeat(10_000), 6000);
  assert.equal(out, "A".repeat(6000) + "\n[...truncated]");
  assert.equal(capForModel("short", 6000), "short");
  assert.equal(capForModel("B".repeat(6000), 6000), "B".repeat(6000), "exactly the cap is not marked");
});

test("capForModel cuts by code point, never inside an emoji", () => {
  const out = capForModel("😀".repeat(10), 5);
  assert.equal(out, "😀".repeat(5) + "\n[...truncated]");
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out));
});

test("invisible unicode is stripped", () => {
  const tag = String.fromCodePoint(0xe0041); // a tag character: invisible, carries hidden letters
  const input = `a${tag}b\u200Bc\u202Ed\uFEFFe\u2060f\u2066g\u2069h\u200Fi\u202Aj\u2064k\u{E007F}l`;
  assert.equal(stripInvisible(input), "abcdefghijkl");
  assert.equal(stripInvisible("normal text, \u00e9 and \u3042 and 😀 stay"), "normal text, \u00e9 and \u3042 and 😀 stay");
  // soft hyphen, Arabic letter mark, Mongolian vowel separator: invisible, same set as the AI service
  assert.equal(stripInvisible("a\u00ADb\u061Cc\u180Ed"), "abcd");
  assert.equal(stripInvisible("co\u00ADoperate"), "cooperate");
});

test("stripInvisible removes control characters but keeps newline and tab", () => {
  assert.equal(stripInvisible("a\u0000b\u0007c\u001Bd\u007Fe\u009Ff\ng\th"), "abcdef\ng\th");
  assert.equal(stripInvisible("a\r\nb"), "a\nb", "CRLF becomes LF");
});

test("prepareEmailForModel: caps, strips invisible, plain text, body falls back to the snippet", () => {
  const out = prepareEmailForModel({
    subject: "S".repeat(500) + "\u202E",
    from: "F".repeat(300),
    body: "<p>" + "x".repeat(9000) + "</p>",
    snippet: "snip",
  });
  assert.deepEqual(Object.keys(out).sort(), ["body", "sender", "subject"]);
  assert.equal(out.subject.length, 300);
  assert.equal(out.sender.length, 200);
  assert.ok(out.body.length <= 6000 + "\n[...truncated]".length);
  assert.ok(out.body.endsWith("\n[...truncated]"));
  assert.ok(!out.body.includes("<p>"));
  assert.ok(!out.subject.includes("\u202E"));

  const fallback = prepareEmailForModel({ subject: "s", from: "f", body: "  \n ", snippet: "from the snippet" });
  assert.equal(fallback.body, "from the snippet");
  const empty = prepareEmailForModel({ subject: "", from: "", body: "", snippet: "" });
  assert.deepEqual(empty, { subject: "", sender: "", body: "" });
});

test("prepareEmailForModel: subject and sender are one line", () => {
  const out = prepareEmailForModel({ subject: "a\r\nb\nc", from: "x\ny", body: "b", snippet: "" });
  assert.equal(out.subject, "a b c");
  assert.equal(out.sender, "x y");
});

test("cleanModelText: CRLF to LF, fences removed, leading Subject line removed, control chars removed", () => {
  assert.equal(cleanModelText("a\r\nb\rc"), "a\nb\nc");
  assert.equal(cleanModelText("```\nHello there\n```"), "Hello there");
  assert.equal(cleanModelText("```text\nHello there\n```\n"), "Hello there");
  assert.equal(cleanModelText("Subject: Re: x\n\nHi Sam,\nOk."), "Hi Sam,\nOk.");
  assert.equal(cleanModelText("subject: x\nHi"), "Hi");
  assert.equal(cleanModelText("Hi\nSubject: kept in the middle"), "Hi\nSubject: kept in the middle");
  assert.equal(cleanModelText("a\u0000b\u0007c\u202Ed\u200Be"), "abcde");
});

test("cleanModelText: 5 newlines become 2, 5000 chars become 4000, empty stays empty", () => {
  assert.equal(cleanModelText("a\n\n\n\n\nb"), "a\n\nb");
  assert.equal(cleanModelText("a\n\nb"), "a\n\nb");
  assert.equal(cleanModelText("x".repeat(5000)).length, 4000);
  assert.equal(cleanModelText(""), "");
  assert.equal(cleanModelText("  \n\n "), "");
  assert.equal(cleanModelText("```\n```"), "");
  assert.equal(cleanModelText("  padded  "), "padded");
});

test("cleanModelText: the cap is by code point", () => {
  const out = cleanModelText("😀".repeat(4500));
  assert.equal(Array.from(out).length, 4000);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out));
});

test("cleanModelText keeps markup as words (R9): nothing is rendered or interpreted", () => {
  assert.equal(cleanModelText("<b>bold</b> [link](https://x.test) **x**"), "<b>bold</b> [link](https://x.test) **x**");
});

// ---------- hostile input: every helper stays linear ----------
// A hostile email is untrusted text of any size and the event loop is shared, so each helper must finish in
// well under a second on a megabyte of the worst shape. The 200 ms limit is generous (they take a few ms).
// T3_HOSTILE_BYTES lets the same cases run smaller against old, slower code.

const HOSTILE = Number(process.env.T3_HOSTILE_BYTES) || 1_000_000;
const LIMIT_MS = 200;

// Passes when any of up to three runs is under the limit: a quadratic helper is slow every time (seconds),
// while a busy machine only slows one run down. No sleeps.
const timed = <T>(label: string, fn: () => T): T => {
  let out!: T;
  let best = Infinity;
  for (let attempt = 0; attempt < 3 && best >= LIMIT_MS; attempt++) {
    const t0 = performance.now();
    out = fn();
    best = Math.min(best, performance.now() - t0);
  }
  assert.ok(best < LIMIT_MS, `${label}: ${best.toFixed(0)} ms (limit ${LIMIT_MS})`);
  return out;
};

const fill = (unit: string, bytes = HOSTILE) => unit.repeat(Math.ceil(bytes / unit.length));

const HTML_BOMBS: [string, string][] = [
  ["<a x N", fill("<a")],
  ["<a x N then >", fill("<a") + ">"],
  ["<style> x N", fill("<style>")],
  ["<script> x N", fill("<script>")],
  ["<style (no >) x N", fill("<style")],
  ["<head> x N", fill("<head>")],
  ["<!-- x N", fill("<!--")],
  ["<!-- --> x N", fill("<!-- c -->")],
  ["<! x N", fill("<!")],
  ["</ x N", fill("</")],
  ["< x N", fill("<")],
  ["<<>> x N", fill("<<>>")],
  ["& x N", fill("&")],
  ["&# x N", fill("&#")],
  ["&#x x N", fill("&#x")],
  ["&aaaa x N", fill("&aaaaaaaa")],
  ["&aaaa... one long run", "&" + "a".repeat(HOSTILE)],
  ["</p + spaces", "<p></p" + " ".repeat(HOSTILE)],
  ["<br + spaces", "<br" + " ".repeat(HOSTILE)],
  ["<p> + spaces + \\n", "<p>" + " ".repeat(HOSTILE) + "x"],
  ["spaces and newlines", "<b>" + fill(" \n")],
  ["<style>x</style> x N", fill("<style>x</style>")],
  ["<a href=...> x N", fill('<a href="https://x.test/p?q=1">link</a> ')],
  ["<p> x N", fill("<p>")],
  ["<STYLE>x</STYLE> and no close", "<STYLE>" + "x".repeat(HOSTILE)],
];

for (const [name, html] of HTML_BOMBS) {
  test(`hostile html (${name}, ${HOSTILE} chars) is processed in under ${LIMIT_MS} ms`, () => {
    toPlainText(html.slice(0, 20_000)); // warm-up: the first run of a shape includes JIT and regex compile
    const text = timed("toPlainText", () => toPlainText(html));
    assert.equal(typeof text, "string");
    const prepared = timed("prepareEmailForModel", () =>
      prepareEmailForModel({ subject: "s", from: "f", body: html, snippet: "" }),
    );
    assert.ok(prepared.body.length <= 6000 + "\n[...truncated]".length);
  });
}

test("hostile html: normal-size results stay correct next to the hostile shapes", () => {
  assert.equal(toPlainText("<style>x{}</style>keep"), "keep");
  assert.equal(toPlainText("a<style>x{}"), "a", "an unclosed style block drops to the end");
  assert.equal(toPlainText("a<STYLE>x{}</Style>b"), "a b");
  assert.equal(toPlainText("a<script>1</script >b"), "a b");
  assert.equal(toPlainText("a<head><title>t</title></head>b"), "a b");
  assert.equal(toPlainText("<header>H</header>text"), "H\ntext", "<header> is not <head>");
  assert.equal(toPlainText("a<!-- hidden -->b"), "a b");
  assert.equal(toPlainText("a<!-- never closed <p>x</p>"), "a");
  assert.equal(toPlainText("<p>a</p><p>b</p>"), "a\nb");
  assert.equal(toPlainText("x<br>y<BR/>z<br />w"), "x\ny\nz\nw");
  assert.equal(toPlainText("<p>1 < 2</p><p>3</p>"), "1 < 2\n3", "a stray < is text and later tags still work");
  assert.equal(toPlainText("<p>a < b</p>"), "a < b");
  assert.equal(toPlainText('<a href="x>y">link</a>'), 'y">link', "a > inside an attribute ends the tag, as before");
  assert.equal(toPlainText("<p>&amp;lt; &AMP; &unknown; &#0; &#xD800;</p>"), "&lt; & &unknown; &#0; &#xD800;");
});

test("a tag that does not close within 100000 characters is text; a long data: URI or tracking href is still a tag", () => {
  assert.equal(toPlainText("<p>ok</p><a " + "x".repeat(150_000) + ">tail"), "ok\n<a " + "x".repeat(150_000) + ">tail");
  assert.equal(toPlainText('<a href="' + "x".repeat(1500) + '">link</a>'), "link");
  // Not mangled any more: a tag longer than the old 2000-character limit.
  assert.equal(toPlainText('<p>ok</p><a href="data:image/png;base64,' + "A".repeat(50_000) + '">img</a>tail'), "ok\nimg tail");
  assert.equal(toPlainText('<a href="https://t.test/c?u=' + "z".repeat(3000) + '">go</a> now'), "go now");
});

test("hostile html: long tags and far-away > stay linear at 1 MB (the lookahead is not what keeps it fast)", () => {
  const shapes: [string, string][] = [
    ["<a + 1 MB of x, no >", "<a " + "x".repeat(HOSTILE)],
    ["<a + 1 MB then >", "<a " + "x".repeat(HOSTILE) + ">tail"],
    ["<p + 99 990 x + > repeated", fill("<p " + "x".repeat(99_990) + ">")],
    ["<p + 100 010 x + > repeated", fill("<p " + "x".repeat(100_010) + ">")],
    ["<a<a<a...> where > is 99 000 away", fill("<a") + ">"],
    ["<a ...> x N with 5 KB hrefs", fill('<a href="' + "q".repeat(5000) + '">l</a>')],
  ];
  for (const [name, html] of shapes) {
    const text = timed(`toPlainText ${name}`, () => toPlainText(html));
    assert.equal(typeof text, "string", name);
    const prepared = timed(`prepare ${name}`, () => prepareEmailForModel({ subject: "s", from: "f", body: html, snippet: "" }));
    assert.ok(prepared.body.length <= 6000 + "\n[...truncated]".length, name);
  }
});

test("prepareEmailForModel: a 26 MB plain-text body is cut before it is scanned (under 200 ms)", () => {
  for (const [name, unit] of [
    ["words", "lorem ipsum dolor "],
    ["CRLF lines", "line of text\r\n"],
    ["zero-width", "a\u200B"],
    ["one 26 MB word", "x"],
    ["lone <", "< "],
  ] as const) {
    const big = unit.repeat(Math.ceil(26_000_000 / unit.length));
    const out = timed(`prepare ${name}`, () => prepareEmailForModel({ subject: "s", from: "f", body: big, snippet: "" }));
    assert.ok(out.body.length > 0 && out.body.length <= 6000 + "\n[...truncated]".length, name);
  }
  // The start of the text is what is kept.
  const out = prepareEmailForModel({ subject: "s", from: "f", body: "START " + "y".repeat(26_000_000), snippet: "" });
  assert.ok(out.body.startsWith("START yyy"));
  // A huge snippet used as the fallback is cut too.
  const snip = timed("prepare huge snippet", () =>
    prepareEmailForModel({ subject: "s", from: "f", body: "", snippet: "&amp; ".repeat(5_000_000) }),
  );
  assert.ok(snip.body.length <= 6000 + "\n[...truncated]".length);
});

test("html is cut to 400 KB before anything runs, and the text before the cut is kept", () => {
  const html = "<p>first</p>" + "<p>filler</p>".repeat(100_000);
  const text = timed("toPlainText", () => toPlainText(html));
  assert.ok(text.startsWith("first\nfiller"));
  assert.ok(text.length < 400_000);
});

const ADDRESS_BOMBS: [string, string][] = [
  ['"\\" x N', fill('"\\"')],
  ["\" x N", fill('"')],
  ["\\\" x N", fill('\\"')],
  ['"a\\"b x N', fill('"a\\"b')],
  ["( x N", fill("(")],
  [") x N", fill(")")],
  ["(\\) x N", fill("(\\)")],
  ["< x N", fill("<")],
  ["> x N", fill(">")],
  ["<a@x.test> x N", fill("<a@x.test>")],
  ["a@x.test, x N", fill("a@x.test, ")],
  [", x N", fill(",")],
  ["<a, x N", fill("<a,")],
  [": ; x N", fill(":;")],
  ["spaces then name", " ".repeat(HOSTILE) + "a@x.test"],
  ["one huge local part", "a".repeat(HOSTILE) + "@x.test"],
  ["dots", fill("a.")],
  ["@ x N", fill("@")],
];

for (const [name, value] of ADDRESS_BOMBS) {
  test(`hostile address header (${name}, ${HOSTILE} chars) is rejected in under ${LIMIT_MS} ms`, () => {
    assert.equal(timed("extractAddress", () => extractAddress(value)), null);
    assert.equal(timed("isValidAddress", () => isValidAddress(value)), false);
  });
}

test("extractAddress: a header value over 2 KB has no address, 2 KB exactly still parses", () => {
  const ok = "a@x.test" + " ".repeat(2048 - "a@x.test".length);
  assert.equal(ok.length, 2048);
  assert.equal(extractAddress(ok), "a@x.test");
  assert.equal(extractAddress(ok + " "), null);
  assert.equal(extractAddress("a@x.test," + " ".repeat(3000)), null);
});

test("extractAddress: a 2 KB worst case of every shape still finishes fast and normal results hold", () => {
  for (const [, v] of ADDRESS_BOMBS) timed("2KB", () => extractAddress(v.slice(0, 2048)));
  assert.equal(extractAddress('"x" <a@x.test>'), "a@x.test");
  assert.equal(extractAddress('"a\\"b" (c) <a@x.test>'), "a@x.test");
});

test("subjects, senders and model text of any shape are linear", () => {
  for (const [name, v] of [
    ["spaces", " ".repeat(HOSTILE) + "x"],
    ["re: spaces", "re" + " ".repeat(HOSTILE)],
    ["re re re", fill("re ")],
    ["re: re: re:", fill("Re:")],
    ["newlines", fill("\n")],
    ["tabs and spaces", fill(" \t")],
  ] as const) {
    timed(`replySubject ${name}`, () => replySubject(v));
    timed(`flattenHeaderText ${name}`, () => flattenHeaderText(v));
    const p = timed(`prepare ${name}`, () => prepareEmailForModel({ subject: v, from: v, body: "b", snippet: "" }));
    assert.ok(Array.from(p.subject).length <= 300 && Array.from(p.sender).length <= 200);
    timed(`cleanModelText ${name}`, () => cleanModelText(v));
  }
  for (const [name, v] of [
    ["fences", fill("```\n")],
    ["tilde fences", fill("~~~\n")],
    ["space lines", fill("  \n")],
    ["subject lines", fill("Subject: x\n")],
    ["one long line", "a".repeat(HOSTILE)],
    ["emoji", fill("😀")],
    ["spaces", " ".repeat(HOSTILE)],
    ["spaces then x", " ".repeat(HOSTILE) + "x"],
  ] as const) {
    timed(`cleanModelText ${name}`, () => cleanModelText(v));
    timed(`stripInvisible ${name}`, () => stripInvisible(v));
    timed(`capForModel ${name}`, () => capForModel(v, 6000));
  }
});

test("replySubject and the model subject cap still count code points after the early cut", () => {
  const long = "😀".repeat(5000);
  assert.equal(Array.from(replySubject(long)).length, 300);
  assert.equal(Array.from(prepareEmailForModel({ subject: long, from: long, body: "", snippet: "" }).subject).length, 300);
  assert.equal(Array.from(prepareEmailForModel({ subject: long, from: long, body: "", snippet: "" }).sender).length, 200);
  assert.equal(replySubject("Re: " + "x".repeat(10_000)).length, 300);
  assert.equal(replySubject("RE: Re: Aw: hi"), "Re: hi");
});

// ---------- fix round 1: smaller items ----------

test("capForModel: cut decisions and emoji boundaries are right near and far from the cap", () => {
  assert.equal(capForModel("😀".repeat(5), 5), "😀".repeat(5), "exactly max code points is not cut");
  assert.equal(capForModel("😀".repeat(6), 5), "😀".repeat(5) + "\n[...truncated]");
  assert.equal(capForModel("a😀".repeat(3), 5), "a😀a😀a" + "\n[...truncated]");
  assert.equal(capForModel("😀".repeat(1_000_000), 6000), "😀".repeat(6000) + "\n[...truncated]");
  assert.equal(capForModel("x".repeat(11) + "😀", 11), "x".repeat(11) + "\n[...truncated]");
  assert.equal(capForModel("x".repeat(10) + "😀", 11), "x".repeat(10) + "😀");
});

test("prepareEmailForModel decodes entities in the snippet fallback", () => {
  const out = prepareEmailForModel({ subject: "s", from: "f", body: "", snippet: "It&#39;s &amp; more &lt;3 &quot;q&quot; &nbsp;x" });
  assert.equal(out.body, `It's & more <3 "q"  x`);
});

test("cleanModelText: ~~~ fences, whitespace-only lines count as blank, trailing spaces go", () => {
  assert.equal(cleanModelText("~~~\nHello\n~~~"), "Hello");
  assert.equal(cleanModelText("~~~text\nHello\n~~~\n"), "Hello");
  assert.equal(cleanModelText("a\n   \n \t \n\n\nb"), "a\n\nb");
  assert.equal(cleanModelText("a  \nb\t\n\nc "), "a\nb\n\nc");
  assert.equal(cleanModelText("  ```js\nx\n  ```"), "x");
  assert.equal(cleanModelText("Hi\n\n   \n   \n   \nBye"), "Hi\n\nBye");
});
