/**
 * Mail bodies are other people's HTML. The drawer shows them in an iframe with `sandbox=""` (no scripts, no forms, no
 * popups, no same-origin access: an opaque origin) and a Content-Security-Policy meta that allows nothing but inline
 * styles and data images. This file only builds that document; the attribute lives in EmailDrawer.
 */

const HTML_TAG = /<(html|body|div|table|tr|td|p|br|span|a|img|h[1-6]|ul|ol|li|style|center|font|section|article)\b/i;

/** A plain-text message must never be handed to the HTML parser: tags in it are words, not markup. */
export const looksLikeHtml = (body: string): boolean => HTML_TAG.test(body);

/** `https://host`, `http://host` or a protocol-relative `//host`: a URL that leaves the message. */
const REMOTE_URL = String.raw`\s*(?:https?:)?\/\/`;

/** Every candidate of a srcset is a URL (the first token of each comma-separated entry), so any one of them can be remote. */
const SRCSET_VALUE = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const hasRemoteSrcset = (body: string): boolean => {
  for (const m of body.matchAll(SRCSET_VALUE)) {
    const value = m[1] ?? m[2] ?? m[3] ?? "";
    if (value.split(",").some((candidate) => new RegExp(`^${REMOTE_URL}`, "i").test(candidate))) return true;
  }
  return false;
};

/**
 * Remote pictures are how senders learn that a message was opened, so they stay blocked until the reader asks.
 * Anything that fetches an image counts: img src, srcset (any candidate, also on picture sources), video posters,
 * image inputs, CSS url() and the old background attribute; `https://host` and protocol-relative `//host` alike.
 */
export const hasRemoteImages = (body: string): boolean =>
  new RegExp(String.raw`<img\b[^>]*\bsrc\s*=\s*["']?${REMOTE_URL}`, "i").test(body) ||
  hasRemoteSrcset(body) ||
  new RegExp(String.raw`<video\b[^>]*\bposter\s*=\s*["']?${REMOTE_URL}`, "i").test(body) ||
  new RegExp(String.raw`<input\b(?=[^>]*\btype\s*=\s*["']?image\b)[^>]*\bsrc\s*=\s*["']?${REMOTE_URL}`, "i").test(body) ||
  new RegExp(String.raw`url\(\s*["']?${REMOTE_URL}`, "i").test(body) ||
  new RegExp(String.raw`\bbackground\s*=\s*["']?${REMOTE_URL}`, "i").test(body);

/**
 * Elements that can navigate the frame, load a document or post data, hide markup from the checks (`template` content is
 * not part of the tree that is walked), or put an attribute back after it was stripped: the SVG animation elements
 * (`<set attributeName="href" to="...">`, `animate`, `animateTransform`, `animateMotion`) can add an `href` to an `<a>` at
 * run time, which is exactly what stripping `href` was for. None of them has any use in a message body.
 */
const BLOCKED_ELEMENTS =
  "meta, base, link, iframe, frame, frameset, object, embed, applet, form, script, noscript, template, set, animate, animateTransform, animateMotion, animateColor";
const BLOCKED_TAG_START =
  /<(?=\/?(?:meta|base|link|iframe|frame|frameset|object|embed|applet|form|script|noscript|template|set|animate|animateTransform|animateMotion|animateColor)\b)/gi;

/** One cleaning pass: parse (inertly), remove, neutralise, serialise, defuse. */
const cleanOnce = (html: string): string => {
  const doc = parse(html);
  doc.querySelectorAll(BLOCKED_ELEMENTS).forEach((el) => el.remove());
  neutraliseLinks(doc);
  stripNavigationAndHandlers(doc);
  let out = doc.body.innerHTML;
  for (let previous = ""; previous !== out; ) {
    previous = out;
    out = out.replace(BLOCKED_TAG_START, "&lt;");
  }
  return out;
};

const MAX_PASSES = 6;

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Takes active elements out of the body. A regex strip alone is not enough: removing `<meta>` from
 * `<me<meta>ta http-equiv="refresh" ...>` leaves a live meta tag behind. So the body is parsed (DOMParser builds an
 * inert document: nothing runs, nothing loads), the elements are removed from the tree, the tree is written back, and
 * any tag start that still names one of them is defused by escaping its `<` until the text stops changing.
 *
 * The result is then parsed AGAIN by the iframe, and a serialise-then-parse round trip is not always the identity
 * (mutation XSS: `<math><mtext><table><mglyph><style>...`, `<svg><style>`, `<noscript>`, `<template>`). So the cleaner
 * runs on its own output until a pass changes nothing: the text the frame parses is then exactly the tree that was
 * checked. If that does not settle within a few passes the message is shown as plain text, never as markup. (`clean` is
 * a seam for the spec that exercises that fallback: no real markup is known that cannot settle.)
 */
export const stripActiveElements = (body: string, clean: (html: string) => string = cleanOnce): string => {
  let out = clean(body);
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = clean(out);
    if (next === out) return out;
    out = next;
  }
  return `<pre>${escapeText(body)}</pre>`;
};

const parse = (body: string) => new DOMParser().parseFromString(`<!doctype html><body>${body}`, "text/html");

/**
 * The frame is sandboxed without `allow-top-navigation`, but a sandboxed frame can still navigate ITSELF: a click on
 * `<a href="https://sender.example/">` replaces the message with the sender's page (and tells the sender it was read).
 * So links lose the attributes that navigate (`href`, `xlink:href`, `target`, `ping`); the address moves to `data-href`
 * and into `title`, so hovering still shows where a link claims to go. Following it is "Open in Gmail".
 */
const neutraliseLinks = (doc: Document) => {
  doc.querySelectorAll("a, area").forEach((el) => {
    const href = el.getAttribute("href") ?? el.getAttribute("xlink:href");
    if (href !== null) {
      el.setAttribute("data-href", href);
      if (!el.hasAttribute("title")) el.setAttribute("title", href.length > 300 ? `${href.slice(0, 300)}…` : href);
    }
    el.removeAttribute("target");
    el.removeAttribute("ping");
  });
};

/**
 * `href` and `xlink:href` are removed from EVERY element, not only links: SVG (`<use>`, `<image>`, `<a>`) and MathML
 * (`<math href>`) elements carry them too. Inline event handlers (`on*`) go as well: the sandbox already refuses scripts,
 * but a handler that survives a mutation would be the first thing to run if that ever changed.
 */
const stripNavigationAndHandlers = (doc: Document) => {
  for (const el of doc.body.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name === "href" || name.endsWith(":href") || name.startsWith("on")) el.removeAttribute(attr.name);
    }
  }
};

/**
 * A colour from the old `bgcolor` / `text` attributes: `#rgb`, `#rrggbb`, hash-less `rrggbb` (what old HTML senders write),
 * or a colour name the browser knows (CSS.supports says so; `bogus` is not one and is dropped).
 */
const oldColor = (value: string | null | undefined): string | null => {
  const v = value?.trim();
  if (!v) return null;
  if (/^[0-9a-f]{6}$/i.test(v)) return `#${v}`;
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  return /^[a-z]{3,24}$/i.test(v) && CSS.supports("color", v) ? v : null;
};

/** The CSS a message's own `<body style>` may keep: looks only, never layout of the frame or anything that loads. */
const KEPT_PROPERTIES = new Set([
  "background",
  "background-color",
  "color",
  "font",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
]);
/** Words and characters that could load something or hide something: url(), expression(), @import, escapes, images, variables. */
const UNSAFE_VALUE = /url|expression|import|image|src\(|attr\(|var\(|env\(|behavior|binding|[\\<>@;{}]/i;
const SAFE_VALUE_CHARS = /^[\w\s#%.,'"()+\-/]*$/;

/**
 * The look of the message's own `<body>` (newsletters set their background there), reduced to inline CSS that is safe
 * to put on the frame's body: `bgcolor` and `text` become colours, `style` keeps only the properties above with values
 * that cannot fetch anything. Anything else on the tag (class, id, on* handlers) is dropped.
 */
export const bodyStyle = (body: string): string => {
  const source = parse(body).body;
  const declarations: string[] = [];
  const bgcolor = oldColor(source.getAttribute("bgcolor"));
  if (bgcolor) declarations.push(`background-color:${bgcolor}`);
  const text = oldColor(source.getAttribute("text"));
  if (text) declarations.push(`color:${text}`);
  // `source.style` is the browser's own parse of the attribute, so a value is one value (no smuggled second declaration).
  const style = source.style;
  for (let i = 0; i < style.length; i++) {
    const property = style.item(i);
    const value = style.getPropertyValue(property).trim();
    if (!KEPT_PROPERTIES.has(property) || !value || !SAFE_VALUE_CHARS.test(value) || UNSAFE_VALUE.test(value)) continue;
    declarations.push(`${property}:${value}`);
  }
  return declarations.join(";");
};

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const buildSrcDoc = (body: string, showImages: boolean): string => {
  // The policy below already refuses these (and the sandbox forbids scripts and forms); dropping them as well means a
  // body cannot even try to redirect the frame (meta refresh), rebase its links or pull in a style sheet.
  const cleaned = stripActiveElements(body);
  const look = bodyStyle(body);
  const csp = `default-src 'none'; img-src ${showImages ? "data: https:" : "data:"}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html{color-scheme:light}body{margin:0;padding:16px;background:#fff;color:#14171c;` +
    `font:14px/1.55 system-ui,"Segoe UI",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}` +
    `table{max-width:100%}pre{white-space:pre-wrap}a[data-href]{color:#0b6b62;text-decoration:underline;cursor:default}</style></head>` +
    `<body${look ? ` style="${escapeAttribute(look)}"` : ""}>${cleaned}</body></html>`
  );
};
