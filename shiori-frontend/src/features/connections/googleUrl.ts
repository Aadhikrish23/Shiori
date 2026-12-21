/** The only place a connect or reconnect may send the browser: Google's own consent screen over https. Anything else is refused (null). */
export const googleConsentUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "accounts.google.com" ? url.toString() : null;
  } catch {
    return null;
  }
};
