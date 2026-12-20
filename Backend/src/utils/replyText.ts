// Pure text helpers for reply suggestions. No I/O, no provider names.

const SUBJECT_CAP = 300;
const ADDRESS_CAP = 254;
const SUBJECT_INPUT_CAP = 4096;
// A From / Reply-To value longer than this is not a person writing; it has no address (and is never scanned).
const HEADER_VALUE_CAP = 2048;

// Characters that can end a line or smuggle a header in some parser: C0 and DEL (CR, LF, NUL, tab...),
// NEL (U+0085), LINE SEPARATOR (U+2028) and PARAGRAPH SEPARATOR (U+2029).
const LINE_BREAKERS = /[\x00-\x1F\x7F\u0085\u2028\u2029]+/g;

/** Header text from an incoming mail made safe for one header line: every line breaker becomes one space. */
export const flattenHeaderText = (value: string): string => String(value ?? "").replace(LINE_BREAKERS, " ");

// R14: strip stacked reply prefixes (Re:, Aw:, Sv:, Antw:), then one "Re: ". Newlines never survive.
// The cap counts code points, so an emoji at the boundary is kept whole or dropped, never split.
export function replySubject(original: string): string {
  // Only the start of a subject can matter (prefixes, then 300 code points): cut first so a hostile
  // megabyte of text never reaches a regex.
  const flat = flattenHeaderText(String(original ?? "").slice(0, SUBJECT_INPUT_CAP)).trim();
  const rest = flat.replace(/^(?:\s*(?:re|aw|sv|antw)\s*:)+/i, "").trim();
  const subject = rest ? `Re: ${rest}` : "Re:";
  return Array.from(subject).slice(0, SUBJECT_CAP).join("").trim();
}

// Strict bare address. ASCII only: it is written into a 7-bit header. No `:`, `\`, quotes, brackets, commas,
// whitespace; dots only between non-empty pieces (no leading, trailing or doubled dot in the local part or
// in a domain label); the domain has at least two labels.
const LOCAL_PART = /^[^\s<>"@,;:\\()[\].]+(?:\.[^\s<>"@,;:\\()[\].]+)*$/;
const DOMAIN_LABEL = /^[^\s<>"@,;:\\()[\].]+$/;

export function isValidAddress(value: string): boolean {
  if (typeof value !== "string" || value.length > ADDRESS_CAP || !/^[\x21-\x7E]+$/.test(value)) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!LOCAL_PART.test(local)) return false;
  const labels = domain.split(".");
  return labels.length >= 2 && labels.every((l) => DOMAIN_LABEL.test(l));
}

// RFC 5322 comments out of a header value: balanced parentheses (they nest, `\` escapes), and a parenthesis
// inside a "quoted string" is just text. Each comment becomes one space, so `a(c)b` never glues to `ab`.
// A comment that never closes swallows the rest of the value.
function stripComments(value: string): string {
  let out = "";
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (depth > 0) {
      if (ch === "\\") i++;
      else if (ch === "(") depth++;
      else if (ch === ")" && --depth === 0) out += " ";
      continue;
    }
    if (quoted) {
      out += ch;
      if (ch === "\\" && i + 1 < value.length) out += value[++i];
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    if (ch === "(") depth = 1;
    else out += ch;
  }
  return out;
}

// Splits a header value on commas that are outside "quotes" and <angle brackets>.
function splitEntries(value: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quoted) {
      cur += ch;
      if (ch === "\\" && i + 1 < value.length) cur += value[++i];
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "<") angle = true;
    else if (ch === ">") angle = false;
    if (ch === "," && !angle) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// Replaces each "quoted string" (with `\` escapes) by one space, in a single pass. Null when a quote never
// closes: that entry is malformed.
function stripQuoted(entry: string): string | null {
  let out = "";
  let i = 0;
  while (i < entry.length) {
    const ch = entry[i];
    if (ch !== '"') {
      out += ch;
      i++;
      continue;
    }
    i++;
    for (;;) {
      if (i >= entry.length) return null;
      if (entry[i] === "\\") i += 2;
      else if (entry[i] === '"') break;
      else i++;
    }
    i++;
    out += " ";
  }
  return out;
}

// First valid address of a From / Reply-To style value, as a bare address (no display name), or null.
// Comments go first; then, per entry, quoted strings are display text and the LAST <angle> group is the
// address. Group syntax (`Name: a@x, b@y;`) is rejected from its first entry on, and so is an entry with a
// quote that never closes. Every step is one linear pass over a value of at most 2 KB.
export function extractAddress(headerValue: string): string | null {
  if (typeof headerValue !== "string" || !headerValue || headerValue.length > HEADER_VALUE_CAP) return null;
  for (const entry of splitEntries(stripComments(headerValue))) {
    const withoutQuoted = stripQuoted(entry);
    if (withoutQuoted === null) continue; // an unterminated quote is malformed
    const outsideAngles = withoutQuoted.replace(/<[^<>]*>/g, " ");
    if (/[:;]/.test(outsideAngles)) return null; // group syntax: nothing from here on is a plain recipient
    const angles = [...withoutQuoted.matchAll(/<([^<>]*)>/g)];
    const candidate = (angles.length ? angles[angles.length - 1][1] : withoutQuoted).trim();
    if (isValidAddress(candidate)) return candidate;
  }
  return null;
}

// ---------- text for and from the model (R5, R8b, R9) ----------

export const TONES = ["neutral", "friendly", "formal", "brief"] as const;
export type Tone = (typeof TONES)[number];

export const isTone = (v: unknown): v is Tone => typeof v === "string" && (TONES as readonly string[]).includes(v);

const TRUNCATED = "\n[...truncated]";
const HTML_INPUT_CAP = 400_000; // a pathological body is cut before any scan
// A "<" whose ">" is further away is text, not a tag. Long enough for a data: URI or a tracking href. Not what keeps
// the scan linear: the next ">" is remembered, so a failed search is never repeated.
const TAG_LOOKAHEAD = 100_000;
const MODEL_REPLY_INPUT_CAP = 100_000;
const MODEL_SUBJECT_CAP = 300;
const MODEL_SENDER_CAP = 200;
const MODEL_BODY_CAP = 6000;
const MODEL_REPLY_CAP = 4000;

// The first `max` code points of `s`, and whether anything was left out. Only the first max*2+2 UTF-16 units
// are turned into code points (max points never take more than 2*max units), so a huge string costs little;
// more than max*2+2 units always holds more than max points.
function headByCodePoints(s: string, max: number): { text: string; cut: boolean } {
  if (s.length <= max) return { text: s, cut: false };
  const cps = Array.from(s.length > max * 2 + 2 ? s.slice(0, max * 2 + 2) : s);
  return cps.length <= max ? { text: s, cut: false } : { text: cps.slice(0, max).join(""), cut: true };
}

const cutCodePoints = (s: string, max: number) => headByCodePoints(s, max).text;

// Zero-width, bidi and tag characters (R8b) and the C0/C1 control characters except tab and newline.
// Line endings are normalised to LF (U+2028/U+2029 count as line endings).
const INVISIBLE =
  /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]|[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/gu;

export function stripInvisible(s: string): string {
  return String(s ?? "")
    .replace(/\r\n|\r|\u2028|\u2029/g, "\n")
    .replace(INVISIBLE, "");
}

// Cuts to `max` characters (by code point) and, when something was cut, marks it.
export function capForModel(s: string, max: number): string {
  const head = headByCodePoints(s, max);
  return head.cut ? head.text + TRUNCATED : head.text;
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  // One pass, so "&amp;lt;" becomes "&lt;" and not "<". Names are at most 10 letters: a long run of
  // letters after an & is not scanned to its end.
  return s.replace(/&(?:([a-zA-Z]{1,10})|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g, (whole, name, dec, hex) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const cp = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
    if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return whole;
    return String.fromCodePoint(cp);
  });
}

const BLOCK_TAGS = new Set(["p", "div", "tr", "li", "ul", "ol", "table", "blockquote", "section", "article", "header", "footer", "h1", "h2", "h3", "h4", "h5", "h6"]);
const DROPPED_BLOCKS = new Set(["style", "script", "head"]);
const DROPPED_CLOSE: Record<string, RegExp> = {
  style: /<\/style(?![a-zA-Z0-9])/gi,
  script: /<\/script(?![a-zA-Z0-9])/gi,
  head: /<\/head(?![a-zA-Z0-9])/gi,
};
const isLetterCode = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isLetterCode(c) || (c >= 48 && c <= 57);

// One left-to-right pass: tags become spaces (or newlines at <br> and block ends), <style>/<script>/<head>
// blocks and comments are dropped, and a "<" that does not start a tag closed within TAG_LOOKAHEAD
// characters stays as text. Nothing is rescanned: the next ">" is remembered, and a dropped block's end is
// searched once. A never-closed comment or dropped block ends the text.
function stripTags(s: string): string {
  const out: string[] = [];
  let textFrom = 0;
  let i = 0;
  let gt = -2; // index of the next ">" at or after i; -1 none left; -2 not looked up yet
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt === -1) break;
    i = lt;
    // A tag starts "<", an optional "/", then a letter (or "!" for <!doctype>).
    const next = s.charCodeAt(s[i + 1] === "/" ? i + 2 : i + 1);
    if (!isLetterCode(next) && next !== 33 /* ! */) {
      i++;
      continue;
    }
    if (s.startsWith("<!--", i)) {
      out.push(s.slice(textFrom, i), " ");
      const end = s.indexOf("-->", i + 4);
      if (end === -1) return out.join("");
      i = textFrom = end + 3;
      continue;
    }
    if (gt !== -1 && gt < i) gt = s.indexOf(">", i);
    if (gt === -1 || gt - i > TAG_LOOKAHEAD) {
      i++; // not a tag: a literal "<"
      continue;
    }
    const closing = s[i + 1] === "/";
    let end = i + (closing ? 2 : 1);
    const nameFrom = end;
    while (end < gt && isNameChar(s.charCodeAt(end))) end++;
    const name = end > nameFrom && isLetterCode(s.charCodeAt(nameFrom)) ? s.slice(nameFrom, end).toLowerCase() : "";
    out.push(s.slice(textFrom, i));
    i = gt + 1;
    if (!closing && DROPPED_BLOCKS.has(name)) {
      // The closing tag: a literal, case-insensitive search from here, then its ">".
      const close = DROPPED_CLOSE[name];
      close.lastIndex = i;
      const found = close.exec(s);
      out.push(" ");
      const closeGt = found ? s.indexOf(">", found.index) : -1;
      if (closeGt === -1) return out.join("");
      i = closeGt + 1;
    } else if (name === "br" && !closing) {
      out.push("\n");
    } else if (closing && BLOCK_TAGS.has(name)) {
      out.push("\n");
    } else {
      out.push(" ");
    }
    textFrom = i;
    if (gt < i) gt = -2;
  }
  out.push(s.slice(textFrom));
  return out.join("");
}

// HTML to text for the model. Text without anything tag-like passes through unchanged. Only <style>,
// <script> and <head> blocks (and comments) are dropped: text hidden by CSS still reaches the model.
// The input is cut to 400 KB first, and every step is linear, so a hostile body cannot hold the process.
export function toPlainText(html: string): string {
  const input = String(html ?? "");
  if (!/<[a-zA-Z!/]/.test(input)) return input;
  const s = input.length > HTML_INPUT_CAP ? input.slice(0, HTML_INPUT_CAP) : input;
  return decodeEntities(stripTags(s))
    .replace(/[ \t\f\v\u00A0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Whitespace runs (and so line breaks) in a subject or sender become one space.
const oneLine = (s: string) => stripInvisible(s).replace(/\s+/g, " ").trim();

// R5: what the AI service is given about one email. Subject 300, sender 200, body 6000 characters of plain
// text plus a marker; the snippet (entities decoded, as Gmail escapes it) stands in when the body has no text.
export function prepareEmailForModel(m: { subject: string; from: string; body: string; snippet: string }): {
  subject: string;
  sender: string;
  body: string;
} {
  // Cut first: whatever scans the text (HTML or not) never sees more than 400 KB, whatever the mail holds.
  const body = String(m.body ?? "").slice(0, HTML_INPUT_CAP);
  const snippet = String(m.snippet ?? "").slice(0, HTML_INPUT_CAP);
  const text = stripInvisible(toPlainText(body)).trim() || stripInvisible(decodeEntities(snippet)).trim();
  return {
    subject: cutCodePoints(oneLine(String(m.subject ?? "").slice(0, SUBJECT_INPUT_CAP)), MODEL_SUBJECT_CAP),
    sender: cutCodePoints(oneLine(String(m.from ?? "").slice(0, SUBJECT_INPUT_CAP)), MODEL_SENDER_CAP),
    body: capForModel(text, MODEL_BODY_CAP),
  };
}

const FENCE_LINE = /^[ \t]*(?:```|~~~)/;

// R9: the model's answer as plain reply text. Never markup, never longer than 4000 characters.
// Fence lines go, a whitespace-only line is blank, trailing spaces go, 3+ newlines become 2 (as in
// AI-Services' clean_reply_text). Line by line, so no step rescans.
export function cleanModelText(s: string): string {
  const lines = stripInvisible(String(s ?? "").slice(0, MODEL_REPLY_INPUT_CAP))
    .split("\n")
    .map((line) => (FENCE_LINE.test(line) ? "" : line.trimEnd()));
  const text = lines
    .join("\n")
    .trim()
    .replace(/^subject[ \t]*:[^\n]*(?:\n|$)/i, "")
    .trim()
    .replace(/\n{3,}/g, "\n\n");
  return cutCodePoints(text, MODEL_REPLY_CAP).trim();
}
