import { flattenHeaderText, isValidAddress } from "../../utils/replyText";
import { NoReplyAddress } from "./types";

// Gmail's private detail: the RFC 2822 text of a plain reply draft. Pure; no I/O.

const CRLF = "\r\n";
const LINE_WIDTH = 76;
// base64 characters per RFC 2047 word. The word is `=?UTF-8?B?` + data + `?=` (12 characters more) and
// the first one follows "Subject: " (9), so 56 keeps every header line at most 77 (the brief's 63 would
// make the first line 84, over the 78 limit).
const WORD_DATA_MAX = 56;
const MESSAGE_ID = /^<[^<>\s]{1,200}>$/;

export const isValidMessageId = (id: string) => MESSAGE_ID.test(id) && /^[\x21-\x7E]+$/.test(id);

// Printable ASCII goes out as is; anything else becomes encoded words cut on code-point boundaries.
export function encodeSubject(subject: string): string {
  const flat = flattenHeaderText(subject);
  if (/^[\x20-\x7E]*$/.test(flat)) return flat;

  const words: string[] = [];
  let chunk = "";
  for (const cp of flat) {
    const next = chunk + cp;
    if (chunk && Buffer.from(next, "utf-8").toString("base64").length > WORD_DATA_MAX) {
      words.push(chunk);
      chunk = cp;
    } else {
      chunk = next;
    }
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf-8").toString("base64")}?=`).join(`${CRLF} `);
}

// Wraps whitespace-separated tokens so no line passes `width` (a token longer than that stays whole).
function fold(prefix: string, tokens: string[], width = LINE_WIDTH): string {
  const lines: string[] = [];
  let line = prefix;
  let first = true;
  for (const t of tokens) {
    if (!first && line.length + 1 + t.length > width) {
      lines.push(line);
      line = " " + t;
    } else {
      line += " " + t;
    }
    first = false;
  }
  lines.push(line);
  return lines.join(CRLF);
}

export function buildReplyMime(input: {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
}): string {
  if (!isValidAddress(input.to)) throw new NoReplyAddress();

  const headers = [`To: ${input.to}`, `Subject: ${encodeSubject(input.subject)}`];
  if (input.inReplyTo && isValidMessageId(input.inReplyTo)) {
    headers.push(`In-Reply-To: ${input.inReplyTo}`);
  }
  const refs = (input.references ?? []).filter(isValidMessageId);
  if (refs.length) headers.push(fold("References:", refs));
  headers.push(
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  );

  const text = input.body.replace(/\r\n|\r|\n/g, "\n").replace(/\n/g, CRLF);
  const b64 = Buffer.from(text, "utf-8").toString("base64");
  const wrapped = (b64.match(new RegExp(`.{1,${LINE_WIDTH}}`, "g")) ?? []).join(CRLF);

  return headers.join(CRLF) + CRLF + CRLF + wrapped;
}
