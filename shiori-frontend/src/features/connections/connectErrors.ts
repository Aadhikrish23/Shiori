/**
 * What the Google connect callback sends back as `/settings?error=<code>` (Backend connectionService.ConnectError, plus
 * `google_failed` for an unexpected failure). Each message says what happened and what to do next.
 */
export interface ConnectMessage {
  title: string;
  next: string;
}

// A Map, so a code like "constructor" or "__proto__" in the address can never find an inherited property.
const messages = new Map<string, ConnectMessage>(Object.entries({
  already_connected: {
    title: "That mailbox is already connected",
    next: "A Gmail address can belong to one Shiori account only. Connect a different address, or remove it from the account that has it first.",
  },
  address_mismatch: {
    title: "That is a different address",
    next: "Sign in to Google with the same address as the mailbox you are reconnecting. To use another address, add it as a new mailbox.",
  },
  email_unverified: {
    title: "Google has not verified that address",
    next: "Verify the address with Google, then add the mailbox again.",
  },
  state: {
    title: "That attempt expired",
    next: "Connecting has to finish within ten minutes in the same browser. Start again with Add Gmail mailbox.",
  },
  google_failed: {
    title: "Google did not finish connecting the mailbox",
    next: "Try again. If it keeps failing, check your connection and reload the page.",
  },
  no_refresh_token: {
    title: "Google did not grant lasting access",
    next: "Remove Shiori under third-party access in your Google account permissions, then add the mailbox again.",
  },
  missing_scope: {
    title: "Mail access was not granted",
    next: "Shiori needs permission to read and organize this mailbox. Add it again and allow access on Google's screen.",
  },
  not_found: {
    title: "That mailbox is no longer connected",
    next: "It was removed before Google finished. Add it again if you still want it.",
  },
}));

const fallback: ConnectMessage = {
  title: "The connection did not finish",
  next: "Nothing was changed. Try Add Gmail mailbox again.",
};

export const connectMessage = (code: string): ConnectMessage => messages.get(code) ?? fallback;

/** Whether `code` is one of the codes above (the backend's ConnectError values and `google_failed`). */
export const isConnectCode = (code: unknown): code is string => typeof code === "string" && messages.has(code);

/**
 * What Google's own `error` parameter on the way back means in the codes above. Declining on its consent screen
 * (`access_denied`) is "mail access was not granted"; anything else Google reports is a failed attempt.
 */
export const googleErrorCode = (error: string): string => (error === "access_denied" ? "missing_scope" : "google_failed");
