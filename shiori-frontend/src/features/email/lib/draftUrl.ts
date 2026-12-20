/**
 * The link to a saved draft comes from the backend, which got it from the mail provider. It is only ever followed when
 * it points at Gmail itself: https, host `mail.google.com`, no embedded login and no odd port. Anything else is dropped,
 * so a wrong or hostile value can never become a clickable `javascript:` or look-alike link.
 */
export const safeDraftUrl = (url: string | null | undefined): string | null => {
  if (typeof url !== "string" || url.trim() === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "mail.google.com") return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  return parsed.href;
};
