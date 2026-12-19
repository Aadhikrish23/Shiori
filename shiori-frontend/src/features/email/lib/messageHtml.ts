/**
 * Mail bodies are other people's HTML. The drawer shows them in an iframe with `sandbox=""` (no scripts, no forms, no
 * popups, no same-origin access: an opaque origin) and a Content-Security-Policy meta that allows nothing but inline
 * styles and data images. This file only builds that document; the attribute lives in EmailDrawer.
 */

const HTML_TAG = /<(html|body|div|table|tr|td|p|br|span|a|img|h[1-6]|ul|ol|li|style|center|font|section|article)\b/i;

/** A plain-text message must never be handed to the HTML parser: tags in it are words, not markup. */
export const looksLikeHtml = (body: string): boolean => HTML_TAG.test(body);

/**
 * Remote pictures are how senders learn that a message was opened, so they stay blocked until the reader asks.
 * Anything that fetches an image counts: img src, srcset (also on picture sources), video posters, image inputs,
 * CSS url() and the old background attribute.
 */
export const hasRemoteImages = (body: string): boolean =>
  /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(body) ||
  /\bsrcset\s*=\s*["']?\s*https?:/i.test(body) ||
  /<video\b[^>]*\bposter\s*=\s*["']?\s*https?:/i.test(body) ||
  /<input\b(?=[^>]*\btype\s*=\s*["']?image\b)[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(body) ||
  /url\(\s*["']?\s*https?:/i.test(body) ||
  /\bbackground\s*=\s*["']?\s*https?:/i.test(body);

/** Elements that can navigate the frame, load a document or post data. None of them has any use in a message body. */
const BLOCKED_ELEMENTS = "meta, base, link, iframe, frame, frameset, object, embed, applet, form, script, noscript";
const BLOCKED_TAG_START = /<(?=\/?(?:meta|base|link|iframe|frame|frameset|object|embed|applet|form|script|noscript)\b)/gi;

/**
 * Takes those elements out of the body. A regex strip alone is not enough: removing `<meta>` from
 * `<me<meta>ta http-equiv="refresh" ...>` leaves a live meta tag behind. So the body is parsed (DOMParser builds an
 * inert document: nothing runs, nothing loads), the elements are removed from the tree, the tree is written back, and
 * any tag start that still names one of them is defused by escaping its `<` until the text stops changing.
 */
export const stripActiveElements = (body: string): string => {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${body}`, "text/html");
  doc.querySelectorAll(BLOCKED_ELEMENTS).forEach((el) => el.remove());
  let out = doc.body.innerHTML;
  for (let previous = ""; previous !== out; ) {
    previous = out;
    out = out.replace(BLOCKED_TAG_START, "&lt;");
  }
  return out;
};

export const buildSrcDoc = (body: string, showImages: boolean): string => {
  // The policy below already refuses these (and the sandbox forbids scripts and forms); dropping them as well means a
  // body cannot even try to redirect the frame (meta refresh), rebase its links or pull in a style sheet.
  const cleaned = stripActiveElements(body);
  const csp = `default-src 'none'; img-src ${showImages ? "data: https:" : "data:"}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html{color-scheme:light}body{margin:0;padding:16px;background:#fff;color:#14171c;` +
    `font:14px/1.55 system-ui,"Segoe UI",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}` +
    `table{max-width:100%}pre{white-space:pre-wrap}</style></head><body>${cleaned}</body></html>`
  );
};
