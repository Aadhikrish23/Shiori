import { test as base, expect, type Page, type Route } from "@playwright/test";
import { mockSocket } from "./socketMock";

/**
 * In-memory implementation of the Phase 1 API contract (Backend, /api) so UI tests need no backend,
 * database or Redis. The session cookie is simulated by `state.sessionAccountId`.
 */

export interface MockAccount {
  id: string;
  email: string;
  password: string;
  displayName: string;
  verified: boolean;
  plan: string;
}

export interface MockSchedule {
  enabled: boolean;
  type: "interval" | "daily";
  intervalMinutes: number;
  dailyInterval: number;
  dailyTime: string;
  lastScheduledRunAt: string | null;
  lastManualRunAt: string | null;
  lastProcessedAt: string | null;
  lastProcessedCount: number;
  isRunning: boolean;
  runningType: string | null;
}

export interface MockConnection {
  id: string;
  accountId: string;
  provider: "gmail";
  address: string;
  status: "active" | "needs_reconnect";
  schedule: MockSchedule;
  isRunning: boolean;
  lastProcessedAt: string | null;
}

export interface MockEmail {
  id: string;
  connectionId: string;
  externalId: string;
  subject: string;
  from: string;
  snippet: string;
  body: string;
  category: string;
  type: string;
  action: "needs_action" | "waiting" | "info" | "noise";
  confidence: number;
  isArchived: boolean;
  isImportant: boolean;
  processedAt: string;
  receivedAt: string;
}

export interface MockLabel {
  id: string;
  accountId: string;
  name: string;
  tags: string[];
  description: string;
  optedOutConnectionIds: string[];
}

export interface MockJob {
  connectionId: string;
  /** BullMQ states as the backend reports them: waiting, active, completed, failed, delayed ... or "idle" (job gone). */
  status: string;
  progress: number;
  /** What the backend adds to job-status when its queue keeps them (Task B): the worker's stage and counts. Sent only when set. */
  stage?: "fetching" | "processing";
  fetched?: number;
  processed?: number;
  /** Not sent to the client: "bulk" jobs block a second bulk run (Backend processBulkEmails). */
  kind?: "user" | "custom" | "bulk";
}

/** A reply draft the mock mailbox holds (Backend ReplyDraft row plus the text; the real table keeps ids only). */
export interface MockDraft {
  connectionId: string;
  externalId: string;
  draftId: string;
  body: string;
  /** Set when saved through the API; a draft seeded by a test without it is stamped the first time the detail is read. */
  savedAt?: string;
}

export interface MockState {
  accounts: MockAccount[];
  sessionAccountId: string | null;
  connections: MockConnection[];
  emails: MockEmail[];
  labels: MockLabel[];
  jobs: MockJob[];
  /** What GET /tags/suggestions answers per keyword (lower case); unknown keywords have none. */
  tagSuggestions: Record<string, string[]>;
  /** Verbs of API calls seen, e.g. "POST /auth/login". Tests assert on this. */
  calls: string[];
  /** The same calls with their query string, e.g. "GET /email/list?connectionIds=a&page=1". */
  urls: string[];
  /** Bodies of the requests seen, in order, keyed like `calls`. Tests assert on what the page sent. */
  bodies: Array<{ call: string; body: Record<string, unknown> }>;
  /** Forces an answer for a call, e.g. `{ "POST /auth/login": { status: 429, body: { message } } }` (the rate limiter). */
  forced: Record<string, { status: number; body: unknown }>;
  /**
   * What the stand-in Google consent screen does: null connects the mailbox, a code (`already_connected`,
   * `address_mismatch`, ...) makes the callback redirect to `/settings?error=<code>` as the backend does.
   */
  connectError: string | null;
  /** Whether GET /auth/providers offers "Sign in with Hina". */
  hinaSignIn: boolean;
  /** Whether the signed-in account has Hina linked. */
  hinaLinked: boolean;
  /**
   * Extra query for the page the stand-in Google sends the browser back to in the link flow (Hina): the harness host page,
   * e.g. "&bundle=1" to run the built plugin there.
   */
  hostQuery: string;
  /**
   * What POST /email/:c/:id/suggest-reply answers: the text, how long it takes, and whether the mailbox can save drafts
   * (`canDraft` is also what the message detail reports). The tone the page sent shows up in `bodies`.
   */
  reply: { text: string; delayMs: number; canDraft: boolean };
  /** The drafts saved through POST /email/:c/:id/reply-draft, one per (connection, message). */
  drafts: MockDraft[];
}

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

export const defaultSchedule = (over: Partial<MockSchedule> = {}): MockSchedule => ({
  enabled: false,
  type: "interval",
  intervalMinutes: 60,
  dailyInterval: 1,
  dailyTime: "09:00",
  lastScheduledRunAt: null,
  lastManualRunAt: null,
  lastProcessedAt: null,
  lastProcessedCount: 0,
  isRunning: false,
  runningType: null,
  ...over,
});

export const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
export const CONN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const CONN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const CONN_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Empty server: nobody signed in, no data. */
export const emptyState = (): MockState => ({
  accounts: [],
  sessionAccountId: null,
  connections: [],
  emails: [],
  labels: [],
  jobs: [],
  tagSuggestions: {},
  calls: [],
  urls: [],
  bodies: [],
  forced: {},
  connectError: null,
  hinaSignIn: false,
  hinaLinked: false,
  hostQuery: "",
  reply: { text: "Thanks for the note. [your answer]\n\nBest regards,", delayMs: 0, canDraft: true },
  drafts: [],
});

/** One verified account, signed in, two Gmail connections (one needs a reconnect) and a few messages. */
export const seededState = (over: Partial<MockState> = {}): MockState => {
  const state = emptyState();
  state.accounts.push({
    id: ACCOUNT_ID,
    email: "asha@example.com",
    password: "correct horse battery",
    displayName: "Asha",
    verified: true,
    plan: "free",
  });
  state.sessionAccountId = ACCOUNT_ID;
  state.connections.push(
    {
      id: CONN_A,
      accountId: ACCOUNT_ID,
      provider: "gmail",
      address: "asha@example.com",
      status: "active",
      schedule: defaultSchedule({ enabled: true, lastProcessedAt: iso(42), lastProcessedCount: 18 }),
      isRunning: false,
      lastProcessedAt: iso(42),
    },
    {
      id: CONN_B,
      accountId: ACCOUNT_ID,
      provider: "gmail",
      address: "studio@example.com",
      status: "needs_reconnect",
      schedule: defaultSchedule(),
      isRunning: false,
      lastProcessedAt: iso(60 * 30),
    },
  );
  const mk = (
    n: number,
    connectionId: string,
    subject: string,
    from: string,
    action: MockEmail["action"],
    category: string,
  ): MockEmail => ({
    id: `m${n}`,
    connectionId,
    externalId: `ext${n}`,
    subject,
    from,
    snippet: `${subject}. Preview text for message ${n}.`,
    body: `<p>${subject}</p>`,
    category,
    type: action === "noise" ? "promotion" : "primary",
    action,
    confidence: 0.9,
    isArchived: false,
    isImportant: action === "needs_action",
    processedAt: iso(n * 7),
    receivedAt: iso(n * 9),
  });
  state.emails.push(
    mk(1, CONN_A, "Invoice 2214 is due Friday", "Billing <billing@vendor.example>", "needs_action", "Finance"),
    mk(2, CONN_A, "Your weekly digest", "News <news@digest.example>", "noise", "Newsletters"),
    mk(3, CONN_B, "Venue contract for review", "Lena <lena@venue.example>", "needs_action", "Work"),
    mk(4, CONN_B, "Photos from Saturday", "Ravi <ravi@example.com>", "info", "Personal"),
  );
  state.labels.push({
    id: "l1",
    accountId: ACCOUNT_ID,
    name: "Finance",
    tags: ["invoice", "receipt"],
    description: "Bills and receipts",
    optedOutConnectionIds: [],
  });
  return Object.assign(state, over);
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-allow-origin": origin(route), "access-control-allow-credentials": "true" },
    body: JSON.stringify(body),
  });

const origin = (route: Route) => route.request().headers()["origin"] ?? "http://localhost:5173";

const NOT_FOUND = { message: "Not found" };

/** Backend labelConfig.controller readLabelInput: name 1..60 once trimmed, at most 30 tags of 1..40 characters. */
const labelInput = (body: Record<string, unknown>): { name: string; tags: string[] } | { error: string } => {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 60) return { error: "name must be 1 to 60 characters" };
  const tags = body.tags;
  if (!Array.isArray(tags) || tags.length > 30) return { error: "tags must be a list of at most 30" };
  const cleaned = tags.map((t) => (typeof t === "string" ? t.trim() : ""));
  if (cleaned.some((t) => !t || t.length > 40)) return { error: "each tag must be 1 to 40 characters" };
  return { name, tags: cleaned };
};

const withoutOptOuts = (label: MockLabel) => {
  const copy: Partial<MockLabel> = { ...label };
  delete copy.optedOutConnectionIds;
  return copy;
};

/** A Google consent URL like the backend's; `mock_flow` tells the stand-in consent screen what is being connected. */
const googleUrl = (flow: "new" | string, link = false) =>
  `https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent&scope=${encodeURIComponent(
    "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/userinfo.email",
  )}&state=${link ? `mock-state.${encodeURIComponent(flow)}` : "mock-state"}&mock_flow=${encodeURIComponent(flow)}${link ? "&mock_link=1" : ""}`;

type Ctx = { route: Route; url: URL; params: string[]; body: Record<string, unknown>; state: MockState };
type Handler = (c: Ctx) => Promise<void> | void;

const isIntBetween = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

const scheduleProblem = (b: Record<string, unknown>): string | null => {
  if ("enabled" in b && typeof b.enabled !== "boolean") return "enabled must be true or false";
  if ("type" in b && b.type !== "interval" && b.type !== "daily") return "type must be interval or daily";
  if ("intervalMinutes" in b && !isIntBetween(b.intervalMinutes, 1, 10080))
    return "intervalMinutes must be a whole number from 1 to 10080";
  if ("dailyInterval" in b && !isIntBetween(b.dailyInterval, 1, 365))
    return "dailyInterval must be a whole number from 1 to 365";
  if ("dailyTime" in b && !(typeof b.dailyTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.dailyTime)))
    return "dailyTime must look like 09:30";
  return null;
};

/**
 * Backend connectionScope.parseIds: absent means "not given" (null); a present value is a list of non-empty ids, so
 * `connectionIds=` and `a,,b` are refused (`BAD`, answered as 404 like any unknown id). A JSON body gives a list.
 */
const BAD = Symbol("bad connectionIds");
const parseIds = (raw: unknown): string[] | null | typeof BAD => {
  if (raw === undefined || raw === null) return null;
  const parts = Array.isArray(raw) ? raw : [raw];
  const ids: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string") return BAD;
    for (const id of part.split(",")) {
      if (!id.trim()) return BAD;
      ids.push(id.trim());
    }
  }
  return Array.isArray(raw) && raw.length === 0 ? [] : ids;
};

const ownedConnections = (state: MockState) =>
  state.connections.filter((c) => c.accountId === state.sessionAccountId);

/**
 * The connections a request applies to (as Backend connectionScope.resolveOwnedConnections): all of the
 * account's when `connectionIds` is absent, otherwise exactly those named. One id the account does not own
 * (or one that does not exist) fails the whole request, with no partial result: `null` means "answer 404".
 */
const resolveChosen = (state: MockState, input: unknown) => {
  const raw = parseIds(input);
  if (raw === BAD) return null;
  const mine = ownedConnections(state);
  if (!raw) return mine;
  const picked: MockConnection[] = [];
  for (const id of raw) {
    const c = mine.find((x) => x.id === id.toLowerCase());
    if (!c) return null;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked;
};

const chosen = (state: MockState, url: URL) => {
  const all = url.searchParams.getAll("connectionIds");
  return resolveChosen(state, all.length === 0 ? undefined : all);
};

/** Message routes answer 409 for a mailbox whose Google grant is gone (Backend emailController, ReconnectRequired). */
const RECONNECT_BODY = { message: "Reconnect required", code: "needs_reconnect" };

const emailView = (state: MockState, e: MockEmail) => {
  const c = state.connections.find((x) => x.id === e.connectionId)!;
  return {
    id: e.id,
    connectionId: e.connectionId,
    connection: { id: c.id, address: c.address, provider: c.provider },
    externalId: e.externalId,
    messageId: e.externalId,
    subject: e.subject,
    from: e.from,
    snippet: e.snippet,
    category: e.category,
    type: e.type,
    action: e.action,
    confidence: e.confidence,
    isArchived: e.isArchived,
    isImportant: e.isImportant,
    processedAt: e.processedAt,
    receivedAt: e.receivedAt,
  };
};

const REPLY_TONES = ["neutral", "friendly", "formal", "brief"];

/** Backend replySubject (plan R14): leading Re:/Aw:/Sv:/Antw: repeats are dropped, then one "Re: " goes on. */
const replySubject = (original: string) => {
  const rest = original.replace(/^(\s*(re|aw|sv|antw)\s*:)+/i, "").replace(/[\r\n]+/g, " ").trim();
  return (rest ? `Re: ${rest}` : "Re:").slice(0, 300);
};

/** The one bare address of a From header, or null (the backend answers 422 no_reply_address then). */
const bareAddress = (from: string) => {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from) ?? /^\s*([^<>\s,;"]+@[^<>\s,;"]+)\s*$/.exec(from);
  return m ? m[1] : null;
};

const draftUrl = (c: MockConnection, draftId: string) =>
  `https://mail.google.com/mail/?authuser=${c.address}#drafts?compose=${draftId}`;

/** The message of a reply route: not found, foreign, over-long id and unknown message are one 404; then 409 for a lost grant. */
const replyTarget = (state: MockState, route: Route, connectionId: string, id: string) => {
  const c = ownedConnections(state).find((x) => x.id === connectionId);
  const e = c && id.length <= 512 ? state.emails.find((x) => x.connectionId === c.id && (x.externalId === id || x.id === id)) : undefined;
  if (!c || !e) {
    void json(route, 404, NOT_FOUND);
    return undefined;
  }
  if (c.status === "needs_reconnect") {
    void json(route, 409, RECONNECT_BODY);
    return undefined;
  }
  return { c, e };
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const requireSession =
  (fn: Handler): Handler =>
  (c) => {
    if (!c.state.sessionAccountId) return json(c.route, 401, { message: "Unauthorized" });
    return fn(c);
  };

const routes: Array<[string, RegExp, Handler]> = [
  // ---- Hina: who the host says the caller is (Backend module/auth.ts meHandler: the account row, no email of its own) ----
  [
    "GET",
    /^\/me$/,
    ({ route, state }) => {
      const a = state.accounts.find((x) => x.id === state.sessionAccountId);
      if (!a) return json(route, 401, { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthenticated", detail: "Sign in to continue." });
      return json(route, 200, { user: { id: a.id, workspaceId: "99999999-9999-4999-8999-999999999999", email: null, displayName: a.displayName, plan: a.plan } });
    },
  ],
  // ---- Hina: Gmail connect without a session (Backend controllers/connectLinkController.ts) ----
  [
    "POST",
    /^\/connections\/google\/link$/,
    requireSession(({ route, body, state }) => {
      const rid = body.reconnectId;
      if (rid !== undefined) {
        if (typeof rid !== "string" || !ownedConnections(state).some((c) => c.id === rid)) return json(route, 404, NOT_FOUND);
        return json(route, 200, { url: googleUrl(rid, true) });
      }
      return json(route, 200, { url: googleUrl("new", true) });
    }),
  ],
  [
    "POST",
    /^\/connections\/google\/complete$/,
    requireSession(({ route, body, state }) => {
      const flow = typeof body.state === "string" && body.state.startsWith("mock-state.") ? decodeURIComponent(body.state.slice("mock-state.".length)) : null;
      if (!flow || typeof body.code !== "string" || !body.code) return json(route, 400, { message: "Could not connect that mailbox", code: "state" });
      if (flow === "new") {
        const id = crypto.randomUUID();
        state.connections.push({
          id,
          accountId: state.sessionAccountId!,
          provider: "gmail",
          address: `new-${state.connections.length + 1}@example.com`,
          status: "active",
          schedule: defaultSchedule(),
          isRunning: false,
          lastProcessedAt: null,
        });
        return json(route, 200, { connectionId: id });
      }
      const existing = ownedConnections(state).find((c) => c.id === flow);
      if (!existing) return json(route, 400, { message: "Could not connect that mailbox", code: "not_found" });
      existing.status = "active";
      return json(route, 200, { connectionId: existing.id });
    }),
  ],
  // ---- auth ----
  [
    "GET",
    /^\/auth\/me$/,
    ({ route, state }) => {
      const a = state.accounts.find((x) => x.id === state.sessionAccountId);
      if (!a) return json(route, 401, { user: null });
      return json(route, 200, {
        user: { id: a.id, email: a.email, displayName: a.displayName, plan: a.plan },
      });
    },
  ],
  [
    "POST",
    /^\/auth\/register$/,
    ({ route, body, state }) => {
      // Same checks and wording as Backend authService.registerWithPassword (minimum 10, maximum 256).
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(route, 400, { message: "Enter a valid email address." });
      const password = typeof body.password === "string" ? body.password : "";
      if (password.length < 10) return json(route, 400, { message: "Password must be at least 10 characters." });
      if (password.length > 256) return json(route, 400, { message: "Password is too long." });
      const existing = state.accounts.find((a) => a.email === email);
      // Never reveals whether the address is taken: a verified one is left alone, an unverified one takes this
      // submission's password (the backend holds it with the new verification token). Both answer the same 201.
      if (!existing) {
        state.accounts.push({
          id: crypto.randomUUID(),
          email,
          password,
          displayName: typeof body.displayName === "string" ? body.displayName.trim() : "",
          verified: false,
          plan: "free",
        });
      } else if (!existing.verified) {
        existing.password = password;
      }
      return json(route, 201, { message: "Check your inbox for a link to confirm your email address." });
    },
  ],
  [
    "POST",
    /^\/auth\/login$/,
    ({ route, body, state }) => {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const a = state.accounts.find((x) => x.email === email);
      // Unknown email and wrong password answer identically; "unverified" only follows a matching password.
      if (!a || a.password !== body.password) return json(route, 401, { message: "Incorrect email or password." });
      if (!a.verified)
        return json(route, 403, {
          message: "Confirm your email first. Check your inbox for the link.",
          code: "unverified",
        });
      state.sessionAccountId = a.id;
      return json(route, 200, {
        user: { id: a.id, email: a.email, displayName: a.displayName, plan: a.plan },
      });
    },
  ],
  [
    "GET",
    /^\/auth\/verify$/,
    ({ route, url, state }) => {
      // Backend authController.verify: always a redirect to the sign in page, ?verified=1 or ?verified=0.
      // The mock accepts the token "valid:<email>" for an unverified account; anything else is "invalid or expired".
      const token = url.searchParams.get("token") ?? "";
      const account = token.startsWith("valid:")
        ? state.accounts.find((a) => a.email === token.slice(6) && !a.verified)
        : undefined;
      if (account) account.verified = true;
      return route.fulfill({
        status: 302,
        headers: { location: `${origin(route)}/auth/login?verified=${account ? 1 : 0}` },
      });
    },
  ],
  [
    "POST",
    /^\/auth\/logout$/,
    ({ route, state }) => {
      state.sessionAccountId = null;
      return route.fulfill({
        status: 204,
        headers: { "access-control-allow-origin": origin(route), "access-control-allow-credentials": "true" },
      });
    },
  ],
  [
    "GET",
    /^\/auth\/google$/,
    ({ route, state }) => {
      // Stand-in for the Google round trip: sign the first account in and land on the dashboard.
      state.sessionAccountId = state.accounts[0]?.id ?? null;
      return route.fulfill({ status: 302, headers: { location: `${origin(route)}/dashboard` } });
    },
  ],
  [
    "GET",
    /^\/auth\/providers$/,
    ({ route, state }) => json(route, 200, { password: true, google: true, hina: state.hinaSignIn }),
  ],
  [
    "GET",
    /^\/auth\/hina$/,
    ({ route, state }) => {
      // Stand-in for the Hina round trip.
      state.sessionAccountId ??= state.accounts[0]?.id ?? null;
      return route.fulfill({ status: 302, headers: { location: `${origin(route)}/dashboard` } });
    },
  ],
  [
    "GET",
    /^\/auth\/hina\/link$/,
    requireSession(({ route, state }) => json(route, 200, { linked: state.hinaLinked, canUnlink: state.hinaLinked })),
  ],
  [
    "POST",
    /^\/auth\/hina\/link$/,
    requireSession(({ route, state }) => {
      state.hinaLinked = true;
      return json(route, 200, { url: `${origin(route)}/settings?hina=linked` });
    }),
  ],
  [
    "DELETE",
    /^\/auth\/hina\/link$/,
    requireSession(({ route, state }) => {
      state.hinaLinked = false;
      return route.fulfill({
        status: 204,
        headers: { "access-control-allow-origin": origin(route), "access-control-allow-credentials": "true" },
      });
    }),
  ],
  [
    "POST",
    /^\/auth\/hina\/create$/,
    ({ route, state }) => {
      const a = state.accounts[0];
      state.sessionAccountId = a.id;
      return json(route, 200, { user: { id: a.id, email: a.email, displayName: a.displayName, plan: a.plan } });
    },
  ],
  // ---- connections ----
  [
    "GET",
    /^\/connections$/,
    requireSession(({ route, state }) =>
      json(
        route,
        200,
        ownedConnections(state).map((c) => ({
          id: c.id,
          provider: c.provider,
          address: c.address,
          status: c.status,
          schedule: c.schedule,
          isRunning: c.isRunning,
          lastProcessedAt: c.lastProcessedAt,
        })),
      ),
    ),
  ],
  [
    "GET",
    /^\/connections\/google\/start$/,
    // Backend connectionController.googleStart redirects to Google; the connection only exists after Google sends the
    // person back (the consent screen is stood in for by the accounts.google.com route in mockApi). Chromium does not
    // route a cross-origin 302 target, so the redirect is made by a one-line page instead; the browser still ends up
    // requesting the Google URL as a navigation.
    requireSession(({ route }) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><script>location.replace(${JSON.stringify(googleUrl("new"))})</script>`,
      }),
    ),
  ],
  [
    "POST",
    /^\/connections\/([^/]+)\/reconnect$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      if (!c) return json(route, 404, NOT_FOUND);
      // Backend answers { url }: the Google consent URL, already bound to this connection through its state.
      return json(route, 200, { url: googleUrl(c.id) });
    }),
  ],
  [
    "DELETE",
    /^\/connections\/([^/]+)$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      if (!c) return json(route, 404, NOT_FOUND);
      state.connections = state.connections.filter((x) => x.id !== c.id);
      state.emails = state.emails.filter((e) => e.connectionId !== c.id);
      return route.fulfill({
        status: 204,
        headers: { "access-control-allow-origin": origin(route), "access-control-allow-credentials": "true" },
      });
    }),
  ],
  // ---- schedule ----
  [
    "GET",
    /^\/schedule\/([^/]+)$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      return c ? json(route, 200, c.schedule) : json(route, 404, NOT_FOUND);
    }),
  ],
  [
    "PUT",
    /^\/schedule\/([^/]+)$/,
    requireSession(({ route, params, body, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      if (!c) return json(route, 404, NOT_FOUND);
      // Same checks and wording as Backend scheduleService.validateSchedule; absent fields are fine.
      const problem = scheduleProblem(body);
      if (problem) return json(route, 400, { message: problem });
      // Only the whitelisted fields are copied (connectionRepo.scheduleUpdateData).
      const next = { ...c.schedule };
      if ("enabled" in body) next.enabled = body.enabled as boolean;
      if ("type" in body) next.type = body.type as MockSchedule["type"];
      if ("intervalMinutes" in body) next.intervalMinutes = body.intervalMinutes as number;
      if ("dailyInterval" in body) next.dailyInterval = body.dailyInterval as number;
      if ("dailyTime" in body) next.dailyTime = body.dailyTime as string;
      c.schedule = next;
      return json(route, 200, { message: "Schedule saved" });
    }),
  ],
  // ---- email: processing and jobs ----
  [
    "POST",
    /^\/email\/process-(user|custom|bulk)$/,
    requireSession(({ route, params, body, state }) => {
      const kind = params[0] as "user" | "custom" | "bulk";
      // Backend processCustomRange validates the range before it looks at the connections.
      if (kind === "custom") {
        if (!body.startDate || !body.endDate) return json(route, 400, { message: "Missing required fields" });
        const start = new Date(String(body.startDate));
        const end = new Date(String(body.endDate));
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end)
          return json(route, 400, { message: "Invalid date range" });
      }
      // Backend resolveTargets: all of the account's connections, or exactly the named ones (at most 20, all owned).
      const requested = body.connectionIds;
      let picked: MockConnection[];
      if (requested === undefined) picked = ownedConnections(state);
      else {
        if (!Array.isArray(requested) || requested.some((id) => typeof id !== "string"))
          return json(route, 400, { message: "connectionIds must be a list of ids" });
        if (requested.length > 20) return json(route, 400, { message: "At most 20 connections at a time" });
        const found = [...new Set(requested as string[])].map((id) => ownedConnections(state).find((c) => c.id === id));
        if (found.some((c) => !c)) return json(route, 404, NOT_FOUND);
        picked = found as MockConnection[];
      }
      const active = picked.filter((c) => c.status === "active");
      const skipped = picked.filter((c) => c.status !== "active").map((c) => c.id);
      if (!active.length)
        return json(route, 400, skipped.length ? { message: "No connected mailbox", skipped } : { message: "No connected mailbox" });
      if (kind === "bulk" && state.jobs.some((j) => j.kind === "bulk" && ["waiting", "active", "delayed"].includes(j.status) && active.some((c) => c.id === j.connectionId)))
        return json(route, 400, { message: "Bulk processing already running. Try later." });
      const jobs = active.map((c) => ({ connectionId: c.id, jobId: `${kind}-${c.id}-1` }));
      // Each connection remembers its latest job only.
      state.jobs = state.jobs.filter((j) => !active.some((c) => c.id === j.connectionId));
      state.jobs.push(...active.map((c) => ({ connectionId: c.id, status: "waiting", progress: 0, kind })));
      const message = { user: "User job added", custom: "Custom processing job added", bulk: "Bulk processing started" }[kind];
      return json(route, 200, { message, jobs, skipped });
    }),
  ],
  [
    "GET",
    /^\/email\/job-status$/,
    requireSession(({ route, state }) =>
      json(route, 200, {
        jobs: state.jobs.map(({ connectionId, status, progress, stage, fetched, processed }) => ({
          connectionId,
          status,
          progress,
          ...(stage !== undefined ? { stage, fetched, processed } : {}),
        })),
      }),
    ),
  ],
  [
    "POST",
    /^\/email\/cancel-job$/,
    requireSession(({ route, body, state }) => {
      // Backend cancelJob: unknown or foreign connection 404, no job 400, a job a worker holds cannot be removed (409).
      const c = typeof body.connectionId === "string" ? ownedConnections(state).find((x) => x.id === body.connectionId) : undefined;
      if (!c) return json(route, 404, NOT_FOUND);
      const job = state.jobs.find((j) => j.connectionId === c.id);
      if (!job) return json(route, 400, { message: "No active job" });
      if (job.status === "active") return json(route, 409, { message: "Job is already running and cannot be cancelled" });
      state.jobs = state.jobs.filter((j) => j !== job);
      return json(route, 200, { message: "Job cancelled" });
    }),
  ],
  [
    "POST",
    /^\/email\/archiveall$/,
    requireSession(({ route, body, state }) => {
      const picked = resolveChosen(state, body.connectionIds);
      if (!picked) return json(route, 404, NOT_FOUND);
      const ids = picked.filter((c) => c.status === "active").map((c) => c.id);
      let archived = 0;
      for (const e of state.emails)
        if (ids.includes(e.connectionId) && e.action === "noise" && !e.isArchived) {
          e.isArchived = true;
          archived++;
        }
      return json(route, 200, { success: true, archived, skipped: 0 });
    }),
  ],
  // ---- email: reads ----
  [
    "GET",
    /^\/email\/stats$/,
    requireSession(({ route, url, state }) => {
      const picked = chosen(state, url);
      if (!picked) return json(route, 404, NOT_FOUND);
      const ids = picked.map((c) => c.id);
      const mine = state.emails.filter((e) => ids.includes(e.connectionId));
      const latest = mine.map((e) => e.processedAt).sort().pop() ?? null;
      return json(route, 200, {
        totalProcessed: mine.length,
        processedToday: mine.filter((e) => Date.parse(e.processedAt) >= startOfToday()).length,
        lastProcessedAt: latest,
        lastRunAt: null,
        lastManualRunAt: null,
        lastActivityAt: latest,
        lastActivityCount: 0,
      });
    }),
  ],
  [
    "GET",
    /^\/email\/dashboard$/,
    requireSession(({ route, url, state }) => {
      const picked = chosen(state, url);
      if (!picked) return json(route, 404, NOT_FOUND);
      const ids = picked.map((c) => c.id);
      const mine = state.emails.filter((e) => ids.includes(e.connectionId));
      const byCat = new Map<string, number>();
      for (const e of mine) byCat.set(e.category, (byCat.get(e.category) ?? 0) + 1);
      const labels = [...byCat].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count);
      return json(route, 200, {
        totalProcessed: mine.length,
        processedToday: mine.filter((e) => Date.parse(e.processedAt) >= startOfToday()).length,
        labels,
        activeLabels: labels.length,
      });
    }),
  ],
  [
    "GET",
    /^\/email\/overview$/,
    requireSession(({ route, url, state }) => {
      const conns = chosen(state, url);
      if (!conns) return json(route, 404, NOT_FOUND);
      // Backend getEmailOverview: a mailbox that needs a reconnect cannot be asked, so it counts no total and is listed.
      const live = conns.filter((c) => c.status === "active");
      const processed = state.emails.filter((e) => conns.some((c) => c.id === e.connectionId)).length;
      const processedLive = state.emails.filter((e) => live.some((c) => c.id === e.connectionId)).length;
      return json(route, 200, {
        totalEmailsFetched: processedLive + 20 * live.length,
        totalProcessed: processed,
        totalUnprocessed: 20 * live.length,
        skipped: conns.filter((c) => c.status === "needs_reconnect").map((c) => c.id),
      });
    }),
  ],
  [
    "GET",
    /^\/email\/list$/,
    requireSession(({ route, url, state }) => {
      const q = url.searchParams;
      const picked = chosen(state, url);
      if (!picked) return json(route, 404, NOT_FOUND);
      const ids = picked.map((c) => c.id);
      const page = Math.min(10_000, Math.max(1, parseInt(q.get("page") ?? "") || 1));
      const limit = Math.min(50, Math.max(1, parseInt(q.get("limit") ?? "") || 20)); // the server caps at 50
      // Backend getEmailList: an unknown action or type is a 400, not "no filter".
      if (q.get("action") && !["needs_action", "waiting", "info", "noise"].includes(q.get("action")!))
        return json(route, 400, { message: "Unknown action" });
      if (q.get("type") && !["primary", "update", "alert", "promotion"].includes(q.get("type")!))
        return json(route, 400, { message: "Unknown type" });
      let rows = state.emails.filter((e) => ids.includes(e.connectionId));
      if (q.get("action")) rows = rows.filter((e) => e.action === q.get("action"));
      if (q.get("type")) rows = rows.filter((e) => e.type === q.get("type"));
      if (q.get("label")) rows = rows.filter((e) => e.category === q.get("label"));
      // Archived messages are listed too unless asked for alone (isArchived=true is "only archived", never "hide them").
      if (q.get("isArchived") === "true") rows = rows.filter((e) => e.isArchived);
      if (q.get("inInbox") === "true") rows = rows.filter((e) => !e.isArchived);
      if (q.get("isImportant") === "true") rows = rows.filter((e) => e.isImportant);
      rows.sort((a, b) => Date.parse(b.processedAt) - Date.parse(a.processedAt));
      const data = rows.slice((page - 1) * limit, page * limit).map((e) => emailView(state, e));
      return json(route, 200, {
        data,
        pagination: { total: rows.length, page, limit, totalPages: Math.ceil(rows.length / limit) },
      });
    }),
  ],
  [
    "GET",
    /^\/email\/([^/]+)\/([^/]+)$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      const e = c && state.emails.find((x) => x.connectionId === c.id && (x.externalId === params[1] || x.id === params[1]));
      if (!e) return json(route, 404, NOT_FOUND);
      if (c.status === "needs_reconnect") return json(route, 409, RECONNECT_BODY);
      const saved = state.drafts.find((d) => d.connectionId === c.id && d.externalId === e.externalId);
      // A draft a test seeded without a time is stamped on first sight, so every later read of it says the same thing.
      if (saved) saved.savedAt ??= new Date().toISOString();
      return json(route, 200, {
        messageId: e.externalId,
        connectionId: e.connectionId,
        subject: e.subject,
        from: e.from,
        body: e.body,
        snippet: e.snippet,
        canDraft: state.reply.canDraft,
        replyDraft: saved
          ? { savedIn: "gmail", savedAt: saved.savedAt, openUrl: draftUrl(c, saved.draftId) }
          : null,
      });
    }),
  ],
  // ---- email: reply suggestions (Backend emailController suggestReply / saveReplyDraft; nothing is ever sent) ----
  [
    "POST",
    /^\/email\/([^/]+)\/([^/]+)\/suggest-reply$/,
    requireSession(async ({ route, params, body, state }) => {
      const target = replyTarget(state, route, params[0], params[1]);
      if (!target) return;
      if (body.tone !== undefined && !(typeof body.tone === "string" && REPLY_TONES.includes(body.tone)))
        return json(route, 400, { message: "tone must be neutral, friendly, formal or brief", code: "bad_request" });
      if (state.reply.delayMs > 0) await new Promise((r) => setTimeout(r, state.reply.delayMs));
      try {
        await json(route, 200, {
          suggestion: { subject: replySubject(target.e.subject), body: state.reply.text },
          canDraft: state.reply.canDraft,
        });
      } catch {
        // The page canceled the request while the "assistant" was still writing: nobody is waiting for the answer.
      }
    }),
  ],
  [
    "POST",
    /^\/email\/([^/]+)\/([^/]+)\/reply-draft$/,
    requireSession(({ route, params, body, state }) => {
      const target = replyTarget(state, route, params[0], params[1]);
      if (!target) return;
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text || Array.from(text).length > 10_000) // the backend counts characters (code points), not UTF-16 units
        return json(route, 400, { message: "The draft must be 1 to 10000 characters.", code: "bad_request" });
      if (!state.reply.canDraft)
        return json(route, 422, { message: "This mailbox cannot save drafts.", code: "draft_not_supported" });
      const to = bareAddress(target.e.from);
      if (!to) return json(route, 422, { message: "This message has no address to reply to.", code: "no_reply_address" });
      const savedAt = new Date().toISOString();
      const existing = state.drafts.find((d) => d.connectionId === target.c.id && d.externalId === target.e.externalId);
      if (existing) Object.assign(existing, { body: text, savedAt });
      else
        state.drafts.push({
          connectionId: target.c.id,
          externalId: target.e.externalId,
          draftId: `r-${state.drafts.length + 1}`,
          body: text,
          savedAt,
        });
      const draftId = (existing ?? state.drafts[state.drafts.length - 1]).draftId;
      return json(route, 200, {
        draft: { savedIn: "gmail", savedAt, openUrl: draftUrl(target.c, draftId), to, updated: !!existing },
      });
    }),
  ],
  [
    "POST",
    /^\/email\/([^/]+)\/([^/]+)\/(mark-important|unmark-important|archive|unarchive)$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      const e = c && state.emails.find((x) => x.connectionId === c.id && (x.externalId === params[1] || x.id === params[1]));
      if (!e) return json(route, 404, NOT_FOUND);
      if (c.status === "needs_reconnect") return json(route, 409, RECONNECT_BODY);
      if (params[2] === "mark-important") Object.assign(e, { isImportant: true, action: "needs_action" });
      if (params[2] === "unmark-important") Object.assign(e, { isImportant: false, action: "info" });
      // Archiving also removes the star (Backend messageService.archive calls unstar).
      if (params[2] === "archive") Object.assign(e, { isArchived: true, isImportant: false, action: "noise" });
      if (params[2] === "unarchive") Object.assign(e, { isArchived: false, action: "info" });
      return json(route, 200, { success: true });
    }),
  ],
  // ---- tags ----
  [
    "GET",
    /^\/tags\/suggestions$/,
    requireSession(({ route, url, state }) => {
      const keyword = url.searchParams.get("keyword");
      if (!keyword) return json(route, 400, { message: "Keyword required" });
      return json(route, 200, { tags: state.tagSuggestions[keyword.toLowerCase()] ?? [] });
    }),
  ],
  // ---- labels ----
  ["GET", /^\/labels$/, requireSession(({ route, state }) => json(route, 200, state.labels.filter((l) => l.accountId === state.sessionAccountId)))],
  [
    "POST",
    /^\/labels$/,
    requireSession(({ route, body, state }) => {
      const input = labelInput(body);
      if ("error" in input) return json(route, 400, { message: input.error });
      // The unique (account, name) index makes a duplicate a thrown error, which the backend turns into a 500.
      if (state.labels.some((l) => l.accountId === state.sessionAccountId && l.name === input.name.toLowerCase()))
        return json(route, 500, { error: "Internal Server Error" });
      const label: MockLabel = {
        id: crypto.randomUUID(),
        accountId: state.sessionAccountId!,
        name: input.name.toLowerCase(),
        tags: input.tags.map((t) => t.toLowerCase()),
        description: "",
        optedOutConnectionIds: [],
      };
      state.labels.push(label);
      // The create answer is the bare label row: no optedOutConnectionIds.
      return json(route, 200, withoutOptOuts(label));
    }),
  ],
  [
    "PUT",
    /^\/labels\/([^/]+)$/,
    requireSession(({ route, params, body, state }) => {
      const input = labelInput(body);
      if ("error" in input) return json(route, 400, { message: input.error });
      const l = state.labels.find((x) => x.id === params[0] && x.accountId === state.sessionAccountId);
      if (!l) return json(route, 404, NOT_FOUND);
      Object.assign(l, { name: input.name.toLowerCase(), tags: input.tags.map((t) => t.toLowerCase()) });
      return json(route, 200, withoutOptOuts(l));
    }),
  ],
  [
    "DELETE",
    /^\/labels\/([^/]+)$/,
    requireSession(({ route, params, state }) => {
      const before = state.labels.length;
      state.labels = state.labels.filter((x) => x.id !== params[0]);
      return state.labels.length === before ? json(route, 404, NOT_FOUND) : json(route, 200, { success: true });
    }),
  ],
  [
    "PUT",
    /^\/labels\/([^/]+)\/connections\/([^/]+)$/,
    requireSession(({ route, params, body, state }) => {
      const l = state.labels.find((x) => x.id === params[0] && x.accountId === state.sessionAccountId);
      const c = ownedConnections(state).find((x) => x.id === params[1]);
      if (!l || !c) return json(route, 404, NOT_FOUND);
      if (typeof body.optedOut !== "boolean") return json(route, 400, { message: "optedOut must be true or false" });
      l.optedOutConnectionIds = l.optedOutConnectionIds.filter((id) => id !== c.id);
      if (body.optedOut) l.optedOutConnectionIds.push(c.id);
      return json(route, 200, { labelId: l.id, connectionId: c.id, optedOut: body.optedOut });
    }),
  ],
];

export interface MockApi {
  state: MockState;
  /** Push a Socket.IO event to the page, e.g. emit("job-progress", { connectionId, progress: 40 }). */
  emit: (event: string, payload: unknown) => void;
}

/** Registers the API and socket mocks on `page`. Call before `page.goto`. */
export async function mockApi(page: Page, state: MockState = emptyState()): Promise<MockApi> {
  const socket = await mockSocket(page);

  // Stand-in for Google's consent screen and the backend callback behind it: connects (or reconnects) a mailbox,
  // or fails with `state.connectError`, then sends the browser back to Settings the way the callback does.
  await page.route(/^https:\/\/accounts\.google\.com\//, (route) => {
    const google = new URL(route.request().url()).searchParams;
    const flow = google.get("mock_flow") ?? "new";
    if (google.get("mock_link")) {
      // The link flow (Hina): Google sends the browser back to the shell page /app/shiori/connect/google with a code and the
      // state it was given; nothing is connected until the page posts them to /connections/google/complete.
      const query = state.connectError === "access_denied" ? "error=access_denied" : `code=mock-code&state=${encodeURIComponent(google.get("state") ?? "")}`;
      return route.fulfill({
        status: 302,
        headers: { location: `http://localhost:5173/e2e/harness/host.html?at=${encodeURIComponent(`/connect/google?${query}`)}${state.hostQuery}` },
      });
    }
    const back = (query: string) =>
      route.fulfill({ status: 302, headers: { location: `http://localhost:5173/settings?${query}` } });
    if (state.connectError) return back(`error=${encodeURIComponent(state.connectError)}`);
    if (flow === "new") {
      const id = crypto.randomUUID();
      state.connections.push({
        id,
        accountId: state.sessionAccountId!,
        provider: "gmail",
        address: `new-${state.connections.length + 1}@example.com`,
        status: "active",
        schedule: defaultSchedule(),
        isRunning: false,
        lastProcessedAt: null,
      });
      return back(`connected=${id}`);
    }
    const existing = ownedConnections(state).find((c) => c.id === flow);
    if (!existing) return back("error=not_found");
    existing.status = "active";
    return back(`connected=${existing.id}`);
  });

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*?\/api(?=\/)/, "");
    const method = request.method();

    if (method === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": origin(route),
          "access-control-allow-credentials": "true",
          "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
          "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "content-type",
        },
      });
    }

    state.calls.push(`${method} ${path}`);
    state.urls.push(`${method} ${path}${url.search}`);
    let body: Record<string, unknown> = {};
    try {
      body = (request.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    state.bodies.push({ call: `${method} ${path}`, body });
    const forced = state.forced[`${method} ${path}`];
    if (forced) return json(route, forced.status, forced.body);
    // Hosted screens ask whether the Google app is there; unless a test says otherwise it is configured by the host.
    if (method === "GET" && path === "/setup/google") return json(route, 200, { configured: true, source: "config", canChange: false, redirectUri: null });
    for (const [m, re, handler] of routes) {
      if (m !== method) continue;
      const match = re.exec(path);
      if (match) return handler({ route, url, params: match.slice(1).map(decodeURIComponent), body, state });
    }
    return json(route, 404, { message: `No mock for ${method} ${path}` });
  });

  return { state, emit: socket.emit };
}

/**
 * `test` with an automatic `consoleErrors` fixture: any console error, uncaught page error, failed request or
 * HTTP >= 400 response that the test did not declare fails the test. Declare expected responses with
 * `expectResponse("POST /auth/login 401")`. The signed-out probe `GET /auth/me 401` is always expected.
 */
export const test = base.extend<{
  consoleErrors: string[];
  expectResponse: (signature: string) => void;
  /** Declares a browser console error the test provokes on purpose (the message frame's own "blocked by CSP" notes). */
  expectConsole: (pattern: RegExp) => void;
}>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern
  expectConsole: async ({}, run) => {
    consolePatterns.length = 0;
    await run((pattern) => consolePatterns.push(pattern));
  },
  expectResponse: async ({ page }, run, testInfo) => {
    const set = allowedFor(testInfo.testId);
    page.once("close", () => allowedByTest.delete(testInfo.testId));
    await run((signature) => set.add(signature));
  },
  consoleErrors: [
    // expectResponse is requested so its allow-list exists before the listeners start.
    async ({ page, expectResponse, expectConsole }, run, testInfo) => {
      void expectConsole;
      expectResponse("GET /auth/me 401"); // the signed-out probe
      const errors: string[] = [];
      const allowed = allowedFor(testInfo.testId);
      page.on("console", (msg) => {
        // "Failed to load resource" lines are covered (with method and path) by the response listener below.
        if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource") && !consolePatterns.some((p) => p.test(msg.text())))
          errors.push(`console: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
      page.on("requestfailed", (req) => {
        const reason = req.failure()?.errorText ?? "";
        // "csp" is the browser enforcing a Content-Security-Policy. It is expected only from the message frame (the sandboxed
        // srcdoc iframe), where blocking is the point; a CSP block anywhere else is the app breaking its own page. The
        // frame's matching console error is still checked (expectConsole).
        const fromMessageFrame = req.frame()?.url() === "about:srcdoc";
        if (!reason.includes("ERR_ABORTED") && !(reason === "csp" && fromMessageFrame)) errors.push(`requestfailed: ${req.method()} ${req.url()} ${reason}`);
      });
      page.on("response", (res) => {
        if (res.status() < 400) return;
        const path = new URL(res.url()).pathname.replace(/^.*?\/api(?=\/)/, "");
        const signature = `${res.request().method()} ${path} ${res.status()}`;
        if (!allowed.has(signature)) errors.push(`response: ${signature}`);
      });
      await run(errors);
      expect(errors, "unexpected console errors or failed requests").toEqual([]);
    },
    { auto: true },
  ],
});

const consolePatterns: RegExp[] = [];
const allowedByTest = new Map<string, Set<string>>();
function allowedFor(testId: string) {
  let set = allowedByTest.get(testId);
  if (!set) {
    set = new Set(["GET /auth/me 401"]);
    allowedByTest.set(testId, set);
  }
  return set;
}

export { expect };
