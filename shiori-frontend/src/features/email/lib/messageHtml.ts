/**
 * Mail bodies are other people's HTML. The drawer shows them in an iframe with `sandbox=""` (no scripts, no forms, no
 * popups, no same-origin access: an opaque origin) and a Content-Security-Policy meta that allows nothing but inline
 * styles and data images. This file only builds that document; the attribute lives in EmailDrawer.
 */

const HTML_TAG = /<(html|body|div|table|tr|td|p|br|span|a|img|h[1-6]|ul|ol|li|style|center|font|section|article)\b/i;

/** A plain-text message must never be handed to the HTML parser: tags in it are words, not markup. */
export const looksLikeHtml = (body: string): boolean => HTML_TAG.test(body);

/** Remote pictures are how senders learn that a message was opened, so they stay blocked until the reader asks. */
export const hasRemoteImages = (body: string): boolean =>
  /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i.test(body) || /url\(\s*["']?\s*https?:/i.test(body) || /\bbackground\s*=\s*["']?\s*https?:/i.test(body);

export const buildSrcDoc = (body: string, showImages: boolean): string => {
  // The policy below already refuses all of these; dropping them as well means a body cannot even try to
  // redirect the frame (meta refresh), rebase its links or pull in a style sheet.
  const cleaned = body.replace(/<meta\b[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "").replace(/<link\b[^>]*>/gi, "");
  const csp = `default-src 'none'; img-src ${showImages ? "data: https:" : "data:"}; style-src 'unsafe-inline'`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html{color-scheme:light}body{margin:0;padding:16px;background:#fff;color:#14171c;` +
    `font:14px/1.55 system-ui,"Segoe UI",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}` +
    `table{max-width:100%}pre{white-space:pre-wrap}</style></head><body>${cleaned}</body></html>`
  );
};
