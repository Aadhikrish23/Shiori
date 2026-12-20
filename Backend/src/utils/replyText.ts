// Pure text helpers for reply suggestions. No I/O, no provider names.

const SUBJECT_CAP = 300;
const ADDRESS_CAP = 254;

// Characters that can end a line or smuggle a header in some parser: C0 and DEL (CR, LF, NUL, tab...),
// NEL (U+0085), LINE SEPARATOR (U+2028) and PARAGRAPH SEPARATOR (U+2029).
const LINE_BREAKERS = /[\x00-\x1F\x7F\u0085\u2028\u2029]+/g;

/** Header text from an incoming mail made safe for one header line: every line breaker becomes one space. */
export const flattenHeaderText = (value: string): string => String(value ?? "").replace(LINE_BREAKERS, " ");

// R14: strip stacked reply prefixes (Re:, Aw:, Sv:, Antw:), then one "Re: ". Newlines never survive.
// The cap counts code points, so an emoji at the boundary is kept whole or dropped, never split.
export function replySubject(original: string): string {
  const flat = flattenHeaderText(original).trim();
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

const QUOTED = /"(?:[^"\\]|\\.)*"/g;

// First valid address of a From / Reply-To style value, as a bare address (no display name), or null.
// Comments go first; then, per entry, quoted strings are display text and the LAST <angle> group is the
// address. Group syntax (`Name: a@x, b@y;`) is rejected from its first entry on, and so is an entry with a
// quote that never closes.
export function extractAddress(headerValue: string): string | null {
  if (typeof headerValue !== "string" || !headerValue) return null;
  for (const entry of splitEntries(stripComments(headerValue))) {
    const withoutQuoted = entry.replace(QUOTED, " ");
    if (withoutQuoted.includes('"')) continue; // an unterminated quote is malformed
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
const HTML_INPUT_CAP = 2_000_000; // bounds the regex work on a pathological body
const MODEL_SUBJECT_CAP = 300;
const MODEL_SENDER_CAP = 200;
const MODEL_BODY_CAP = 6000;
const MODEL_REPLY_CAP = 4000;

const cutCodePoints = (s: string, max: number) => (s.length <= max ? s : Array.from(s).slice(0, max).join(""));

// Zero-width, bidi and tag characters (R8b) and the C0/C1 control characters except tab and newline.
// Line endings are normalised to LF (U+2028/U+2029 count as line endings).
const INVISIBLE =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]|[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/gu;

export function stripInvisible(s: string): string {
  return String(s ?? "")
    .replace(/\r\n|\r|\u2028|\u2029/g, "\n")
    .replace(INVISIBLE, "");
}

// Cuts to `max` characters (by code point) and, when something was cut, marks it.
export function capForModel(s: string, max: number): string {
  if (s.length <= max) return s;
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, max).join("") + TRUNCATED;
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  // One pass, so "&amp;lt;" becomes "&lt;" and not "<".
  return s.replace(/&(?:([a-z]+)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g, (whole, name, dec, hex) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const cp = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
    if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return whole;
    return String.fromCodePoint(cp);
  });
}

const BLOCK_END = /<\/(?:p|div|tr|li|ul|ol|table|blockquote|section|article|header|footer|h[1-6])\s*>/gi;

// HTML to text for the model. Text without anything tag-like passes through unchanged. Only <style>,
// <script> and <head> blocks (and comments) are dropped: text hidden by CSS still reaches the model.
export function toPlainText(html: string): string {
  const input = String(html ?? "");
  if (!/<[a-zA-Z!/]/.test(input)) return input;
  let s = input.length > HTML_INPUT_CAP ? input.slice(0, HTML_INPUT_CAP) : input;
  s = s
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:style|script|head)\b[^>]*>[\s\S]*$/gi, " ") // never closed: the rest is not prose
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(BLOCK_END, "\n")
    .replace(/<\/?[a-zA-Z!][^>]*>/g, " ");
  return decodeEntities(s)
    .replace(/[ \t\f\v\u00A0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const oneLine = (s: string) => stripInvisible(s).replace(/\s*\n\s*/g, " ").trim();

// R5: what the AI service is given about one email. Subject 300, sender 200, body 6000 characters of plain
// text plus a marker; the snippet stands in when the body has no text.
export function prepareEmailForModel(m: { subject: string; from: string; body: string; snippet: string }): {
  subject: string;
  sender: string;
  body: string;
} {
  const text = stripInvisible(toPlainText(m.body)).trim() || stripInvisible(String(m.snippet ?? "")).trim();
  return {
    subject: cutCodePoints(oneLine(String(m.subject ?? "")), MODEL_SUBJECT_CAP),
    sender: cutCodePoints(oneLine(String(m.from ?? "")), MODEL_SENDER_CAP),
    body: capForModel(text, MODEL_BODY_CAP),
  };
}

// R9: the model's answer as plain reply text. Never markup, never longer than 4000 characters.
export function cleanModelText(s: string): string {
  const text = stripInvisible(String(s ?? ""))
    .replace(/^[ \t]*```[^\n]*$/gm, "")
    .trim()
    .replace(/^subject[ \t]*:[^\n]*(?:\n|$)/i, "")
    .trim()
    .replace(/\n{3,}/g, "\n\n");
  return cutCodePoints(text, MODEL_REPLY_CAP).trim();
}
