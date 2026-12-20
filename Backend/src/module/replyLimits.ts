import type { RequestHandler } from "express";
import type { AuthRequest } from "../types/express";
import { runtime } from "./runtime";

// Per-account limits of the two reply routes (POST /api/email/:connectionId/:id/suggest-reply and /reply-draft), the same in
// Hina and standalone: 20 suggestions and 60 draft saves per 10 minutes, counted per person inside their workspace
// (`workspaceId/userId` of the account the module itself authenticated), in memory, on the module's clock. A request over the
// limit gets the 429 below before the route looks at anything else.
export const SUGGEST_ROUTE_LIMIT = 20;
export const DRAFT_ROUTE_LIMIT = 60;
export const REPLY_ROUTE_WINDOW_MS = 10 * 60 * 1000;

export const RATE_LIMITED_BODY = { message: "Too many reply requests. Try again in a few minutes.", code: "rate_limited" } as const;

class SlidingWindow {
  private readonly hits = new Map<string, number[]>();
  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}

  /** Counts one request; `retryAfterSeconds` is set when it is over the limit. */
  take(key: string, now: number): { remaining: number; resetSeconds: number; retryAfterSeconds?: number } {
    const from = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > from && t <= now);
    const resetOf = () => Math.max(1, Math.ceil(((recent[0] ?? now) + this.windowMs - now) / 1000));
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const resetSeconds = resetOf();
      return { remaining: 0, resetSeconds, retryAfterSeconds: resetSeconds };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 1000) for (const [k, times] of this.hits) if (!times.some((t) => t > from)) this.hits.delete(k);
    return { remaining: this.limit - recent.length, resetSeconds: resetOf() };
  }

  reset(): void {
    this.hits.clear();
  }
}

const limiter = (window: SlidingWindow): RequestHandler => (req, res, next) => {
  const user = (req as AuthRequest).user;
  const key = user ? `${user.workspaceId}/${user.id}` : "anonymous";
  const r = window.take(key, runtime().now().getTime());
  // The same headers express-rate-limit sent here before (draft-7).
  res.setHeader("RateLimit-Policy", `${window.limit};w=${Math.round(window.windowMs / 1000)}`);
  res.setHeader("RateLimit", `limit=${window.limit}, remaining=${r.remaining}, reset=${r.resetSeconds}`);
  if (r.retryAfterSeconds !== undefined) {
    res.setHeader("Retry-After", String(r.retryAfterSeconds));
    res.status(429).json(RATE_LIMITED_BODY);
    return;
  }
  next();
};

export interface ReplyLimits {
  suggestLimiter: RequestHandler;
  draftLimiter: RequestHandler;
  /** Forgets every count (createModule's shutdown). */
  reset(): void;
}

// One instance per createModule: nothing is shared between modules and nothing outlives onShutdown.
export function createReplyLimits(): ReplyLimits {
  const suggest = new SlidingWindow(SUGGEST_ROUTE_LIMIT, REPLY_ROUTE_WINDOW_MS);
  const draft = new SlidingWindow(DRAFT_ROUTE_LIMIT, REPLY_ROUTE_WINDOW_MS);
  return {
    suggestLimiter: limiter(suggest),
    draftLimiter: limiter(draft),
    reset() {
      suggest.reset();
      draft.reset();
    },
  };
}
