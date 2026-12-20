import { Request, Response, NextFunction } from "express";
import { errorFields } from "../utils/logFields";
import { consoleLogger } from "../standalone/logger";

const CLIENT_MESSAGES: Record<number, string> = {
  400: "Malformed request",
  413: "Request too large",
};

// The `type` values body-parser puts on its errors. Only these keep their 4xx status: upstream client
// errors (axios from the AI service, gaxios from Google) carry a `status` too, and passing a 401 or 429
// from another service through would sign the user out or mislead the browser.
const BODY_PARSER_TYPES = new Set([
  "entity.parse.failed",
  "entity.too.large",
  "encoding.unsupported",
  "charset.unsupported",
  "request.aborted",
  "request.size.invalid",
  "stream.encoding.set",
  "parameters.too.many",
]);

// An error marked `hinaProblem === true` (ProblemError in module/contract.ts, or any object shaped like it) carries a 4xx
// status and a code chosen by the module, so it keeps both. This is how identity failures from createAuthenticated
// (401 unauthenticated, 403 workspace_mismatch) answer in standalone; inside Hina the host formats them as problem+json.
// The body is the shape Shiori's own 4xx use, plus the code. A 5xx is never passed through.
//
// A body-parser error keeps its 4xx status, with a fixed message so no parser detail leaks. Anything
// else is a 500 that tells the client nothing; the detail is only logged.
export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (res.headersSent) return next(err);
  const status = Number(err?.status ?? err?.statusCode);
  if (err?.hinaProblem === true && Number.isInteger(status) && status >= 400 && status < 500) {
    const message = [err.detail, err.title].find((t) => typeof t === "string" && t) ?? "Bad request";
    return res.status(status).json({ message, code: String(err.code) });
  }
  if (BODY_PARSER_TYPES.has(err?.type) && Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: CLIENT_MESSAGES[status] ?? "Bad request" });
  }
  // Name and code only: a Prisma, Google or AI message can carry query arguments, addresses or tokens.
  consoleLogger.error("request failed", errorFields(err));
  res.status(500).json({ message: "Something went wrong" });
}
