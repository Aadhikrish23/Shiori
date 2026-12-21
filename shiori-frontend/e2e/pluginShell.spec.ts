import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { threeMailboxes } from "./helpers/inboxData";
import { describeLeaks, installLeakProbe, leakReport } from "./helpers/leakProbe";
import { ACCOUNT_ID, CONN_A, defaultSchedule, mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";

// Task C4: the BUILT plugin (Backend/web/dist/plugin.js + plugin.css, a classic <script> and a <link>) in a stand-in for the Hina shell
// (e2e/harness/host.html: the shell's real stylesheet, its grid, its own #root and #main, window.HinaShared built from this repository's own
// react, react-dom, react/jsx-runtime and react-router-dom, a fetcher that adds a bearer token). It approximates the shell checks C31/C32:
// the REAL Hina shell is not verified here. Every spec loads the bundle (`bundle=1`); what each one proves is in its name.
// (pluginHosted.spec.ts and pluginBehaviour.spec.ts cover the same host with the plugin's source; these are the ones that need the bundle.)

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(FRONTEND, "..", "Backend", "web", "dist");
const DESKTOP = { width: 1280, height: 800 };
const ORIGIN = "http://localhost:5173";
/** Not the default /m/shiori: a plugin that hard-codes its API path would go to the wrong place. */
const BASE = "/hina-gw/v3/shiori";
const TOKEN = "Bearer host-test-token";
/**
 * The one listener the bundle adds when its script is evaluated, before anything mounts: axios's own `asap` shim (a `message` listener on the
 * window that only reacts to a message carrying a random per-load token, so it cannot see anything the host posts). It belongs to the script,
 * not to a mounted screen: it is added once per evaluation of plugin.js, so a second load adds a second one, and unmounting does not (cannot)
 * remove it. Every other listener, interval or observer of the plugin's must be gone after an unmount.
 */
const AXIOS_SHIM = "plugin listener window message";

declare global {
  interface Window {
    __hostGo: (path: string) => void;
    __hostAuth?: string;
    __hostOffline?: boolean;
  }
}

/** The folder the shell serves at /m/shiori/_web/ (the host's static route for the module's built screens). */
const serveDist = (page: Page) =>
  page.route("**/m/shiori/_web/**", (route) => {
    const file = join(DIST, new URL(route.request().url()).pathname.replace(/^.*\/_web\//, ""));
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "not in the plugin folder" });
  });

interface ShellOptions {
  at?: string;
  size?: { width: number; height: number };
  /** The shell's baseUrl for the module's api client. */
  base?: string;
  attr?: string;
  /** Start on the shell's home page, with no module mounted. */
  home?: boolean;
  strict?: boolean;
  /** The shell's fetcher rejects until window.__hostOffline is set to false. */
  reject?: boolean;
  /** Record listeners, timers and observers (helpers/leakProbe.ts). */
  probe?: boolean;
  /** plugin.css is an empty file (the stylesheet spec swaps in the real one later). */
  noCss?: boolean;
}

const openShell = async (page: Page, state: MockState, o: ShellOptions = {}) => {
  await page.setViewportSize(o.size ?? DESKTOP);
  if (o.probe) await page.addInitScript(installLeakProbe);
  await serveDist(page);
  if (o.noCss) await page.route("**/m/shiori/_web/plugin.css", (route) => route.fulfill({ contentType: "text/css", body: "/* the plugin's stylesheet has not arrived yet */" }));
  const api = await mockApi(page, state);
  const extra = new URLSearchParams({ bundle: "1" });
  if (o.base) extra.set("base", o.base);
  if (o.attr) extra.set("attr", o.attr);
  if (o.home) extra.set("home", "1");
  if (o.strict) extra.set("strict", "1");
  if (o.reject) extra.set("reject", "1");
  // The stand-in Google sends the browser back to the same kind of page: the callback of the link flow.
  state.hostQuery = `&${extra.toString()}`;
  const query = new URLSearchParams({ at: o.at ?? "/dashboard" });
  extra.forEach((value, key) => query.set(key, value));
  await page.goto(`/e2e/harness/host.html?${query.toString()}`);
  await page.waitForFunction(() => typeof window.__hostGo === "function");
  return api;
};

const root = (page: Page) => page.locator("#shiori-root");
const h1 = (page: Page, name: string) => root(page).getByRole("heading", { level: 1, name });
const enter = (page: Page, path: string) => page.evaluate((p) => window.__hostGo(`/app/shiori${p}`), path);
/** The shell moves to its home page: the module's screen unmounts (no page load). */
const leave = async (page: Page) => {
  await page.evaluate(() => window.__hostGo("/"));
  await expect(root(page)).toHaveCount(0);
};
const callsOf = (state: MockState, call: string) => state.calls.filter((c) => c === call).length;
const mainNav = (page: Page) => root(page).getByRole("navigation", { name: "Main" });

/** Everything about the host page a module could change (not what is inside #shiori-root). */
const hostPage = (page: Page) =>
  page.evaluate(() => {
    const attrs = (el: Element) => Object.fromEntries([...el.attributes].map((a) => [a.name, a.value]));
    return {
      html: attrs(document.documentElement),
      body: attrs(document.body),
      hostRoot: attrs(document.getElementById("root")!),
      title: document.title,
      hash: location.hash,
      localStorage: Object.keys(localStorage).sort(),
      sessionStorage: Object.keys(sessionStorage).sort(),
      head: document.head.innerHTML,
      bodyChildren: [...document.body.children].map((el) => `${el.tagName}#${el.id}`),
    };
  });

/** The probe's listeners and observers as a sorted list (the plugin's own and the host's), for equality between two moments. */
const signature = async (page: Page, pluginOnly = false) => {
  const { entries } = await leakReport(page);
  return entries
    .filter((e) => (e.kind === "listener" || e.kind === "observer") && (!pluginOnly || e.plugin))
    .map((e) => `${e.plugin ? "plugin" : "host"} ${e.kind} ${e.what} ${e.type}`.trim())
    .sort();
};

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: the built plugin registers itself", () => {
  test("window.__hinaPlugins.shiori has nav (4 items), routes (with /connect/google, which has no nav entry) and createApiClient", async ({ page }) => {
    await openShell(page, seededState(), { probe: true });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const shape = await page.evaluate(() => {
      const registry = (window as unknown as { __hinaPlugins: Record<string, { nav: { label: string; path: string }[]; routes: { path: string; Component: unknown }[]; createApiClient: (base: string, fetcher: unknown) => unknown }> }).__hinaPlugins;
      const plugin = registry.shiori;
      const fetcher = () => Promise.resolve(new Response());
      const client = plugin.createApiClient("/some/base", fetcher) as { baseUrl: string; fetch: unknown };
      return {
        modules: Object.keys(registry),
        nav: plugin.nav,
        routes: plugin.routes.map((r) => r.path),
        components: plugin.routes.map((r) => typeof r.Component),
        client: { baseUrl: client.baseUrl, sameFetcher: client.fetch === fetcher },
        scripts: [...document.scripts].filter((s) => s.src.endsWith("/plugin.js")).map((s) => ({ type: s.type, module: s.type === "module" })),
        stylesheets: [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].map((l) => new URL(l.href).pathname),
      };
    });
    expect(shape.modules).toEqual(["shiori"]);
    expect(shape.nav).toEqual([
      { label: "Dashboard", path: "/dashboard" },
      { label: "Emails", path: "/emails" },
      { label: "Labels", path: "/labels" },
      { label: "Settings", path: "/settings" },
    ]);
    expect([...shape.routes].sort()).toEqual(["/", "/*", "/connect/google", "/dashboard", "/emails", "/labels", "/settings"]);
    expect(shape.components.every((c) => c === "function")).toBe(true);
    // Every nav entry is a route; /connect/google is a route with no nav entry.
    for (const item of shape.nav) expect(shape.routes).toContain(item.path);
    expect(shape.nav.map((n) => n.path)).not.toContain("/connect/google");
    expect(shape.client).toEqual({ baseUrl: "/some/base", sameFetcher: true });
    // It is loaded the way the shell loads it: a classic script (no type=module) and a stylesheet link.
    expect(shape.scripts).toEqual([{ type: "", module: false }]);
    expect(shape.stylesheets).toContain("/m/shiori/_web/plugin.css");
    expect((await leakReport(page)).errors).toEqual([]);
  });

  test("loading plugin.js a second time (a shell hot reload) does not throw, leaves one registration and adds no listener, observer or timer of a mounted screen", async ({ page }) => {
    await openShell(page, seededState(), { probe: true });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = { plugin: await signature(page, true), all: await signature(page), timers: (await leakReport(page)).entries.filter((e) => e.kind !== "listener" && e.kind !== "observer" && e.plugin).length };
    const loaded = await page.evaluate(
      () =>
        new Promise<{ same: boolean; modules: string[]; nav: number; routes: number }>((resolveLoad, rejectLoad) => {
          const registry = () => (window as unknown as { __hinaPlugins: Record<string, { nav: unknown[]; routes: unknown[] }> }).__hinaPlugins;
          const first = registry().shiori;
          const script = document.createElement("script");
          script.src = "/m/shiori/_web/plugin.js";
          script.onload = () => resolveLoad({ same: registry().shiori === first, modules: Object.keys(registry()), nav: registry().shiori.nav.length, routes: registry().shiori.routes.length });
          script.onerror = () => rejectLoad(new Error("plugin.js did not load a second time"));
          document.head.appendChild(script);
        }),
    );
    // The entry is replaced (not duplicated or merged), and the registry still holds only this module.
    expect(loaded.modules).toEqual(["shiori"]);
    expect(loaded).toMatchObject({ nav: 4, routes: 7 });
    const report = await leakReport(page);
    expect(report.errors).toEqual([]);
    // The second evaluation adds only its own copy of axios's inert message listener (see AXIOS_SHIM): no other listener, observer or timer.
    expect(await signature(page, true)).toEqual([...before.plugin, AXIOS_SHIM].sort());
    expect(await signature(page)).toEqual([...before.all, AXIOS_SHIM].sort());
    expect(report.entries.filter((e) => e.kind !== "listener" && e.kind !== "observer" && e.plugin).length).toBe(before.timers);
    // The page that was already mounted keeps working.
    await mainNav(page).getByRole("link", { name: "Emails" }).click();
    await expect(h1(page, "Emails")).toBeVisible();
  });
});

// ------------------------------------------------------------------------------------------------------------------------------

/** Properties any rule of a host stylesheet could change on an element (the sizes are left out: they follow the content, which Shiori's own stylesheet also changes). */
const LOOK = [
  "display", "position", "box-sizing", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "word-spacing", "text-transform", "text-align", "text-decoration-line",
  "color", "background-color", "opacity", "cursor", "overflow-x", "overflow-y",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width", "border-top-style", "border-top-color", "border-top-left-radius",
  "outline-style", "list-style-type", "gap", "grid-template-columns", "vertical-align", "white-space", "z-index", "top", "left",
] as const;

test.describe("shell: the shell's own styles", () => {
  test("are unchanged after plugin.css loads (body margin, html font-size, a shell h1, the rail links, and every element outside #shiori-root)", async ({ page }) => {
    await openShell(page, seededState(), { noCss: true, home: true });
    await expect(page.locator("#host-title")).toBeVisible();
    const look = () =>
      page.evaluate((props) => {
        const style = (el: Element) => Object.fromEntries(props.map((p) => [p, getComputedStyle(el).getPropertyValue(p)]));
        const named = (selector: string) => {
          const el = document.querySelector(selector);
          return el ? style(el) : null;
        };
        const outside = [...document.querySelectorAll("html, body, body *")].filter((el) => !el.closest("#shiori-root") && !["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD"].includes(el.tagName));
        return {
          bodyMargin: getComputedStyle(document.body).margin,
          htmlFontSize: getComputedStyle(document.documentElement).fontSize,
          h1: named("#host-title"),
          railLinks: [...document.querySelectorAll(".rail nav a")].map(style),
          all: outside.map((el) => `${el.tagName}.${el.className}#${el.id}`).map((name, i) => [name, style(outside[i])] as const),
        };
      }, LOOK as unknown as string[]);
    const before = await look();
    expect(before.all.length).toBeGreaterThan(15);
    expect(before.railLinks.length).toBe(2);

    // Now the plugin's stylesheet arrives, the way the shell adds it.
    await page.unroute("**/m/shiori/_web/plugin.css");
    await serveDist(page);
    await page.evaluate(
      () =>
        new Promise<void>((resolveLoad, rejectLoad) => {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = "/m/shiori/_web/plugin.css";
          link.onload = () => resolveLoad();
          link.onerror = () => rejectLoad(new Error("plugin.css did not load"));
          document.head.appendChild(link);
        }),
    );
    // (plugin.css really is applied: its own root rules are in the document now)
    expect(await page.evaluate(() => [...document.styleSheets].some((s) => s.href?.endsWith("/plugin.css") && s.cssRules.length > 50))).toBe(true);
    const after = await look();
    expect(after.bodyMargin).toBe(before.bodyMargin);
    expect(after.htmlFontSize).toBe(before.htmlFontSize);
    expect(after.h1).toEqual(before.h1);
    expect(after.railLinks).toEqual(before.railLinks);
    expect(after.all).toEqual(before.all);
    // Mounting the module into the same page changes nothing outside it either.
    await enter(page, "/settings");
    await expect(h1(page, "Settings")).toBeVisible();
    const mounted = await look();
    expect(mounted.bodyMargin).toBe(before.bodyMargin);
    expect(mounted.htmlFontSize).toBe(before.htmlFontSize);
    expect(mounted.h1).toEqual(before.h1);
    expect(mounted.railLinks).toEqual(before.railLinks);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: requests", () => {
  test("every request carries the bearer header and goes to baseUrl + /api/...; none goes to a hard-coded /api or an absolute host (Dashboard, Emails, Settings, connect callback)", async ({ page }) => {
    const state = threeMailboxes();
    const seen: { url: string; method: string; auth: string | undefined; navigation: boolean; type: string }[] = [];
    page.on("request", (req) => seen.push({ url: req.url(), method: req.method(), auth: req.headers()["authorization"], navigation: req.isNavigationRequest(), type: req.resourceType() }));

    await openShell(page, state, { base: BASE });
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(root(page).getByText("asha@example.com").first()).toBeVisible();
    await mainNav(page).getByRole("link", { name: "Emails" }).click();
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).getByText("Invoice 2214 is due Friday").first()).toBeVisible();
    await mainNav(page).getByRole("link", { name: "Settings" }).click();
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page).getByText("studio@example.com").first()).toBeVisible();
    // Add a mailbox: the plugin asks the API for Google's address and goes there; the stand-in Google sends the browser back to the shell page
    // /app/shiori/connect/google (the callback), which completes the connect and lands on Settings.
    await root(page).getByRole("button", { name: "Add Gmail mailbox" }).first().click();
    await expect(root(page).getByText(/new-\d+@example\.com is connected/)).toBeVisible();
    await expect(h1(page, "Settings")).toBeVisible();
    expect(callsOf(state, "POST /connections/google/complete")).toBe(1);

    const parsed = seen.filter((r) => /^https?:/.test(r.url)).map((r) => ({ ...r, u: new URL(r.url) }));
    const isApi = (u: URL) => u.origin === ORIGIN && u.pathname.startsWith(`${BASE}/api/`);
    const api = parsed.filter((r) => isApi(r.u));
    // The module's own traffic: it asked for who the person is, the mailboxes, the mail, and completed the connect.
    const paths = api.map((r) => `${r.method} ${r.u.pathname.slice(`${BASE}/api`.length)}`);
    expect(paths).toEqual(expect.arrayContaining(["GET /me", "GET /connections", "POST /connections/google/link", "POST /connections/google/complete"]));
    expect(paths.some((p) => p.startsWith("GET /email/list"))).toBe(true);
    expect(api.length).toBeGreaterThan(8);
    // Every one of them has the shell's bearer token (and not one without it).
    expect(api.filter((r) => r.auth !== TOKEN).map((r) => `${r.method} ${r.u.pathname} auth=${r.auth}`)).toEqual([]);

    // Nothing else the module did leaves the shell: a /api/ anywhere else (the app's own default, or the dev backend) is a hard-coded address.
    expect(parsed.filter((r) => /\/api\//.test(r.u.pathname) && !isApi(r.u)).map((r) => r.url)).toEqual([]);
    const allowed = (r: (typeof parsed)[number]) =>
      isApi(r.u) ||
      (r.u.origin === ORIGIN && /^\/(e2e\/harness\/|m\/shiori\/_web\/|@vite\/|@react-refresh|@id\/|node_modules\/)/.test(r.u.pathname)) ||
      (r.navigation && r.u.origin + r.u.pathname === "https://accounts.google.com/o/oauth2/v2/auth"); // the consent screen the API's url points at
    expect(parsed.filter((r) => !allowed(r) && r.u.pathname !== "/favicon.ico").map((r) => `${r.method} ${r.url}`)).toEqual([]);
    // The one absolute address is Google's, and only as a page navigation.
    expect(parsed.filter((r) => r.u.origin !== ORIGIN).map((r) => `${r.navigation ? "navigation" : r.type} ${r.u.origin}`)).toEqual(["navigation https://accounts.google.com"]);
    // The plugin's own files came from the folder the shell serves it from.
    expect(parsed.some((r) => r.u.pathname === "/m/shiori/_web/plugin.js")).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: unmounting", () => {
  test("leaves nothing behind: no listener, interval, observer or request of the plugin's, and the host's page as it was", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[0].isRunning = true; // a run is going: the page polls job-status while it is open
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0, stage: "processing", fetched: 4, processed: 1 }];
    // (the message drawer's sandboxed frame has no storage: the host's own page is the one that gets the key)
    await page.addInitScript(() => {
      try {
        localStorage.setItem("theme", "host-owned");
      } catch {
        // a sandboxed frame
      }
    });
    await openShell(page, state, { home: true, strict: true, probe: true });
    await expect(page.locator("#host-title")).toBeVisible();

    // Before the module ever mounts: loading plugin.js and plugin.css added nothing of its own.
    const baseline = await hostPage(page);
    const baselineSignature = await signature(page);
    const loaded = await leakReport(page);
    expect(describeLeaks(loaded.entries.filter((e) => e.plugin)).map((l) => l.replace(/\s+\(.*$/, ""))).toEqual([AXIOS_SHIM]);

    // Mount it and use it: the polling runs, a message drawer opens, the process dialog opens and closes, the theme is switched.
    await enter(page, "/emails");
    await expect(h1(page, "Emails")).toBeVisible();
    await expect.poll(() => callsOf(state, "GET /email/job-status")).toBeGreaterThan(0);
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(root(page).getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(root(page).getByRole("dialog")).toHaveCount(0);
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await root(page).getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
    await expect(root(page).getByRole("dialog")).toBeVisible(); // left open on purpose: the module goes away with a drawer open
    const during = await leakReport(page);
    // The probe sees the plugin (so the empty lists below mean something): a listener of its own is there while it is open.
    expect(during.entries.filter((e) => e.plugin && e.kind === "listener").length, describeLeaks(during.entries.filter((e) => e.plugin)).join("\n")).toBeGreaterThan(0);
    // ...and so is the poll it is about to be asked to stop: a timer of its own waiting at most one backoff step (30 s).
    const polling = during.entries.filter((e) => e.plugin && (e.kind === "timeout" || e.kind === "interval") && parseInt(e.what, 10) <= 30_000);
    expect(polling.length, describeLeaks(during.entries.filter((e) => e.plugin && e.kind !== "listener")).join("\n")).toBeGreaterThan(0);
    // While it is open the host page is still the host's: nothing on <html>, <body> or the host's root, no extra head or body children.
    const open = await hostPage(page);
    expect({ ...open, localStorage: [] }).toEqual({ ...baseline, localStorage: [] });
    expect(open.localStorage).toEqual([...baseline.localStorage, "shiori:theme"].sort());

    // The shell moves on to another page.
    const late: string[] = [];
    let unmounted = false;
    page.on("request", (req) => {
      if (unmounted && req.url().startsWith(ORIGIN)) late.push(`${req.method()} ${new URL(req.url()).pathname}`);
    });
    await leave(page);
    unmounted = true;
    // Six seconds: longer than the five-second polling tick, so a timer that survived would have fired and asked job-status again.
    await page.waitForTimeout(6000);
    expect(late, "requests after the module unmounted").toEqual([]);

    const after = await leakReport(page);
    const stillThere = after.entries.filter((e) => e.plugin);
    // Nothing of the plugin's is left but what its script added when it was evaluated (see AXIOS_SHIM): no listener, interval or observer.
    const plain = (list: string[]) => list.map((l) => l.replace(/\s+\(.*$/, ""));
    expect(plain(describeLeaks(stillThere.filter((e) => e.kind !== "timeout")))).toEqual([AXIOS_SHIM]);
    // Pending timeouts: only the query cache's own garbage collection of the screens' data (react-query's gcTime, 5 minutes, one per cached query,
    // and not a poll: the longest wait between two polls is 30 s). No poll timer, toast timer or debounce survives.
    const timeouts = stillThere.filter((e) => e.kind === "timeout");
    expect(timeouts.length).toBeGreaterThan(0); // (the probe sees timers at all)
    expect(plain(describeLeaks(timeouts)).filter((l) => l !== "plugin timeout 300000ms")).toEqual([]);
    expect(await signature(page)).toEqual(baselineSignature); // and the host's own listeners are exactly the ones it had
    expect(after.errors).toEqual([]);

    // The host's page is as it was before the module mounted: attributes of <html>, <body> and #root, head, body children, title, hash.
    const end = await hostPage(page);
    expect({ ...end, localStorage: [] }).toEqual({ ...baseline, localStorage: [] });
    expect(end.html).toEqual({ lang: "en" });
    expect(end.body).toEqual({});
    // Only Shiori's own theme key was written (the host's was left alone).
    expect(end.localStorage).toEqual([...baseline.localStorage, "shiori:theme"].sort());
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("host-owned");
    expect(await page.evaluate(() => document.documentElement.outerHTML.includes("shiori-root"))).toBe(false);
  });

  test("mounting twice in a row, and moving between its screens, leaves the same listeners each time (no duplicates, nothing piling up)", async ({ page }) => {
    const state = seededState();
    await openShell(page, state, { home: true, strict: true, probe: true });
    await expect(page.locator("#host-title")).toBeVisible();
    const baseline = await signature(page);

    const mounted: string[][] = [];
    for (let round = 1; round <= 3; round++) {
      await enter(page, "/dashboard");
      await expect(h1(page, "Dashboard")).toBeVisible();
      mounted.push(await signature(page, true));
      await leave(page);
      expect(await signature(page), `after unmount ${round}`).toEqual(baseline);
      expect(callsOf(state, "GET /me"), "one /me call per mount").toBe(round * (1 + 0)); // (strict mode runs the effect twice, but the first run is aborted before its request goes out)
    }
    expect(mounted[1]).toEqual(mounted[0]);
    expect(mounted[2]).toEqual(mounted[0]);

    // Moving between screens mounts a new module screen each time (the shell's route change): the first screen again has the same listeners.
    await enter(page, "/dashboard");
    await expect(h1(page, "Dashboard")).toBeVisible();
    const dashboard = await signature(page, true);
    for (const [link, heading] of [["Emails", "Emails"], ["Labels", "Labels"], ["Settings", "Settings"], ["Dashboard", "Dashboard"]] as const) {
      await mainNav(page).getByRole("link", { name: link }).click();
      await expect(h1(page, heading)).toBeVisible();
    }
    await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
    expect(await signature(page, true)).toEqual(dashboard);
    await leave(page);
    expect(await signature(page)).toEqual(baseline);
    expect((await leakReport(page)).errors).toEqual([]);
  });

  test("a different person signed in to the shell never sees the earlier person's mailboxes or mail, and the new bearer token is the one that is sent", async ({ page }) => {
    const BELA = "33333333-3333-4333-8333-333333333333";
    const BELA_BOX = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const state = threeMailboxes();
    state.accounts.push({ id: BELA, email: "bela@example.com", password: "x", displayName: "Bela", verified: true, plan: "free" });
    state.connections.push({ id: BELA_BOX, accountId: BELA, provider: "gmail", address: "bela-box@example.net", status: "active", schedule: defaultSchedule(), isRunning: false, lastProcessedAt: null });
    state.emails.push({
      id: "bela-1", connectionId: BELA_BOX, externalId: "ext-bela-1", subject: "Bela's quarterly report", from: "Boss <boss@example.net>", snippet: "Numbers inside.", body: "<p>Numbers</p>",
      category: "Finance", type: "primary", action: "info", confidence: 0.9, isArchived: false, isImportant: false, processedAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
    });
    // What the first person has: the mail and mailboxes that must not show up for the second.
    const ASHA_PRIVATE = ["Invoice 2214 is due Friday", "asha@example.com", "studio@example.com", "billing@example.com", "Receipt from the print shop"];

    await openShell(page, state, { at: "/emails", strict: true, probe: true });
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).getByText("Invoice 2214 is due Friday").first()).toBeVisible();
    await expect(root(page).locator("header").first()).toContainText("Asha");

    // The shell signs the first person out and the second one in, on the same page (nothing reloads).
    await leave(page);
    state.sessionAccountId = BELA;
    await page.evaluate(() => {
      window.__hostAuth = "Bearer bela-token";
      // From here on, a flash of the first person's text anywhere in the page is a leak.
      const seen = (window as unknown as { __sawAsha: string[] });
      seen.__sawAsha = [];
      const names = ["Invoice 2214 is due Friday", "asha@example.com", "studio@example.com", "billing@example.com", "Receipt from the print shop", "Asha"];
      // (watching the host's content area: the shell's own rail names the person too)
      new MutationObserver(() => {
        const text = document.getElementById("main")!.textContent ?? "";
        for (const name of names) if (text.includes(name) && !seen.__sawAsha.includes(name)) seen.__sawAsha.push(name);
      }).observe(document.getElementById("main")!, { subtree: true, childList: true, characterData: true });
    });
    const tokens: (string | undefined)[] = [];
    page.on("request", (req) => req.url().includes("/m/shiori/api/") && tokens.push(req.headers()["authorization"]));
    await enter(page, "/emails");
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).getByText("Bela's quarterly report").first()).toBeVisible();
    await expect(root(page).locator("header").first()).toContainText("Bela");
    await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);

    const text = (await root(page).textContent()) ?? "";
    for (const secret of ASHA_PRIVATE) expect(text, `the second person's page shows "${secret}"`).not.toContain(secret);
    expect(await page.evaluate(() => (window as unknown as { __sawAsha: string[] }).__sawAsha), "text of the first person that was in the page at some moment").toEqual([]);
    // Screens that read other caches: the dashboard and the settings, from the same page.
    await mainNav(page).getByRole("link", { name: "Settings" }).click();
    await expect(root(page).getByText("bela-box@example.net").first()).toBeVisible();
    await expect(root(page).getByText("studio@example.com")).toHaveCount(0);
    await mainNav(page).getByRole("link", { name: "Dashboard" }).click();
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
    expect(await root(page).textContent()).not.toContain("asha@example.com");
    expect(await page.evaluate(() => (window as unknown as { __sawAsha: string[] }).__sawAsha)).toEqual([]);
    // Every request since the switch carries the new token, none the old one.
    expect(tokens.length).toBeGreaterThan(3);
    expect([...new Set(tokens)]).toEqual(["Bearer bela-token"]);
    expect((await leakReport(page)).errors).toEqual([]);
    expect(ACCOUNT_ID).not.toBe(BELA);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: theme", () => {
  test("the dark class is on #shiori-root and never on <html> or <body>; the host's data-theme is adopted and Shiori's switch does not change the host", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("theme", "host-owned"));
    await openShell(page, seededState(), { attr: "dark" });
    await expect(h1(page, "Dashboard")).toBeVisible();
    // The host says dark (data-theme on <html>, the system says light): Shiori adopts it, on its own root.
    await expect(root(page)).toHaveClass(/\bdark\b/);
    const hostBefore = await hostPage(page);
    expect(hostBefore.html).toEqual({ lang: "en", "data-theme": "dark" });
    expect(hostBefore.body).toEqual({});
    const darkElements = () => page.evaluate(() => [...document.querySelectorAll(".dark")].map((el) => el.id || el.tagName));
    expect(await darkElements()).toEqual(["shiori-root"]);

    // Switching theme inside Shiori changes Shiori only.
    await root(page).getByRole("button", { name: "Switch to light theme" }).click();
    await expect(root(page)).toHaveClass(/\blight\b/);
    await expect(root(page)).not.toHaveClass(/\bdark\b/);
    expect(await darkElements()).toEqual([]);
    const hostAfter = await hostPage(page);
    expect({ ...hostAfter, localStorage: [] }).toEqual({ ...hostBefore, localStorage: [] });
    expect(hostAfter.html["data-theme"]).toBe("dark");
    expect(await page.evaluate(() => [localStorage.getItem("shiori:theme"), localStorage.getItem("theme")])).toEqual(["light", "host-owned"]);
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    expect(await darkElements()).toEqual(["shiori-root"]);
    expect(await page.evaluate(() => [document.documentElement.className, document.body.className])).toEqual(["", ""]);
    // A dialog (it opens inside the root) is dark too, and still not a class on the page.
    await mainNav(page).getByRole("link", { name: "Emails" }).click();
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(root(page).getByRole("dialog")).toBeVisible();
    expect(await root(page).getByRole("dialog").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(23, 27, 33)");
    expect(await darkElements()).toEqual(["shiori-root"]);
  });

  test("with a dark system setting and no host theme Shiori is dark on its own root only", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openShell(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => [document.documentElement.className, document.body.className, document.documentElement.hasAttribute("data-theme")])).toEqual(["", "", false]);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: widths", () => {
  const PAGES = [
    ["/dashboard", "Dashboard"],
    ["/emails", "Emails"],
    ["/labels", "Labels"],
    ["/settings", "Settings"],
  ] as const;
  for (const width of [390, 768, 1024, 1440]) {
    test(`Dashboard, Emails, Labels and Settings at ${width} px in the shell's grid: no horizontal overflow${width === 390 ? " (DESIGN.md: the phone width)" : ""}`, async ({ page }) => {
      const state = threeMailboxes();
      const size = { width, height: width === 390 ? 844 : 900 };
      for (const [route, heading] of PAGES) {
        await openShell(page, state, { at: route, size });
        await expect(h1(page, heading)).toBeVisible();
        await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
        if (route === "/emails") await expect(root(page).getByText("Invoice 2214 is due Friday").first()).toBeVisible();
        if (route === "/labels") await expect(root(page).getByRole("button", { name: "Create label" }).first()).toBeVisible();
        const m = await page.evaluate(() => {
          const de = document.documentElement;
          const rootEl = document.getElementById("shiori-root")!;
          const main = document.getElementById("main")!;
          // Anything inside the app that sticks out past the window's right edge (and is not inside something that scrolls sideways by design).
          const sticksOut = [...rootEl.querySelectorAll("*")]
            .filter((el) => {
              const box = el.getBoundingClientRect();
              if (box.width === 0 || box.right <= window.innerWidth + 1) return false;
              for (let p = el.parentElement; p && p !== rootEl; p = p.parentElement) if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) return false;
              return getComputedStyle(el).position !== "fixed";
            })
            .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(el.getBoundingClientRect().right)}`);
          return {
            page: de.scrollWidth - de.clientWidth,
            body: document.body.scrollWidth - de.clientWidth,
            root: rootEl.scrollWidth - rootEl.clientWidth,
            main: main.scrollWidth - main.clientWidth,
            rootRight: Math.round(rootEl.getBoundingClientRect().right) - window.innerWidth,
            sticksOut: sticksOut.slice(0, 5),
          };
        });
        expect(m, `${heading} at ${width} px`).toMatchObject({ page: 0, root: 0, main: 0 });
        expect(m.body).toBeLessThanOrEqual(0);
        expect(m.rootRight).toBeLessThanOrEqual(0);
        expect(m.sticksOut, `${heading} at ${width} px`).toEqual([]);
        // The module's own navigation: the rail from 1024 px, the menu button below it (inside the host's own rail's room).
        await expect(mainNav(page)).toHaveCount(width >= 1024 ? 1 : 0);
        await expect(root(page).getByRole("button", { name: "Open navigation" })).toHaveCount(width >= 1024 ? 0 : 1);
      }
    });
  }
});

// ------------------------------------------------------------------------------------------------------------------------------

test.describe("shell: a host that gives the plugin less than it needs", () => {
  test("a fetcher that rejects shows the inline error state with Try again, throws nothing into the host, and recovers when the network is back", async ({ page }) => {
    await openShell(page, seededState(), { at: "/dashboard", probe: true });
    await expect(h1(page, "Dashboard")).toBeVisible();
    // The network goes away; the next screen asks /me again and cannot reach it.
    await page.evaluate(() => (window.__hostOffline = true));
    await mainNav(page).getByRole("link", { name: "Emails" }).click();
    const alert = root(page).getByRole("alert");
    await expect(alert).toContainText("Could not load Shiori");
    await expect(alert).toContainText("Check your connection and try again.");
    await expect(root(page).getByRole("heading", { level: 1 })).toHaveCount(0);
    await root(page).getByRole("button", { name: "Try again" }).click();
    await expect(alert).toContainText("Could not load Shiori"); // still down: the same state, again
    await root(page).getByRole("button", { name: "Try again" }).click();
    await expect(root(page).getByRole("button", { name: "Try again" })).toBeVisible();
    // It is back.
    await page.evaluate(() => (window.__hostOffline = false));
    await root(page).getByRole("button", { name: "Try again" }).click();
    await expect(h1(page, "Emails")).toBeVisible();
    const report = await leakReport(page);
    expect(report.errors, "uncaught errors or unhandled rejections reached the host").toEqual([]);
  });

  test("a host whose fetcher rejects from the start: the same error state, no uncaught error, and no data on the page", async ({ page }) => {
    const state = threeMailboxes();
    await openShell(page, state, { at: "/emails", reject: true, probe: true });
    const alert = root(page).getByRole("alert");
    await expect(alert).toContainText("Could not load Shiori");
    await expect(root(page).getByRole("button", { name: "Try again" })).toBeVisible();
    expect(state.calls).toEqual([]); // nothing reached the network
    expect(await root(page).textContent()).not.toContain("asha@example.com");
    const report = await leakReport(page);
    expect(report.errors).toEqual([]);
    // And the module still unmounts cleanly from the error state.
    await leave(page);
    expect(describeLeaks((await leakReport(page)).entries.filter((e) => e.plugin)).map((l) => l.replace(/\s+\(.*$/, ""))).toEqual([AXIOS_SHIM]);
  });

  test("a host without window.HinaShared: loading plugin.js throws nothing into the page; the module is not registered and the console says why", async ({ page, expectConsole }) => {
    expectConsole(/window\.HinaShared is missing/); // the one console error this page is meant to get
    const said: string[] = [];
    page.on("console", (msg) => msg.type() === "error" && said.push(msg.text()));
    await page.addInitScript(installLeakProbe);
    await serveDist(page);
    await page.route("**/e2e/harness/no-shared.html", (route) =>
      route.fulfill({ contentType: "text/html", body: `<!doctype html><title>a host with no shared libraries</title><div id="root">host</div><script src="/m/shiori/_web/plugin.js"></script>` }),
    );
    await page.goto("/e2e/harness/no-shared.html");
    await expect(page.locator("#root")).toHaveText("host");
    await page.waitForFunction(() => [...document.scripts].some((s) => s.src.endsWith("/plugin.js")));
    expect(await page.evaluate(() => (window as unknown as { __hinaPlugins?: unknown }).__hinaPlugins)).toBeUndefined();
    expect((await leakReport(page)).errors, "uncaught errors reached the host").toEqual([]);
    expect(said).toEqual([expect.stringContaining("window.HinaShared is missing")]);
  });
});
