import axios from "axios";

// The reply assistant could not be reached or did not answer in time. The message is fixed on purpose:
// nothing the upstream said (and so nothing from the email) can travel inside it.
export class AiUnavailable extends Error {
  constructor() {
    super("The reply assistant is not available right now.");
    this.name = "AiUnavailable";
  }
}

// The assistant answered, but with nothing usable (empty, whitespace, or not text).
export class AiBadAnswer extends Error {
  constructor() {
    super("The reply assistant gave no usable answer.");
    this.name = "AiBadAnswer";
  }
}

// True when the caller itself gave up (browser closed or Cancel): nobody is waiting for an answer.
export const isCanceled = (err: unknown): boolean =>
  axios.isCancel(err) ||
  (err as { code?: string } | null)?.code === "ERR_CANCELED" ||
  (err as { name?: string } | null)?.name === "AbortError";
