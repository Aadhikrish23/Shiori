import axios from "axios";

/** What the auth screens need to know about a failed call. `kind` is the decision; `message` is the server's wording. */
export type AuthFailure =
  | { kind: "invalid"; message: string } //      401: wrong email or password (same for an unknown email)
  | { kind: "unverified"; message: string } //   403 with code "unverified": right password, link not clicked
  | { kind: "rate-limited"; message: string } // 429
  | { kind: "bad-input"; message: string } //    400: the server's own sentence (bad email, short password)
  | { kind: "network"; message: string } //      no answer at all
  | { kind: "other"; message: string };

export const NETWORK_MESSAGE = "Could not reach Shiori. Check your connection.";
export const RATE_LIMIT_MESSAGE = "Too many attempts. Try again in a few minutes.";
export const INVALID_MESSAGE = "Incorrect email or password.";
const OTHER_MESSAGE = "Something went wrong on our side. Try again in a moment.";

export const toAuthFailure = (err: unknown): AuthFailure => {
  if (!axios.isAxiosError(err)) return { kind: "other", message: OTHER_MESSAGE };
  const res = err.response;
  if (!res) return { kind: "network", message: NETWORK_MESSAGE };
  const data = (res.data ?? {}) as { message?: unknown; code?: unknown };
  const serverMessage = typeof data.message === "string" ? data.message : "";
  if (res.status === 429) return { kind: "rate-limited", message: RATE_LIMIT_MESSAGE };
  if (res.status === 401) return { kind: "invalid", message: INVALID_MESSAGE };
  if (res.status === 403 && data.code === "unverified") {
    return { kind: "unverified", message: serverMessage || "Confirm your email first. Check your inbox for the link." };
  }
  if (res.status === 400 && serverMessage) return { kind: "bad-input", message: serverMessage };
  return { kind: "other", message: OTHER_MESSAGE };
};
