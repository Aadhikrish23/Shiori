import { ProblemError, type AuthInfo } from "./contract";
import { runtime } from "./runtime";

// How many reply suggestions one person may ask for in a window. Each one is a call to the AI service, so the limit is
// per user (inside their workspace), counted in memory, and read from the module's own clock (runtime().now()).
export const SUGGEST_LIMIT = 20;
export const SUGGEST_WINDOW_MS = 10 * 60 * 1000;

// Keys are bound to the instance that createModule owns, and `reset` empties it on shutdown: nothing outlives the module
// (and a test that builds its own instance shares nothing with another). Per process only; with several instances each
// counts for itself, like the HTTP rate limiter.
export class Budget {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit = SUGGEST_LIMIT,
    private readonly windowMs = SUGGEST_WINDOW_MS,
  ) {}

  /** Counts one use for the caller (identity from `auth` only), or throws 429 when the window is used up. */
  take(auth: AuthInfo): void {
    const now = runtime().now().getTime();
    const from = now - this.windowMs;
    const key = `${auth.workspaceId}/${auth.userId}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > from && t <= now);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000));
      throw new ProblemError(429, "rate_limited", "Too many reply suggestions. Try again in a few minutes.", undefined, {
        retryAfterSeconds,
      });
    }
    recent.push(now);
    this.hits.set(key, recent);
    // Keys of people who stopped asking would pile up: sweep the expired ones now and then.
    if (this.hits.size > 1000) this.sweep(from);
  }

  private sweep(from: number): void {
    for (const [key, times] of this.hits) if (!times.some((t) => t > from)) this.hits.delete(key);
  }

  reset(): void {
    this.hits.clear();
  }
}
