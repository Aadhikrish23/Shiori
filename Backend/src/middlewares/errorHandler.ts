import { Request, Response, NextFunction } from "express";

const CLIENT_MESSAGES: Record<number, string> = {
  400: "Malformed request",
  413: "Request too large",
};

// Body-parser (and similar) errors carry the right 4xx status: honour it, with a fixed message so no
// parser detail leaks. Anything else is a 500 that tells the client nothing.
export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (res.headersSent) return next(err);
  const status = Number(err?.status ?? err?.statusCode);
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: CLIENT_MESSAGES[status] ?? "Bad request" });
  }
  console.error(err?.message || err);
  res.status(500).json({ message: "Something went wrong" });
}
