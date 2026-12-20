// Pure text helpers for reply suggestions. No I/O, no provider names.

const SUBJECT_CAP = 300;
const ADDRESS_CAP = 254;

// R14: strip stacked reply prefixes (Re:, Aw:, Sv:, Antw:), then one "Re: ". Newlines never survive.
export function replySubject(original: string): string {
  const flat = String(original ?? "")
    .replace(/[\r\n\0]+/g, " ")
    .trim();
  const rest = flat.replace(/^(?:\s*(?:re|aw|sv|antw)\s*:)+/i, "").trim();
  const subject = rest ? `Re: ${rest}` : "Re:";
  return subject.slice(0, SUBJECT_CAP).trim();
}

// Strict bare address. ASCII only: it is written into a 7-bit header.
const ADDRESS = /^[^\s<>"@,;()[\]]+@[^\s<>"@,;()[\]]+\.[^\s<>"@,;()[\]]+$/;

export function isValidAddress(value: string): boolean {
  return value.length <= ADDRESS_CAP && /^[\x21-\x7E]+$/.test(value) && ADDRESS.test(value);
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

// First valid address of a From / Reply-To style value, as a bare address (no display name), or null.
export function extractAddress(headerValue: string): string | null {
  if (typeof headerValue !== "string" || !headerValue) return null;
  for (const entry of splitEntries(headerValue)) {
    // Outside quotes, an <angle> part is the address; otherwise the entry itself is.
    const withoutQuoted = entry.replace(/"(?:[^"\\]|\\.)*"/g, "");
    const angle = withoutQuoted.match(/<([^<>]*)>/);
    const candidate = (angle ? angle[1] : withoutQuoted.replace(/\([^)]*\)/g, "")).trim();
    if (isValidAddress(candidate)) return candidate;
  }
  return null;
}
