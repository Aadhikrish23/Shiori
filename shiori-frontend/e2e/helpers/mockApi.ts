import { test as base, expect, type Page, type Route } from "@playwright/test";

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
  action: "needs_action" | "info" | "noise";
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
  status: string;
  progress: number;
}

export interface MockState {
  accounts: MockAccount[];
  sessionAccountId: string | null;
  connections: MockConnection[];
  emails: MockEmail[];
  labels: MockLabel[];
  jobs: MockJob[];
  /** Verbs of API calls seen, e.g. "POST /auth/login". Tests assert on this. */
  calls: string[];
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

/** Empty server: nobody signed in, no data. */
export const emptyState = (): MockState => ({
  accounts: [],
  sessionAccountId: null,
  connections: [],
  emails: [],
  labels: [],
  jobs: [],
  calls: [],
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
    type: action === "noise" ? "promo" : "personal",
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

type Ctx = { route: Route; url: URL; params: string[]; body: Record<string, unknown>; state: MockState };
type Handler = (c: Ctx) => Promise<void> | void;

const csv = (v: string | null) => (v ? v.split(",").filter(Boolean) : null);

const ownedConnections = (state: MockState) =>
  state.connections.filter((c) => c.accountId === state.sessionAccountId);

const chosen = (state: MockState, url: URL) => {
  const ids = csv(url.searchParams.get("connectionIds"));
  const mine = ownedConnections(state);
  return ids ? mine.filter((c) => ids.includes(c.id)) : mine;
};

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

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const requireSession =
  (fn: Handler): Handler =>
  (c) => {
    if (!c.state.sessionAccountId) return json(c.route, 401, { message: "Not signed in" });
    return fn(c);
  };

const routes: Array<[string, RegExp, Handler]> = [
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
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      if (!email.includes("@") || password.length < 8)
        return json(route, 400, { message: "Enter a valid email and a password of at least 8 characters" });
      if (state.accounts.some((a) => a.email === email))
        return json(route, 409, { message: "An account with this email already exists" });
      state.accounts.push({
        id: crypto.randomUUID(),
        email,
        password,
        displayName: String(body.displayName ?? ""),
        verified: false,
        plan: "free",
      });
      return json(route, 201, { message: "Check your email for a verification link" });
    },
  ],
  [
    "POST",
    /^\/auth\/login$/,
    ({ route, body, state }) => {
      const email = String(body.email ?? "").trim().toLowerCase();
      const a = state.accounts.find((x) => x.email === email);
      if (!a || a.password !== body.password)
        return json(route, 401, { message: "Email or password is incorrect" });
      if (!a.verified)
        return json(route, 403, { message: "Verify your email before signing in", code: "unverified" });
      state.sessionAccountId = a.id;
      return json(route, 200, {
        user: { id: a.id, email: a.email, displayName: a.displayName, plan: a.plan },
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
    requireSession(({ route, state }) => {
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
      return route.fulfill({ status: 302, headers: { location: `${origin(route)}/settings?connected=${id}` } });
    }),
  ],
  [
    "POST",
    /^\/connections\/([^/]+)\/reconnect$/,
    requireSession(({ route, params, state }) => {
      const c = ownedConnections(state).find((x) => x.id === params[0]);
      if (!c) return json(route, 404, NOT_FOUND);
      return json(route, 200, { url: `http://localhost:3000/api/connections/google/start?connectionId=${c.id}` });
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
      c.schedule = { ...c.schedule, ...(body as Partial<MockSchedule>) };
      return json(route, 200, { message: "Schedule saved" });
    }),
  ],
  // ---- email: processing and jobs ----
  [
    "POST",
    /^\/email\/process-(user|custom|bulk)$/,
    requireSession(({ route, body, state }) => {
      const ids = (body.connectionIds as string[] | undefined) ?? ownedConnections(state).filter((c) => c.status === "active").map((c) => c.id);
      const jobs = ids.map((connectionId) => ({ connectionId, status: "waiting", progress: 0 }));
      state.jobs.push(...jobs);
      return json(route, 200, { message: "Job added", jobs, skipped: [] });
    }),
  ],
  [
    "GET",
    /^\/email\/job-status$/,
    requireSession(({ route, state }) => json(route, 200, { jobs: state.jobs })),
  ],
  [
    "POST",
    /^\/email\/cancel-job$/,
    requireSession(({ route, body, state }) => {
      state.jobs = state.jobs.filter((j) => j.connectionId !== body.connectionId);
      return json(route, 200, { message: "Job cancelled" });
    }),
  ],
  [
    "POST",
    /^\/email\/archiveall$/,
    requireSession(({ route, body, state }) => {
      const ids = (body.connectionIds as string[] | undefined) ?? ownedConnections(state).map((c) => c.id);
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
      const ids = chosen(state, url).map((c) => c.id);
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
      const ids = chosen(state, url).map((c) => c.id);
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
      const processed = state.emails.filter((e) => conns.some((c) => c.id === e.connectionId)).length;
      return json(route, 200, {
        totalEmailsFetched: processed + 20 * conns.length,
        totalProcessed: processed,
        totalUnprocessed: 20 * conns.length,
        skipped: conns.filter((c) => c.status === "needs_reconnect").map((c) => c.id),
      });
    }),
  ],
  [
    "GET",
    /^\/email\/list$/,
    requireSession(({ route, url, state }) => {
      const q = url.searchParams;
      const ids = chosen(state, url).map((c) => c.id);
      const page = Math.max(1, Number(q.get("page") ?? 1));
      const limit = Math.min(100, Math.max(1, Number(q.get("limit") ?? 20)));
      let rows = state.emails.filter((e) => ids.includes(e.connectionId));
      if (q.get("action")) rows = rows.filter((e) => e.action === q.get("action"));
      if (q.get("type")) rows = rows.filter((e) => e.type === q.get("type"));
      if (q.get("label")) rows = rows.filter((e) => e.category === q.get("label"));
      rows = rows.filter((e) => e.isArchived === (q.get("isArchived") === "true"));
      if (q.get("isImportant") === "true") rows = rows.filter((e) => e.isImportant);
      rows.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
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
      return json(route, 200, {
        messageId: e.externalId,
        connectionId: e.connectionId,
        subject: e.subject,
        from: e.from,
        body: e.body,
        snippet: e.snippet,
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
      if (params[2] === "mark-important") Object.assign(e, { isImportant: true, action: "needs_action" });
      if (params[2] === "unmark-important") Object.assign(e, { isImportant: false, action: "info" });
      if (params[2] === "archive") Object.assign(e, { isArchived: true, action: "noise" });
      if (params[2] === "unarchive") Object.assign(e, { isArchived: false, action: "info" });
      return json(route, 200, { success: true });
    }),
  ],
  // ---- labels ----
  ["GET", /^\/labels$/, requireSession(({ route, state }) => json(route, 200, state.labels.filter((l) => l.accountId === state.sessionAccountId)))],
  [
    "POST",
    /^\/labels$/,
    requireSession(({ route, body, state }) => {
      const label: MockLabel = {
        id: crypto.randomUUID(),
        accountId: state.sessionAccountId!,
        name: String(body.name ?? ""),
        tags: (body.tags as string[]) ?? [],
        description: String(body.description ?? ""),
        optedOutConnectionIds: [],
      };
      state.labels.push(label);
      return json(route, 200, label);
    }),
  ],
  [
    "PUT",
    /^\/labels\/([^/]+)$/,
    requireSession(({ route, params, body, state }) => {
      const l = state.labels.find((x) => x.id === params[0] && x.accountId === state.sessionAccountId);
      if (!l) return json(route, 404, NOT_FOUND);
      Object.assign(l, { name: body.name ?? l.name, tags: body.tags ?? l.tags, description: body.description ?? l.description });
      return json(route, 200, l);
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

/** Engine.IO v4 / Socket.IO handshake over a fully mocked WebSocket, so the app's socket connects and stays quiet. */
const mockSocket = async (page: Page, sockets: Array<(event: string, payload: unknown) => void>) => {
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    ws.send("0" + JSON.stringify({ sid: "mock-engine", upgrades: [], pingInterval: 3_600_000, pingTimeout: 3_600_000, maxPayload: 1_000_000 }));
    ws.onMessage((message) => {
      const text = String(message);
      if (text.startsWith("40")) ws.send('40{"sid":"mock-socket"}');
      else if (text === "2") ws.send("3");
    });
    sockets.push((event, payload) => ws.send(`42${JSON.stringify([event, payload])}`));
  });
};

export interface MockApi {
  state: MockState;
  /** Push a Socket.IO event to the page, e.g. emit("job-progress", { connectionId, progress: 40 }). */
  emit: (event: string, payload: unknown) => void;
}

/** Registers the API and socket mocks on `page`. Call before `page.goto`. */
export async function mockApi(page: Page, state: MockState = emptyState()): Promise<MockApi> {
  const sockets: Array<(event: string, payload: unknown) => void> = [];
  await mockSocket(page, sockets);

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
    let body: Record<string, unknown> = {};
    try {
      body = (request.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    for (const [m, re, handler] of routes) {
      if (m !== method) continue;
      const match = re.exec(path);
      if (match) return handler({ route, url, params: match.slice(1).map(decodeURIComponent), body, state });
    }
    return json(route, 404, { message: `No mock for ${method} ${path}` });
  });

  return { state, emit: (event, payload) => sockets.forEach((send) => send(event, payload)) };
}

/**
 * `test` with an automatic `consoleErrors` fixture: any console error, uncaught page error, failed request or
 * HTTP >= 400 response that the test did not declare fails the test. Declare expected responses with
 * `expectResponse("POST /auth/login 401")`. The signed-out probe `GET /auth/me 401` is always expected.
 */
export const test = base.extend<{
  consoleErrors: string[];
  expectResponse: (signature: string) => void;
}>({
  expectResponse: async ({ page }, run, testInfo) => {
    const set = allowedFor(testInfo.testId);
    page.once("close", () => allowedByTest.delete(testInfo.testId));
    await run((signature) => set.add(signature));
  },
  consoleErrors: [
    // expectResponse is requested so its allow-list exists before the listeners start.
    async ({ page, expectResponse }, run, testInfo) => {
      expectResponse("GET /auth/me 401"); // the signed-out probe
      const errors: string[] = [];
      const allowed = allowedFor(testInfo.testId);
      page.on("console", (msg) => {
        // "Failed to load resource" lines are covered (with method and path) by the response listener below.
        if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource"))
          errors.push(`console: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
      page.on("requestfailed", (req) => {
        const reason = req.failure()?.errorText ?? "";
        if (!reason.includes("ERR_ABORTED")) errors.push(`requestfailed: ${req.method()} ${req.url()} ${reason}`);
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
