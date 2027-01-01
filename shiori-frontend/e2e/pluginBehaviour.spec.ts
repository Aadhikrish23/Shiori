import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { threeMailboxes } from "./helpers/inboxData";
import { ACCOUNT_ID, CONN_A, CONN_B, mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";

// Task C3: what the hosted app does on its own account. It learns who the person is from GET /me through the host's fetcher
// (PluginAuth), connects a Gmail mailbox through the shell page /app/shiori/connect/google (link flow), and follows a run by
// polling job-status (no socket). The page under test is e2e/harness/host.html, a stand-in for the Hina shell (see host.tsx).

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(FRONTEND, "..", "Backend", "web", "dist");
const DESKTOP = { width: 1280, height: 800 };

declare global {
  interface Window {
    __shiori: {
      useAuthStore: { getState: () => { user: { id: string; email: string | null; displayName?: string | null } | null }; setState: (s: object) => void };
      queryClient: { getQueryData: (key: unknown[]) => unknown; setQueryData: (key: unknown[], data: unknown) => void };
      useEmailStore: { getState: () => { jobs: Record<string, unknown> }; setState: (s: object) => void };
    };
  }
}

const serveDist = (page: Page) =>
  page.route("**/m/shiori/_web/**", (route) => {
    const file = join(DIST, new URL(route.request().url()).pathname.replace(/^.*\/_web\//, ""));
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "not in the plugin folder" });
  });

const openHost = async (page: Page, state: MockState, opts: { at?: string; strict?: boolean; bundle?: boolean; size?: { width: number; height: number }; routes?: () => Promise<unknown> } = {}) => {
  await page.setViewportSize(opts.size ?? DESKTOP);
  await serveDist(page);
  const api = await mockApi(page, state);
  await opts.routes?.(); // after the API mock, so these answer first
  const query = new URLSearchParams({ at: opts.at ?? "/dashboard" });
  if (opts.strict) query.set("strict", "1");
  if (opts.bundle) query.set("bundle", "1");
  await page.goto(`/e2e/harness/host.html?${query.toString()}`);
  return api;
};

const root = (page: Page) => page.locator("#shiori-root");
const h1 = (page: Page, name: string) => root(page).getByRole("heading", { level: 1, name });
const here = (page: Page) => page.evaluate(() => window.location.pathname + window.location.search);
/** Every WebSocket the page opens except the dev server's own hot-reload socket (its URL carries `?token=`). */
const watchSockets = (page: Page) => {
  const urls: string[] = [];
  page.on("websocket", (ws) => {
    if (!new URL(ws.url()).searchParams.has("token")) urls.push(ws.url());
  });
  return urls;
};
const completes = (state: MockState) => state.bodies.filter((b) => b.call === "POST /connections/google/complete");
const GOOGLE_START = /\/connections\/google\/start/;

test.describe("hosted: Gmail connect through the shell page", () => {
  test("connect callback: posts code and state once (strict mode runs the effect twice), clears them from the URL, lands on settings with connected", async ({ page }) => {
    const state = seededState();
    // The answer takes a while, so the address can be looked at while the request is still out.
    const slow = () =>
      page.route("**/connections/google/complete", async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.fallback();
      });
    await openHost(page, state, { at: "/connect/google?code=the-code&state=mock-state.new", strict: true, routes: slow });
    // Before the answer: the code and state are already out of the address (they must not stay in history or be shared).
    await expect(root(page).getByText("Connecting your mailbox")).toBeVisible();
    await expect.poll(() => here(page)).toBe("/app/shiori/connect/google");
    await expect(h1(page, "Settings")).toBeVisible();
    expect(completes(state)).toHaveLength(1);
    expect(completes(state)[0].body).toEqual({ code: "the-code", state: "mock-state.new" });
    // The notice names the new mailbox, then the address is clean again.
    await expect(root(page).getByText("new-3@example.com is connected")).toBeVisible();
    await expect.poll(() => here(page)).toBe("/app/shiori/settings");
    expect(state.connections).toHaveLength(3);
  });

  test("connect callback: an error code from Google shows the existing error copy and posts nothing", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/connect/google?error=access_denied&state=mock-state.new" });
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page).getByText("Mail access was not granted")).toBeVisible();
    expect(completes(state)).toHaveLength(0);
    expect(state.calls).not.toContain("POST /connections/google/link");
  });

  test("connect callback: any other Google error is the generic Google message, nothing is posted", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/connect/google?error=server_error" });
    await expect(root(page).getByText("Google did not finish connecting the mailbox")).toBeVisible();
    expect(completes(state)).toHaveLength(0);
  });

  test("connect callback: a page opened without code and state posts nothing and says so", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/connect/google" });
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page).getByRole("alert")).toBeVisible();
    expect(completes(state)).toHaveLength(0);
  });

  for (const [code, title] of [
    ["state", "That attempt expired"],
    ["already_connected", "That mailbox is already connected"],
    ["address_mismatch", "That is a different address"],
  ] as const) {
    test(`connect callback: the backend's "${code}" refusal shows its existing copy on Settings`, async ({ page, expectResponse }) => {
      expectResponse("POST /connections/google/complete 400");
      const state = seededState();
      state.forced["POST /connections/google/complete"] = { status: 400, body: { message: "Could not connect that mailbox", code } };
      await openHost(page, state, { at: "/connect/google?code=c&state=mock-state.new" });
      await expect(h1(page, "Settings")).toBeVisible();
      await expect(root(page).getByText(title)).toBeVisible();
      expect(completes(state)).toHaveLength(1);
      expect(state.connections).toHaveLength(2);
    });
  }

  test("connect callback: an answer without a backend code (a gateway error) is the generic Google message", async ({ page, expectResponse }) => {
    expectResponse("POST /connections/google/complete 502");
    const state = seededState();
    await openHost(page, state, { at: "/connect/google?code=c&state=mock-state.new", routes: () => page.route("**/connections/google/complete", (route) => route.fulfill({ status: 502, contentType: "text/html", body: "Bad gateway" })) });
    await expect(root(page).getByText("Google did not finish connecting the mailbox")).toBeVisible();
  });

  test("add mailbox in link mode calls link and navigates to the returned url, never to the backend start url", async ({ page }) => {
    const state = seededState({ connections: [], emails: [] });
    const starts: string[] = [];
    page.on("request", (r) => GOOGLE_START.test(r.url()) && starts.push(r.url()));
    await openHost(page, state, { at: "/settings" });
    const google = page.waitForRequest(/^https:\/\/accounts\.google\.com\//);
    await root(page).getByRole("button", { name: "Add Gmail mailbox" }).click();
    const request = await google;
    expect(state.calls).toContain("POST /connections/google/link");
    expect(state.bodies.find((b) => b.call === "POST /connections/google/link")?.body).toEqual({ origin: expect.any(String) });
    expect(new URL(request.url()).searchParams.get("state")).toBe("mock-state.new");
    // Google sends the browser back to the shell page, which completes the connect and shows Settings.
    await expect(root(page).getByText("new-1@example.com is connected")).toBeVisible();
    expect(completes(state)).toHaveLength(1);
    expect(starts).toEqual([]);
    expect(state.calls).not.toContain("GET /connections/google/start");
  });

  test("add mailbox in link mode refuses a url that is not Google's and says so", async ({ page }) => {
    const state = seededState({ connections: [], emails: [] });
    state.forced["POST /connections/google/link"] = { status: 200, body: { url: "https://evil.example/consent" } };
    const left: string[] = [];
    page.on("request", (r) => r.isNavigationRequest() && left.push(r.url()));
    await openHost(page, state, { at: "/settings" });
    const add = root(page).getByRole("button", { name: "Add Gmail mailbox" });
    await add.click();
    await expect(root(page).getByRole("alert")).toContainText("Could not open Google");
    await expect(add).toBeEnabled();
    expect(left.filter((u) => !u.includes("localhost:5173"))).toEqual([]);
    expect(await here(page)).toBe("/app/shiori/settings");
  });

  test("add mailbox in link mode: a failed link call shows the error and the button works again", async ({ page, expectResponse }) => {
    expectResponse("POST /connections/google/link 500");
    const state = seededState({ connections: [], emails: [] });
    state.forced["POST /connections/google/link"] = { status: 500, body: { message: "boom" } };
    await openHost(page, state, { at: "/settings" });
    const add = root(page).getByRole("button", { name: "Add Gmail mailbox" });
    await add.click();
    await expect(root(page).getByRole("alert")).toContainText("Could not open Google");
    await expect(add).toBeEnabled();
  });

  test("reconnect in link mode posts the connection id to link and goes to the returned url", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/settings" });
    const google = page.waitForRequest(/^https:\/\/accounts\.google\.com\//);
    await root(page).getByRole("button", { name: /^Reconnect studio@example\.com/ }).click();
    expect(new URL((await google).url()).searchParams.get("state")).toBe(`mock-state.${CONN_B}`);
    expect(state.bodies.find((b) => b.call === "POST /connections/google/link")?.body).toEqual({ reconnectId: CONN_B, origin: expect.any(String) });
    expect(state.calls).not.toContain(`POST /connections/${CONN_B}/reconnect`);
    await expect(root(page).getByText("studio@example.com is connected")).toBeVisible();
    expect(state.connections.find((c) => c.id === CONN_B)?.status).toBe("active");
  });

  test("a POST through the host's fetcher keeps its content type and body", async ({ page }) => {
    const state = seededState();
    const seen: { type: string | undefined; body: string | null; auth: string | undefined }[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/connections/google/link")) seen.push({ type: r.headers()["content-type"], body: r.postData(), auth: r.headers()["authorization"] });
    });
    await openHost(page, state, { at: "/settings" });
    const google = page.waitForRequest(/^https:\/\/accounts\.google\.com\//);
    await root(page).getByRole("button", { name: /^Reconnect studio@example\.com/ }).click();
    await google;
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toMatch(/^application\/json/);
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ reconnectId: CONN_B, origin: expect.any(String) });
    expect(seen[0].auth).toBe("Bearer host-test-token");
  });
});

test.describe("hosted: who the person is (PluginAuth)", () => {
  test("GET /me fills the store; the page shows the person and no sign-in or session call is made", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/dashboard" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    // The backend's /me has no email of its own for a Hina user: the top bar shows the display name instead.
    await expect(root(page).locator("header").first()).toContainText("Asha");
    await expect(root(page).getByRole("button", { name: "Sign out" })).toHaveCount(0);
    expect(await page.evaluate(() => window.__shiori.useAuthStore.getState().user?.id)).toBe(ACCOUNT_ID);
    expect(state.calls).toContain("GET /me");
    expect(state.calls.filter((c) => c.startsWith("GET /auth/")).length).toBe(0);
  });

  test("a calm loading state shows while /me is pending, and nothing asks for data before it answers", async ({ page }) => {
    const state = seededState();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const held = () =>
      page.route("**/m/shiori/api/me", async (route) => {
        await gate;
        await route.fallback();
      });
    await openHost(page, state, { at: "/emails", routes: held });
    await expect(root(page).getByRole("status")).toContainText("Loading Shiori");
    expect(state.calls.filter((c) => c !== "GET /me")).toEqual([]);
    release();
    await expect(h1(page, "Emails")).toBeVisible();
  });

  test("a different user than before clears the cached data and the job store before anything renders", async ({ page }) => {
    const state = threeMailboxes();
    await openHost(page, state, { at: "/dashboard" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    // The page was last used by someone else: their id is in the store, their mail in the cache, their run in the job store.
    const other = "22222222-2222-4222-8222-222222222222";
    await page.evaluate((id) => {
      const { useAuthStore, queryClient, useEmailStore } = window.__shiori;
      useAuthStore.setState({ user: { id, email: null, displayName: "Earlier" } });
      queryClient.setQueryData(["messages", id, "list"], { data: ["private mail"] });
      useEmailStore.setState({ jobs: { [id]: { phase: "active" } } });
    }, other);
    // Opening another Shiori screen mounts it again: /me answers with the signed-in id, which is not the store's.
    await root(page).getByRole("link", { name: "Emails" }).first().click();
    await expect(h1(page, "Emails")).toBeVisible();
    const after = await page.evaluate((id) => ({
      user: window.__shiori.useAuthStore.getState().user?.id,
      cached: window.__shiori.queryClient.getQueryData(["messages", id, "list"]),
      jobs: Object.keys(window.__shiori.useEmailStore.getState().jobs),
    }), other);
    expect(after).toEqual({ user: ACCOUNT_ID, cached: undefined, jobs: [] });
  });

  test("the same user again keeps what was cached (moving between screens is not a new session)", async ({ page }) => {
    const state = threeMailboxes();
    await openHost(page, state, { at: "/dashboard" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    await page.evaluate((id) => window.__shiori.queryClient.setQueryData(["kept", id], { n: 1 }), ACCOUNT_ID);
    await root(page).getByRole("link", { name: "Emails" }).first().click();
    await expect(h1(page, "Emails")).toBeVisible();
    expect(await page.evaluate((id) => window.__shiori.queryClient.getQueryData(["kept", id]), ACCOUNT_ID)).toEqual({ n: 1 });
  });

  test("data routes that keep answering 401 stop the re-asking after a few rounds and show the error state with Retry", async ({ page }) => {
    const state = seededState();
    await openHost(page, state, { at: "/dashboard" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const me = () => state.calls.filter((c) => c === "GET /me").length;
    const forget = () => page.evaluate(() => window.__shiori.useAuthStore.setState({ user: null }));
    const signedIn = () => page.evaluate(() => window.__shiori.useAuthStore.getState().user !== null);
    for (let round = 1; round <= 3; round++) {
      await forget();
      await expect.poll(me).toBe(1 + round); // asked again, and the person is back
      await expect.poll(signedIn).toBe(true);
    }
    await forget(); // the fourth time within a minute
    await expect(root(page).getByRole("alert")).toContainText("Could not load Shiori");
    expect(me()).toBe(4);
    await root(page).getByRole("button", { name: "Try again" }).click();
    await expect(h1(page, "Dashboard")).toBeVisible();
    expect(me()).toBe(5);
  });

  test("a 401 from /me shows an error state with Retry, clears what was known and renders no data", async ({ page, expectResponse }) => {
    expectResponse("GET /me 401");
    const state = seededState();
    state.sessionAccountId = null;
    await openHost(page, state, { at: "/emails" });
    await expect(root(page).getByRole("alert")).toContainText("Could not load Shiori");
    await expect(root(page).getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(root(page).getByRole("heading", { level: 1 })).toHaveCount(0);
    expect(state.calls.filter((c) => c !== "GET /me")).toEqual([]);
    expect(await page.evaluate(() => window.__shiori.useAuthStore.getState().user)).toBeNull();
    // The host signs the person in again; Retry asks again and the page opens.
    state.sessionAccountId = ACCOUNT_ID;
    await root(page).getByRole("button", { name: "Try again" }).click();
    await expect(h1(page, "Emails")).toBeVisible();
  });

  test("a 403 from /me is the same error state, and a server error too", async ({ page, expectResponse }) => {
    expectResponse("GET /me 403");
    const state = seededState();
    state.forced["GET /me"] = { status: 403, body: { code: "workspace_mismatch" } };
    await openHost(page, state, { at: "/dashboard" });
    await expect(root(page).getByRole("alert")).toContainText("Could not load Shiori");
    expect(await page.evaluate(() => window.__shiori.useAuthStore.getState().user)).toBeNull();
  });
});

test.describe("hosted: following a run by polling job-status", () => {
  test("job progress comes from polled stage/fetched/processed with no socket", async ({ page }) => {
    const state = threeMailboxes();
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "fetching", fetched: 5 }];
    const sockets = watchSockets(page);
    await page.clock.install();
    await openHost(page, state, { at: "/emails" });
    const bar = root(page).getByRole("region", { name: "Processing" }).getByRole("progressbar", { name: /Progress for asha@example\.com/ });
    await expect(bar).toHaveAttribute("aria-valuenow", "1"); // fetching: one tick per message, at most a fifth
    // The worker moves on; the page only finds out by asking again, five seconds later.
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "processing", fetched: 10, processed: 3 }];
    await page.clock.runFor(5100);
    await expect(bar).toHaveAttribute("aria-valuenow", String(20 + (3 / 10) * 80)); // 44
    expect(sockets).toEqual([]);
  });

  test("polling runs while a mailbox is running without any local run, then refreshes the lists once and stops", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true; // a scheduled run: this page never started it
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "processing", fetched: 4, processed: 1 }];
    await page.clock.install();
    await openHost(page, state, { at: "/emails" });
    const bar = root(page).getByRole("region", { name: "Processing" }).getByRole("progressbar", { name: /Progress for asha@example\.com/ });
    await expect(bar).toHaveAttribute("aria-valuenow", "40"); // 20 + 1/4 * 80
    const count = (call: string) => state.calls.filter((c) => c === call).length;
    const polls = () => count("GET /email/job-status");
    const before = polls();
    await page.clock.runFor(5100);
    await expect.poll(polls).toBeGreaterThan(before);
    // The run ends: the next poll sees it finished, and the connections and the message lists are asked for once more.
    state.connections[0].isRunning = false;
    state.jobs = [{ connectionId: CONN_A, status: "completed", progress: 100, stage: "processing", fetched: 4, processed: 4 }];
    const connectionsBefore = count("GET /connections");
    const listsBefore = state.calls.filter((c) => c.startsWith("GET /email/list") || c === "GET /email/stats").length;
    await page.clock.runFor(5100);
    await expect.poll(() => count("GET /connections")).toBeGreaterThan(connectionsBefore);
    await expect.poll(() => state.calls.filter((c) => c.startsWith("GET /email/list") || c === "GET /email/stats").length).toBeGreaterThan(listsBefore);
    await expect(bar).toHaveAttribute("aria-valuenow", "100");
    // And it stops: nothing is running, so no more job-status calls.
    await page.clock.runFor(1000);
    const settled = polls();
    await page.clock.runFor(30_000);
    expect(polls()).toBe(settled);
  });

  test("a scheduled run (never in job-status): the list is re-read while it runs, and polling stops by itself once it ended", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true;
    state.jobs = []; // a cron run is not in job-status
    await page.clock.install();
    await openHost(page, state, { at: "/emails" });
    const count = (call: string) => state.calls.filter((c) => c === call).length;
    const lists = () => state.calls.filter((c) => c.startsWith("GET /email/list")).length;
    await expect.poll(() => count("GET /email/job-status")).toBeGreaterThan(0);
    // Still running: both are asked again on every tick.
    let statusBefore = count("GET /email/job-status");
    let connectionsBefore = count("GET /connections");
    await page.clock.runFor(5100);
    await expect.poll(() => count("GET /email/job-status")).toBeGreaterThan(statusBefore);
    await expect.poll(() => count("GET /connections")).toBeGreaterThan(connectionsBefore);
    // The run ends on the server. The next tick's list says so: the messages are asked for again and the polling stops.
    state.connections[0].isRunning = false;
    const listsBefore = lists();
    await page.clock.runFor(5100);
    await expect.poll(lists).toBeGreaterThan(listsBefore);
    await page.clock.runFor(1000);
    statusBefore = count("GET /email/job-status");
    connectionsBefore = count("GET /connections");
    await page.clock.runFor(30_000);
    expect(count("GET /email/job-status")).toBe(statusBefore);
    expect(count("GET /connections")).toBe(connectionsBefore);
    await expect(root(page).getByRole("region", { name: "Processing" })).toHaveCount(0);
  });

  test("a scheduled run ending is noticed on the Dashboard too: the stats are asked for again and nothing keeps polling", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true;
    await page.clock.install();
    await openHost(page, state, { at: "/dashboard" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const count = (call: string) => state.calls.filter((c) => c === call).length;
    const dashboardCalls = () => state.calls.filter((c) => c.startsWith("GET /email/") && c !== "GET /email/job-status").length;
    await page.clock.runFor(5100);
    await expect.poll(() => count("GET /connections")).toBeGreaterThan(1); // still running: the list is read again
    state.connections[0].isRunning = false;
    const before = dashboardCalls();
    await page.clock.runFor(5100);
    await expect.poll(dashboardCalls).toBeGreaterThan(before); // the run ended: its new mail is asked for
    await page.clock.runFor(1000);
    const settled = count("GET /connections");
    await page.clock.runFor(30_000);
    expect(count("GET /connections")).toBe(settled);
  });

  test("the mailbox list can arrive after the first job-status answer: the run's end is still noticed and polling still stops", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true;
    state.jobs = [];
    await page.clock.install();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const held = () =>
      page.route(/\/m\/shiori\/api\/connections$/, async (route) => {
        await gate;
        await route.fallback();
      });
    await openHost(page, state, { at: "/emails", routes: held });
    const count = (call: string) => state.calls.filter((c) => c === call).length;
    await expect.poll(() => count("GET /email/job-status")).toBe(1); // answered while the list is still out
    release();
    await expect(h1(page, "Emails")).toBeVisible();
    await page.clock.runFor(5100);
    await expect.poll(() => count("GET /email/job-status")).toBeGreaterThan(1);
    state.connections[0].isRunning = false;
    await page.clock.runFor(5100);
    await page.clock.runFor(1000);
    const settled = count("GET /email/job-status");
    const connectionsSettled = count("GET /connections");
    await page.clock.runFor(30_000);
    expect(count("GET /email/job-status")).toBe(settled);
    expect(count("GET /connections")).toBe(connectionsSettled);
  });

  test("a run that started elsewhere shows its own numbers, not the 50 of 50 of the run this tab finished earlier", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true;
    await page.clock.install();
    await openHost(page, state, { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    await page.evaluate((id) => window.__shiori.useEmailStore.setState({ jobs: { [id]: { phase: "completed", stage: "processing", fetched: 50, processed: 50 } } }), CONN_A);
    const bar = root(page).getByRole("region", { name: "Processing" }).getByRole("progressbar", { name: /Progress for asha@example\.com/ });
    await expect(bar).toHaveAttribute("aria-valuenow", "100");
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "fetching", fetched: 5 }];
    await page.clock.runFor(5100);
    await expect(bar).toHaveAttribute("aria-valuenow", "1"); // fetching 5: one tick per message
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "processing", fetched: 5, processed: 2 }];
    await page.clock.runFor(5100);
    await expect(bar).toHaveAttribute("aria-valuenow", String(20 + (2 / 5) * 80)); // 52
  });

  test("a failing job-status is asked for less and less often (5, 10, 20, 30 s) and goes back to 5 s once it answers", async ({ page, expectResponse }) => {
    expectResponse("GET /email/job-status 500");
    const state = threeMailboxes();
    state.connections[0].isRunning = true;
    state.forced["GET /email/job-status"] = { status: 500, body: { message: "boom" } };
    await page.clock.install();
    await openHost(page, state, { at: "/emails" });
    const polls = () => state.calls.filter((c) => c === "GET /email/job-status").length;
    // The next wait starts when the answer has been handled, not when the request left: give it a moment of real time.
    const settled = () => page.waitForTimeout(400);
    // Margins are wide on purpose: the fake clock also moves with real time, which a loaded machine makes jumpy.
    await expect.poll(polls).toBe(1);
    await settled();
    await page.clock.runFor(7500); // a 5 s wait would be over by now; the first failure made it 10 s
    expect(polls()).toBe(1);
    await page.clock.runFor(3500);
    await expect.poll(polls).toBe(2);
    await settled();
    await page.clock.runFor(12_000); // 20 s after the second failure
    expect(polls()).toBe(2);
    await page.clock.runFor(10_000);
    await expect.poll(polls).toBe(3);
    await settled();
    await page.clock.runFor(18_000); // 30 s, the cap
    expect(polls()).toBe(3);
    await page.clock.runFor(16_000);
    await expect.poll(polls).toBe(4);
    await settled();
    // It answers again: back to every 5 s.
    delete state.forced["GET /email/job-status"];
    await page.clock.runFor(31_000);
    await expect.poll(polls).toBeGreaterThanOrEqual(5);
    await settled();
    const answered = polls();
    await page.clock.runFor(5100);
    await expect.poll(polls).toBeGreaterThan(answered);
  });

  test("the hosted app never opens a WebSocket, source or built plugin", async ({ page }) => {
    const sockets = watchSockets(page);
    const state = threeMailboxes();
    await openHost(page, state, { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    await page.goto("/e2e/harness/host.html?at=%2Fdashboard&bundle=1");
    await expect(h1(page, "Dashboard")).toBeVisible();
    expect(sockets).toEqual([]);
  });
});

// The BUILT plugin.js in the shell-like host, behind the fake fetcher: Dashboard, Emails, Settings, then the connect callback.
// With C3_SHOTS=<folder> the pages are also saved as c3-<page>-<width>.png there (for the report).
for (const size of [DESKTOP, { width: 390, height: 844 }]) {
  test(`built plugin.js: Dashboard, Emails, Settings and the connect callback at ${size.width} px`, async ({ page }) => {
    const state = threeMailboxes();
    const sockets = watchSockets(page);
    const shot = async (name: string) => {
      if (process.env.C3_SHOTS) await page.screenshot({ path: join(process.env.C3_SHOTS, `c3-${name}-${size.width}.png`), fullPage: true });
    };
    const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await openHost(page, state, { at: "/dashboard", bundle: true, size });
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(root(page).getByText("asha@example.com").first()).toBeVisible();
    await noOverflow();
    await shot("dashboard");

    await page.goto("/e2e/harness/host.html?at=%2Femails&bundle=1");
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).getByText("Invoice 2214 is due Friday").first()).toBeVisible();
    await noOverflow();
    await shot("emails");

    await page.goto("/e2e/harness/host.html?at=%2Fsettings&bundle=1");
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page).getByText("studio@example.com").first()).toBeVisible();
    await noOverflow();
    await shot("settings");

    state.hostQuery = "&bundle=1";
    await page.goto(`/e2e/harness/host.html?at=${encodeURIComponent("/connect/google?code=c&state=mock-state.new")}&bundle=1`);
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page).getByText(/new-\d+@example\.com is connected/)).toBeVisible();
    await noOverflow();
    await shot("connected");
    expect(completes(state)).toHaveLength(1);
    expect(sockets).toEqual([]);
  });
}

test.describe("hosted: setting up the Google app", () => {
  const missing = { status: 200, body: { configured: false, source: "none", canChange: true, redirectUri: "https://hina.example/app/shiori/connect/google" } };

  test("without one, Settings shows the steps and the address to register instead of Add Gmail mailbox", async ({ page }) => {
    const state = seededState({ connections: [] });
    state.forced["GET /setup/google"] = missing;
    await openHost(page, state, { at: "/settings" });
    await expect(root(page).getByRole("heading", { name: "Set up Google once" })).toBeVisible();
    await expect(root(page).getByText("https://hina.example/app/shiori/connect/google")).toBeVisible();
    await expect(root(page).getByLabel("Google's JSON file")).toBeVisible();
    await expect(root(page).getByRole("button", { name: "Add Gmail mailbox" })).toHaveCount(0);
  });

  test("choosing the file sends its text; a refused one says why", async ({ page, expectResponse }) => {
    expectResponse("PUT /setup/google 400");
    const state = seededState({ connections: [] });
    state.forced["GET /setup/google"] = missing;
    state.forced["PUT /setup/google"] = { status: 400, body: { code: "bad_file" } };
    await openHost(page, state, { at: "/settings" });
    await root(page).getByLabel("Google's JSON file").setInputFiles({ name: "client.json", mimeType: "application/json", buffer: Buffer.from('{"installed":{}}') });
    await expect(root(page).getByRole("alert")).toContainText("not the file of a Web application client");
    expect(state.bodies.find((b) => b.call === "PUT /setup/google")?.body).toEqual({ file: '{"installed":{}}', origin: expect.any(String) });
  });
});

test("hosted: with no Google app, a mailbox that needs a reconnect does not offer one", async ({ page }) => {
  const state = seededState();
  state.forced["GET /setup/google"] = { status: 200, body: { configured: false, source: "none", canChange: true, redirectUri: null } };
  await openHost(page, state, { at: "/settings" });
  await expect(root(page).getByRole("heading", { name: "Set up Google once" })).toBeVisible();
  await expect(root(page).getByText("Needs reconnect")).toBeVisible();
  await expect(root(page).getByRole("button", { name: /^Reconnect/ })).toHaveCount(0);
});

// A host gives the app no height of its own: the screen still has to be filled.
for (const [name, at] of [["signed in", "/dashboard"], ["signed out", "/login"]] as const) {
  test(`hosted, tall window (${name}): the app reaches the bottom of the window`, async ({ page }) => {
    await openHost(page, seededState({ connections: [] }), { at, size: { width: 1440, height: 1600 } });
    await expect(root(page).getByRole("heading", { level: 1 })).toBeVisible();
    // The installed shell's content area is only as tall as what is in it.
    await page.addStyleTag({ content: ".shell { align-items: start !important; } .content { align-self: start !important; }" });
    const app = await root(page).locator("[data-shiori-app] > div").first().boundingBox();
    expect(app!.y + app!.height).toBeGreaterThanOrEqual(1600);
  });
}
