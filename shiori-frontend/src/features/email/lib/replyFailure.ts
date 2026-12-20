import axios from "axios";

export type ReplyStep = "suggest" | "save";

export type ReplyFailureKind =
  | "unavailable"
  | "bad_answer"
  | "rate_limited"
  | "reconnect"
  | "gone"
  | "no_address"
  | "cannot_draft"
  | "other";

export type ReplyFailure = { step: ReplyStep; kind: ReplyFailureKind };

/**
 * What went wrong with a reply request, in the few ways the screen words differently (statuses and codes of the
 * phase 3 API contract). A request the person canceled is not a failure: it comes back as "canceled" so the caller
 * stays quiet. A 422 is told apart by its `code` only.
 */
export const toReplyFailure = (err: unknown, step: ReplyStep): ReplyFailure | "canceled" => {
  if (axios.isCancel(err) || (axios.isAxiosError(err) && err.code === "ERR_CANCELED")) return "canceled";
  if (err instanceof DOMException && err.name === "AbortError") return "canceled";
  if (!axios.isAxiosError(err) || !err.response) return { step, kind: "other" };
  const { status, data } = err.response;
  const code = typeof (data as { code?: unknown } | null)?.code === "string" ? (data as { code: string }).code : undefined;
  const kind = ((): ReplyFailureKind => {
    switch (status) {
      case 503:
        return "unavailable";
      case 502:
        return "bad_answer";
      case 429:
        return "rate_limited";
      case 409:
        return "reconnect";
      case 404:
        return "gone";
      case 422:
        return code === "no_reply_address" ? "no_address" : code === "draft_not_supported" ? "cannot_draft" : "other";
      default:
        return "other";
    }
  })();
  return { step, kind };
};
