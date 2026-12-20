import { Request, Response, NextFunction } from "express";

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
  if (BODY_PARSER_TYPES.has(err?.type) && Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: CLIENT_MESSAGES[status] ?? "Bad request" });
  }
  console.error(err?.message || err);
  res.status(500).json({ message: "Something went wrong" });
}
