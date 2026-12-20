import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TONES,
  capForModel,
  cleanModelText,
  isTone,
  prepareEmailForModel,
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
