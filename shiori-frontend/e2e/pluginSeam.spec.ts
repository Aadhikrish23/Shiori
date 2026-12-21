import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { threeMailboxes } from "./helpers/inboxData";
import { CONN_A, CONN_B, mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";

// Task C1: the seams that let the Hina shell host this app. Paths come from a PluginContext (basePath), the API from
// configureApi, the theme class from a target element. With the default context nothing changes. The page under test is
// e2e/harness/plugin.html: the real app inside a MemoryRouter and a PluginContext, the way a host mounts it.

const B_ADDRESS = "studio@example.com";

interface Seam {
  API: {
    defaults: {
      baseURL?: string;
      withCredentials?: boolean;
      adapter?: unknown;
      env?: { fetch?: unknown };
    };
    get: (url: string) => Promise<{ status: number; data: unknown }>;
  };
  configureApi: (env: { basePath: string; mode: "session" | "token"; connect: "redirect" | "link"; apiBaseUrl?: string; fetcher?: typeof fetch }) => void;
  resetApi: () => void;
  path: string;
  search: string;
}
declare global {
  interface Window {
    __seam: Seam;
  }
}

const DESKTOP = { width: 1440, height: 900 };

const openHarness = async (page: Page, state: MockState, opts: { base?: string; at?: string; target?: boolean; slash?: boolean; size?: { width: number; height: number } } = {}) => {
  await page.setViewportSize(opts.size ?? DESKTOP);
  const api = await mockApi(page, state);
  const query = new URLSearchParams({ base: opts.base ?? "", at: opts.at ?? "/dashboard" });
  if (opts.target) query.set("target", "1");
  if (opts.slash) query.set("slash", "1");
  await page.goto(`/e2e/harness/plugin.html?${query.toString()}`);
  return api;
};

const h1 = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const here = (page: Page) => page.evaluate(() => window.__seam.path);

for (const [label, base] of [
  ["the default context", ""],
  ['basePath "/shiori"', "/shiori"],
] as const) {
  test.describe(`plugin seam: ${label}`, () => {
    const at = (path: string) => `${base}${path}`;

    test(`every link ${base ? "is prefixed with the base path" : "keeps its current href"}: Dashboard`, async ({ page }) => {
      // No mailboxes: the empty state links to Settings.
      await openHarness(page, seededState({ connections: [], emails: [] }), { base });
      await expect(h1(page, "Dashboard")).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", at("/settings"));
    });

    test(`Dashboard with mailboxes but no messages: Go to Emails and the reconnect notice`, async ({ page }) => {
      await openHarness(page, seededState({ emails: [] }), { base });
      await expect(h1(page, "Dashboard")).toBeVisible();
      await expect(page.getByRole("link", { name: "Go to Emails" })).toHaveAttribute("href", at("/emails"));
      await expect(page.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));
    });

    test("Emails: empty state, mailbox strip, row notice and message drawer links", async ({ page, expectResponse }) => {
      expectResponse(`POST /email/${CONN_B}/ext3/archive 409`);
      expectResponse(`GET /email/${CONN_B}/ext3 409`);

      // The empty state.
      await openHarness(page, seededState({ connections: [], emails: [] }), { base, at: "/emails" });
      await expect(h1(page, "Emails")).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", at("/settings"));

      // The mailbox strip (MailboxStatus).
      await openHarness(page, seededState(), { base, at: "/emails" });
      await expect(h1(page, "Emails")).toBeVisible();
      const strip = page.getByRole("region", { name: "Mailboxes" });
      await expect(strip.getByRole("link", { name: "Manage in Settings" })).toHaveAttribute("href", at("/settings"));
      await expect(strip.getByRole("link", { name: `Reconnect ${B_ADDRESS}` })).toHaveAttribute("href", at("/settings"));

      // The message drawer (EmailDrawer), for a mailbox that needs a reconnect.
      await page.getByRole("button", { name: "Venue contract for review", exact: true }).click();
      const notice = page.getByRole("dialog").getByRole("alert");
      await expect(notice).toContainText(`${B_ADDRESS} needs to be reconnected`);
      await expect(notice.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

      // A failed row action (ActionNotice).
      await page.getByRole("button", { name: "Archive Venue contract for review", exact: true }).click();
      const alert = page.getByRole("alert").filter({ hasText: `${B_ADDRESS} needs to be reconnected` });
      await expect(alert.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));
    });

    test("Labels: a label with no mailbox links to Settings", async ({ page }) => {
      await openHarness(page, seededState({ connections: [], emails: [] }), { base, at: "/labels" });
      await expect(h1(page, "Labels")).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Settings" }).first()).toHaveAttribute("href", at("/settings"));
    });

    test("the navigation rail links every page, and Settings opens", async ({ page }) => {
      await openHarness(page, seededState(), { base });
      const nav = page.getByRole("navigation", { name: "Main" });
      await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", at("/dashboard"));
      await expect(nav.getByRole("link", { name: "Emails" })).toHaveAttribute("href", at("/emails"));
      await expect(nav.getByRole("link", { name: "Labels" })).toHaveAttribute("href", at("/labels"));
      await expect(nav.getByRole("link", { name: "Settings" })).toHaveAttribute("href", at("/settings"));
      await nav.getByRole("link", { name: "Settings" }).click();
      await expect(h1(page, "Settings")).toBeVisible();
      expect(await here(page)).toBe(at("/settings"));
    });

    test("the phone navigation drawer links every page", async ({ page }) => {
      await openHarness(page, seededState(), { base, size: { width: 390, height: 844 } });
      await page.getByRole("button", { name: "Open navigation" }).click();
      const nav = page.getByRole("dialog", { name: "Navigation" }).getByRole("navigation", { name: "Main" });
      for (const [name, path] of [["Dashboard", "/dashboard"], ["Emails", "/emails"], ["Labels", "/labels"], ["Settings", "/settings"]] as const) {
        await expect(nav.getByRole("link", { name })).toHaveAttribute("href", at(path));
      }
    });

    test("the Process dialog: the four Settings links", async ({ page, expectResponse }) => {
      expectResponse("POST /email/process-user 400");
      const dialog = page.getByRole("dialog");
      const openModal = async () => {
        await page.getByRole("button", { name: "Process mailboxes" }).click();
        await expect(dialog).toBeVisible();
      };

      // A mailbox that needs a reconnect is listed with its own link; "all" starts the run and names the skipped one.
      await openHarness(page, seededState(), { base, at: "/emails" });
      await expect(h1(page, "Emails")).toBeVisible();
      await openModal();
      await expect(dialog.getByRole("listitem").filter({ hasText: B_ADDRESS }).getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));
      await dialog.getByRole("button", { name: "Process all mailboxes" }).click();
      const skipped = dialog.getByRole("status").filter({ hasText: "1 mailbox skipped: needs reconnect" });
      await expect(skipped.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));

      // The backend refuses because nothing could be processed.
      const refused = await openHarness(page, seededState(), { base, at: "/emails" });
      await expect(h1(page, "Emails")).toBeVisible();
      refused.state.forced["POST /email/process-user"] = { status: 400, body: { message: "No connected mailbox", skipped: [CONN_A] } };
      await openModal();
      await dialog.getByRole("button", { name: "Process all mailboxes" }).click();
      await expect(dialog.getByRole("alert").getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));

      // Every mailbox needs a reconnect: the dialog offers Settings instead of a form.
      const none = seededState();
      none.connections[0].status = "needs_reconnect";
      await openHarness(page, none, { base, at: "/emails" });
      await expect(h1(page, "Emails")).toBeVisible();
      await openModal();
      await expect(dialog.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", at("/settings"));
    });

    test("the reply assistant's reconnect notice links to Settings", async ({ page, expectResponse }) => {
      expectResponse(`POST /email/${CONN_A}/ext1/suggest-reply 409`);
      const { state } = await openHarness(page, threeMailboxes(), { base, at: "/emails" });
      state.forced[`POST /email/${CONN_A}/ext1/suggest-reply`] = { status: 409, body: { message: "x", code: "needs_reconnect" } };
      await page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Suggest reply" }).click();
      const alert = page.getByRole("dialog").getByRole("alert").filter({ hasText: "needs to be reconnected" });
      await expect(alert.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", at("/settings"));
    });

    test("the sign in and sign up pages link to each other under the base path", async ({ page }) => {
      const signedOut = () => {
        const state = seededState();
        state.sessionAccountId = null;
        return state;
      };
      await openHarness(page, signedOut(), { base, at: "/auth/register" });
      await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", at("/auth/login"));

      // The sign in page, and the notice for an expired confirmation link (a second link to sign up).
      await openHarness(page, signedOut(), { base, at: "/auth/login?verified=0" });
      await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", at("/auth/register"));
      await expect(page.getByRole("link", { name: "Create your account again to get a new link." })).toHaveAttribute("href", at("/auth/register"));
    });

    test("redirects stay under the base path: root, unknown path, signed out, sign out", async ({ page }) => {
      // The app root and an unknown path lead to the dashboard.
      await openHarness(page, seededState(), { base, at: "/" });
      await expect(h1(page, "Dashboard")).toBeVisible();
      expect(await here(page)).toBe(at("/dashboard"));
      await openHarness(page, seededState(), { base, at: "/no-such-page" });
      await expect(h1(page, "Dashboard")).toBeVisible();
      expect(await here(page)).toBe(at("/dashboard"));

      // Signing out returns to the sign in page.
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
      expect(await here(page)).toBe(at("/auth/login"));
      await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", at("/auth/register"));
    });

    test("signed out, a protected page sends the person to sign in under the base path, and back after signing in", async ({ page }) => {
      const state = seededState();
      state.sessionAccountId = null;
      await openHarness(page, state, { base, at: "/labels" });
      await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
      expect(await here(page)).toBe(at("/auth/login"));
      await page.getByLabel("Email").fill("asha@example.com");
      await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(h1(page, "Labels")).toBeVisible();
      expect(await here(page)).toBe(at("/labels"));
    });
  });
}

test.describe("plugin seam: configureApi", () => {
  const snapshot = (page: Page) =>
    page.evaluate(() => {
      const d = window.__seam.API.defaults;
      return {
        baseURL: d.baseURL,
        withCredentials: d.withCredentials,
        adapter: JSON.stringify(d.adapter),
        fetchOverride: d.env?.fetch === undefined ? "none" : "set",
      };
    });

  test("never called: the axios instance is exactly the standalone one", async ({ page }) => {
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const s = await snapshot(page);
    expect(s.baseURL).toBe("http://localhost:3000/api");
    expect(s.withCredentials).toBe(true);
    expect(s.adapter).toBe(JSON.stringify(["xhr", "http", "fetch"]));
    expect(s.fetchOverride).toBe("none");
  });

  test("called with the default environment: nothing changes", async ({ page }) => {
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = await snapshot(page);
    await page.evaluate(() => window.__seam.configureApi({ basePath: "", mode: "session", connect: "redirect" }));
    expect(await snapshot(page)).toEqual(before);
  });

  test("plugin mode sends the calls to `${apiBaseUrl}/api` through the host's fetch, and the default environment undoes it", async ({ page }) => {
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = await snapshot(page);
    const requests: Array<{ url: string; hina: string | undefined }> = [];
    page.on("request", (req) => {
      if (req.url().includes("/connections")) requests.push({ url: req.url(), hina: req.headers()["x-hina-test"] });
    });

    const plugin = await page.evaluate(async () => {
      const fetcher: typeof fetch = (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.set("x-hina-test", "yes");
        return fetch(new Request(request, { headers }));
      };
      window.__seam.configureApi({ basePath: "/shiori", mode: "token", connect: "link", apiBaseUrl: `${location.origin}/m/shiori`, fetcher });
      const res = await window.__seam.API.get("/connections");
      return { status: res.status, baseURL: window.__seam.API.defaults.baseURL, withCredentials: window.__seam.API.defaults.withCredentials };
    });
    expect(plugin.status).toBe(200);
    expect(plugin.baseURL).toMatch(/\/m\/shiori\/api$/);
    expect(plugin.withCredentials).toBe(false); // the host's token, not a cookie
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toMatch(/\/m\/shiori\/api\/connections$/);
    expect(requests[0].hina).toBe("yes");

    // A second configure with the default environment leaks nothing of the first.
    await page.evaluate(() => window.__seam.configureApi({ basePath: "", mode: "session", connect: "redirect" }));
    expect(await snapshot(page)).toEqual(before);
    await page.evaluate(async () => {
      await window.__seam.API.get("/connections");
    });
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toBe("http://localhost:3000/api/connections");
    expect(requests[1].hina).toBeUndefined();
  });

  test("token mode and a fetcher without an apiBaseUrl: no cookie, the host's fetch, the build-time URL; the default environment restores it all", async ({ page }) => {
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = await snapshot(page);
    const requests: Array<{ url: string; hina: string | undefined }> = [];
    page.on("request", (req) => {
      if (req.url().includes("/connections")) requests.push({ url: req.url(), hina: req.headers()["x-hina-test"] });
    });

    const token = await page.evaluate(async () => {
      const fetcher: typeof fetch = (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.set("x-hina-test", "yes");
        return fetch(new Request(request, { headers }));
      };
      window.__seam.configureApi({ basePath: "/shiori", mode: "token", connect: "link", fetcher });
      const d = window.__seam.API.defaults;
      const seen = { baseURL: d.baseURL, withCredentials: d.withCredentials, adapter: d.adapter };
      const res = await window.__seam.API.get("/connections");
      return { ...seen, status: res.status };
    });
    expect(token).toEqual({ baseURL: "http://localhost:3000/api", withCredentials: false, adapter: "fetch", status: 200 });
    expect(requests).toEqual([{ url: "http://localhost:3000/api/connections", hina: "yes" }]);

    await page.evaluate(() => window.__seam.configureApi({ basePath: "", mode: "session", connect: "redirect" }));
    expect(await snapshot(page)).toEqual(before);
    await page.evaluate(async () => {
      await window.__seam.API.get("/connections");
    });
    expect(requests[1]).toEqual({ url: "http://localhost:3000/api/connections", hina: undefined });
  });

  test("resetApi restores the standalone instance, and configuring twice is the same as once", async ({ page }) => {
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = await snapshot(page);
    const after = await page.evaluate(() => {
      const env = { basePath: "/shiori", mode: "token" as const, connect: "link" as const, apiBaseUrl: "http://hina.test/m/shiori", fetcher: fetch };
      window.__seam.configureApi(env);
      window.__seam.configureApi(env);
      const d = window.__seam.API.defaults;
      const once = { baseURL: d.baseURL, adapter: d.adapter };
      window.__seam.resetApi();
      return once;
    });
    expect(after.baseURL).toBe("http://hina.test/m/shiori/api");
    expect(after.adapter).toBe("fetch");
    expect(await snapshot(page)).toEqual(before);
  });
});

test.describe("plugin seam: base path with a trailing slash", () => {
  for (const [label, base, expected] of [
    ['"/shiori/"', "/shiori", "/shiori"],
    ['"/" (no prefix)', "", ""],
  ] as const) {
    test(`${label} never makes a double slash`, async ({ page }) => {
      await openHarness(page, seededState(), { base, slash: true });
      const nav = page.getByRole("navigation", { name: "Main" });
      await expect(nav.getByRole("link", { name: "Settings" })).toHaveAttribute("href", `${expected}/settings`);
      await expect(nav.getByRole("link", { name: "Emails" })).toHaveAttribute("href", `${expected}/emails`);
      await nav.getByRole("link", { name: "Emails" }).click();
      await expect(h1(page, "Emails")).toBeVisible();
      expect(await here(page)).toBe(`${expected}/emails`);
    });
  }
});

test.describe("plugin seam: the URL query comes from the router", () => {
  test("a filter change keeps the router's own query and never reads window.location", async ({ page }) => {
    // The harness page's own address is /e2e/harness/plugin.html?base=...&at=...: none of that may leak into the app's query.
    await openHarness(page, threeMailboxes(), { base: "/shiori", at: `/emails?connectionIds=${CONN_A}&keep=1` });
    await expect(h1(page, "Emails")).toBeVisible();
    await page.getByRole("group", { name: "Show messages from" }).getByRole("checkbox", { name: /studio@example\.com/ }).click();
    await expect.poll(() => page.evaluate(() => window.__seam.search)).toContain(CONN_B);
    const params = new URLSearchParams(await page.evaluate(() => window.__seam.search));
    expect([...params.keys()].sort()).toEqual(["connectionIds", "keep"]);
    expect(params.get("keep")).toBe("1");
    expect(params.get("connectionIds")?.split(",").sort()).toEqual([CONN_A, CONN_B].sort());
  });
});

test.describe("plugin seam: theme target", () => {
  test("standalone default: the theme class goes on <html>", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openHarness(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(page.locator("html")).toHaveClass(/\blight\b/);
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  });

  test("with a target element: the class goes on #shiori-root and never on <html> or <body>", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openHarness(page, seededState(), { target: true });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const root = page.locator("#shiori-root");
    await expect(root).toHaveClass(/\bdark\b/);
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(root).toHaveClass(/\blight\b/);
    await expect(root).not.toHaveClass(/\bdark\b/);
    const stray = await page.evaluate(() => ({ html: document.documentElement.className, body: document.body.className }));
    expect(stray).toEqual({ html: "", body: "" });
  });
});

test.describe("plugin seam: source guard", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
    });

  test("no app route is hard-coded outside the router's own route table, and only the theme store reaches <html>", async (
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern
    {},
    testInfo,
  ) => {
    const src = join(testInfo.config.rootDir, "..", "src");
    const sources = files(src).map((f) => ({ f: f.slice(src.length + 1).replaceAll("\\", "/"), text: readFileSync(f, "utf8") }));
    // `to="/x"`, `to={"/x"}`, navigate("/x"), <Navigate to="/x"> and a bare "/x" fallback all have to go through useAppPath.
    const literal = /\bto=\{?["'`]\/|\bnavigate\(\s*["'`]\/|\breturn ["']\/dashboard["']|\?\? ["']\/dashboard/;
    expect(sources.filter(({ text }) => literal.test(text)).map(({ f }) => f)).toEqual([]);
    expect(sources.filter(({ text }) => /\bdocumentElement\b/.test(text)).map(({ f }) => f)).toEqual(["store/themeStore.ts"]);
  });
});

