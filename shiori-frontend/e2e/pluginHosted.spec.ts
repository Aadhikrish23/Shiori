import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { threeMailboxes } from "./helpers/inboxData";
import { CONN_A, mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";

// Task C2: Shiori inside a host page. e2e/harness/host.html stands in for the Hina shell (its global element rules, its grid and
// `.content.full` area, its own #root and #main, a field of its own) around the real hosted screens (src/plugin/index.tsx), with the plugin's BUILT
// stylesheet (../Backend/web/dist/plugin.css, built by e2e/helpers/ensurePluginBuild.ts). One spec at the end loads the BUILT plugin.js too.
// What must hold: the host's page (<html>, <body>, #root, #main, its keys, its storage, its scrolling) is never touched.

const DIST = join(process.cwd(), "..", "Backend", "web", "dist");
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

declare global {
  interface Window {
    __host: { keys: string[]; hashes: string[] };
  }
}

const openHost = async (
  page: Page,
  state: MockState,
  opts: { at?: string; size?: { width: number; height: number }; bundle?: boolean; theme?: string; attr?: string } = {},
) => {
  await page.setViewportSize(opts.size ?? DESKTOP);
  // The folder the shell serves at /m/shiori/_web/ (the host's static route for the module's built screens).
  await page.route("**/m/shiori/_web/**", (route) => {
    const file = join(DIST, new URL(route.request().url()).pathname.replace(/^.*\/_web\//, ""));
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "not in the plugin folder" });
  });
  const api = await mockApi(page, state);
  const query = new URLSearchParams({ at: opts.at ?? "/dashboard" });
  if (opts.bundle) query.set("bundle", "1");
  if (opts.theme) query.set("theme", opts.theme);
  if (opts.attr) query.set("attr", opts.attr);
  await page.goto(`/e2e/harness/host.html?${query.toString()}`);
  return api;
};

const root = (page: Page) => page.locator("#shiori-root");
const h1 = (page: Page, name: string) => root(page).getByRole("heading", { level: 1, name });

/** What the host page looks like from the outside: everything a hosted app could have changed. */
const hostSnapshot = (page: Page) =>
  page.evaluate(() => {
    const host = document.getElementById("host-title")!;
    const style = getComputedStyle(host);
    return {
      htmlClass: document.documentElement.className,
      htmlStyle: document.documentElement.getAttribute("style"),
      bodyClass: document.body.className,
      bodyStyle: document.body.getAttribute("style"),
      hostRootInert: document.getElementById("root")!.hasAttribute("inert"),
      hostMainTag: document.getElementById("main")?.tagName,
      mainCount: document.querySelectorAll("#main").length,
      hostH1: { size: style.fontSize, margin: style.marginBottom, family: style.fontFamily },
      hostInputPadding: getComputedStyle(document.getElementById("host-input")!).padding,
      hash: location.hash,
    };
  });

test.describe("hosted: the host page is left alone", () => {
  test("nothing on <html>, <body>, #root or the host's own elements changes, with the theme toggled and a dialog opened", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => localStorage.setItem("theme", "host-owned"));
    await openHost(page, seededState(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    const before = await hostSnapshot(page);
    // The host's own element rules are still the host's (an unscoped reset or an unprefixed rule would change them).
    expect(await hostSnapshot(page)).toEqual(before);
    expect(before).toMatchObject({ htmlClass: "", htmlStyle: null, bodyClass: "", bodyStyle: null, hostRootInert: false, hostMainTag: "MAIN", mainCount: 1 });
    expect(before.hostH1).toMatchObject({ size: "28px", margin: "20px" });
    expect(before.hostInputPadding).toBe("8.8px 11.2px");

    await root(page).getByRole("button", { name: "Switch to light theme" }).click();
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(root(page).getByRole("dialog")).toBeVisible();
    expect(await hostSnapshot(page)).toEqual(before);
    // The host's storage key was never read as a theme and never overwritten.
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("host-owned");
  });

  test("the host's inputs and buttons keep the host's look, and Shiori's keep Shiori's (each side's reset stays on its own side)", async ({ page }) => {
    await openHost(page, seededState(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    const look = await page.evaluate(() => {
      const pad = (el: Element) => getComputedStyle(el).padding;
      const hostButton = document.createElement("button");
      hostButton.textContent = "host";
      document.getElementById("host-title")!.after(hostButton);
      const ours = document.querySelector("#shiori-root button")!;
      return { hostButtonPadding: pad(hostButton), shioriButtonPadding: pad(ours), shioriButtonBg: getComputedStyle(ours).backgroundColor, ourTitle: getComputedStyle(document.querySelector("#shiori-root h1")!).fontFamily };
    });
    expect(look.hostButtonPadding).toBe("9.6px 17.6px"); // the host's `button { padding: 0.6rem 1.1rem }`
    expect(look.shioriButtonPadding).not.toBe("9.6px 17.6px"); // not the host's rule leaking in
    expect(look.shioriButtonBg).not.toBe("rgb(42, 74, 159)"); // not the host's accent
    expect(look.ourTitle).toContain("Source Serif 4 Variable");
  });
});

test.describe("hosted: theme", () => {
  test("starts from the system setting, never from the host's key; the choice is kept under Shiori's own key", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("theme", "dark")); // the host's own key
    await openHost(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    await expect(root(page)).toHaveClass(/\blight\b/);
    await expect(root(page)).not.toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("shiori:theme"))).toBeNull(); // nothing is stored until the person chooses
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => [localStorage.getItem("shiori:theme"), localStorage.getItem("theme")])).toEqual(["dark", "dark"]);
    // (the host's key was already "dark"; the next spec proves it is not written)
  });

  test("the plugin's own stored value comes before the system setting", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("shiori:theme", "dark"));
    await openHost(page, seededState());
    await expect(root(page)).toHaveClass(/\bdark\b/);
  });

  test("the host's theme (a prop, or a data-theme attribute) comes before both; the prop before the attribute", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("shiori:theme", "light"));
    await openHost(page, seededState(), { theme: "dark" });
    await expect(root(page)).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("shiori:theme"))).toBe("light"); // the host's theme is not stored as the person's

    await openHost(page, seededState(), { attr: "dark" });
    await expect(root(page)).toHaveClass(/\bdark\b/);

    await openHost(page, seededState(), { theme: "light", attr: "dark" });
    await expect(root(page)).toHaveClass(/\blight\b/);
  });

  test("a toggle is not undone by moving to another page, and a toggle never writes the host's key", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("theme", "host-owned"));
    await openHost(page, seededState(), { attr: "light" });
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    await root(page).getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Labels" }).click();
    await expect(h1(page, "Labels")).toBeVisible();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("host-owned");
    const stray = await page.evaluate(() => ({ html: document.documentElement.className, body: document.body.className }));
    expect(stray).toEqual({ html: "", body: "" });
  });
});

test.describe("hosted: dialogs", () => {
  const dialog = (page: Page) => root(page).getByRole("dialog");

  test("a dialog opens inside #shiori-root, wears the dark theme, and leaves the host's body, #root and keys alone", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openHost(page, seededState(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    const opener = root(page).getByRole("button", { name: "Process mailboxes" });
    await opener.click();
    await expect(dialog(page)).toBeVisible();

    // Inside the app's root (not <body>), where the theme variables and the scoped styles are.
    expect(await page.locator("body > div > [role=dialog], body > [role=dialog]").count()).toBe(0); // nothing was put in <body>
    expect(await dialog(page).evaluate((el) => !!el.closest("#shiori-root") && el.parentElement?.parentElement?.id === "shiori-root")).toBe(true);
    // The dark card colour (#171b21), not a light one: the dialog sees #shiori-root.dark's variables.
    expect(await dialog(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(23, 27, 33)");
    expect(await dialog(page).evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Hanken Grotesk Variable");

    // The host: body not locked, its #root not inert, its own field still works; only the app behind the dialog is frozen.
    const frozen = await page.evaluate(() => ({
      bodyOverflow: document.body.style.overflow,
      bodyStyle: document.body.getAttribute("style"),
      hostRootInert: document.getElementById("root")!.hasAttribute("inert"),
      appInert: document.querySelector("#shiori-root > [data-shiori-app]")!.hasAttribute("inert"),
      scrollerOverflow: (document.querySelector("[data-shiori-scroll]") as HTMLElement).style.overflow,
    }));
    expect(frozen).toEqual({ bodyOverflow: "", bodyStyle: null, hostRootInert: false, appInert: true, scrollerOverflow: "hidden" });
    await page.locator("#host-input").fill("typed in the host");
    await expect(page.locator("#host-input")).toHaveValue("typed in the host");

    // Keys: the host sees its own keys (the dialog does not swallow them), and Escape in the host does not close the dialog.
    await page.locator("#host-input").press("Escape");
    await page.locator("#host-input").press("Tab");
    expect(await page.evaluate(() => window.__host.keys)).toEqual(expect.arrayContaining(["Escape", "Tab"]));
    await expect(dialog(page)).toBeVisible();

    // Escape with focus inside closes it, and everything is put back.
    await dialog(page).getByLabel("Close").focus();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    const after = await page.evaluate(() => ({
      bodyStyle: document.body.getAttribute("style"),
      appInert: document.querySelector("#shiori-root > [data-shiori-app]")!.hasAttribute("inert"),
      scrollerOverflow: (document.querySelector("[data-shiori-scroll]") as HTMLElement).style.overflow,
    }));
    expect(after).toEqual({ bodyStyle: null, appInert: false, scrollerOverflow: "" });
    await expect(opener).toBeFocused();
  });

  test("a message drawer opens in the root; Escape closes it and the inert mark comes off the app", async ({ page }) => {
    await openHost(page, threeMailboxes(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    await root(page).getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
    await expect(dialog(page)).toBeVisible();
    expect(await page.evaluate(() => document.body.getAttribute("style"))).toBeNull();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.querySelector("#shiori-root > [data-shiori-app]")!.hasAttribute("inert"))).toBe(false);
  });

  test("the phone navigation drawer opens inside the root and the host's page is untouched", async ({ page }) => {
    await openHost(page, seededState(), { size: PHONE });
    await expect(h1(page, "Dashboard")).toBeVisible();
    const before = await hostSnapshot(page);
    await root(page).getByRole("button", { name: "Open navigation" }).click();
    const nav = root(page).getByRole("dialog", { name: "Navigation" });
    await expect(nav).toBeVisible();
    expect(await nav.evaluate((el) => !!el.closest("#shiori-root"))).toBe(true);
    expect(await hostSnapshot(page)).toEqual(before);
    await nav.getByRole("link", { name: "Labels" }).click();
    await expect(h1(page, "Labels")).toBeVisible();
    await expect(nav).toHaveCount(0);
    expect(await page.evaluate(() => location.pathname)).toBe("/app/shiori/labels");
  });
});

test.describe("hosted: skip link and ids", () => {
  test("the skip link focuses Shiori's own main element and never changes the host's URL hash; no id clashes", async ({ page }) => {
    await openHost(page, seededState());
    await expect(h1(page, "Dashboard")).toBeVisible();
    const skip = root(page).getByRole("link", { name: "Skip to main content" });
    await skip.focus();
    await page.keyboard.press("Enter");
    const result = await page.evaluate(() => ({
      hash: location.hash,
      hashEvents: window.__host.hashes,
      activeId: document.activeElement?.id,
      mainIds: [...document.querySelectorAll("#main")].map((el) => el.tagName),
      insideIds: [...document.querySelectorAll("#shiori-root [id]")].map((el) => el.id).filter((id) => id === "main" || id === "root"),
    }));
    expect(result).toEqual({ hash: "", hashEvents: [], activeId: "shiori-main", mainIds: ["MAIN"], insideIds: [] });
    // The click does the same as the keyboard.
    await page.locator("#host-input").focus();
    await skip.evaluate((el) => (el as HTMLElement).click());
    expect(await page.evaluate(() => [location.hash, document.activeElement?.id])).toEqual(["", "shiori-main"]);
  });
});

test.describe("hosted: layout in the host's content area", () => {
  const measure = (page: Page) =>
    page.evaluate(() => {
      const de = document.documentElement;
      const rootEl = document.getElementById("shiori-root")!;
      const scroller = document.querySelector("[data-shiori-scroll]") as HTMLElement;
      const box = rootEl.getBoundingClientRect();
      return {
        pageOverflowX: de.scrollWidth - de.clientWidth,
        rootOverflowX: rootEl.scrollWidth - rootEl.clientWidth,
        scrollerOverflowX: scroller.scrollWidth - scroller.clientWidth,
        pageScrolls: de.scrollHeight > window.innerHeight + 1,
        scrollerScrolls: scroller.scrollHeight > scroller.clientHeight + 1,
        rootHeight: Math.round(box.height),
        rootBottom: Math.round(box.bottom),
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    });

  for (const [label, size] of [
    ["desktop (1280 px)", DESKTOP],
    ["small desktop (1024 px)", { width: 1024, height: 800 }],
    ["tablet (800 px, beside the host's own rail)", { width: 800, height: 800 }],
    ["phone (390 px)", PHONE],
  ] as const) {
    for (const [route, heading] of [
      ["/dashboard", "Dashboard"],
      ["/emails", "Emails"],
      ["/labels", "Labels"],
      ["/settings", "Settings"],
    ] as const) {
      test(`${heading} at ${label}: no sideways overflow, and only one thing scrolls`, async ({ page }) => {
        await openHost(page, threeMailboxes(), { at: route, size });
        await expect(h1(page, heading)).toBeVisible();
        // Let the lists load (the data decides how tall the page is).
        await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
        const m = await measure(page);
        // Inside a host the app's own rail needs 1024 px (the host has one too); below that its navigation is the menu button.
        await expect(root(page).getByRole("navigation", { name: "Main" })).toHaveCount(size.width >= 1024 ? 1 : 0);
        await expect(root(page).getByRole("button", { name: "Open navigation" })).toHaveCount(size.width >= 1024 ? 0 : 1);
        expect(m.pageOverflowX).toBeLessThanOrEqual(0);
        expect(m.rootOverflowX).toBeLessThanOrEqual(0);
        expect(m.scrollerOverflowX).toBeLessThanOrEqual(0);
        // Never both: the host's page and the app's own column scrolling at once is the double scrollbar.
        expect(m.pageScrolls && m.scrollerScrolls, JSON.stringify(m)).toBe(false);
        // The app fills the host's content area (desktop: at least the window's height).
        if (size.width > 700) expect(m.rootHeight).toBeGreaterThanOrEqual(m.viewport.h - 1);
      });
    }
  }

  test("a host that gives the app a fixed height gets one scrollbar inside the app, not a second one on the page", async ({ page }) => {
    await openHost(page, threeMailboxes(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    // The shell's own content area has no height of its own; a host that does (an app frame) must get the app's column scrolling inside it.
    await page.evaluate(() => {
      const main = document.getElementById("main")!;
      main.style.height = "420px";
      main.style.overflow = "hidden";
    });
    const m = await measure(page);
    expect(m.rootHeight).toBe(420);
    expect(m.scrollerScrolls).toBe(true);
    expect(m.pageScrolls).toBe(false);
    expect(m.pageOverflowX).toBeLessThanOrEqual(0);
  });
});

test.describe("hosted: focus and the host's fetch", () => {
  const SUGGEST = `**/api/email/${CONN_A}/ext1/suggest-reply`;

  test("an arriving reply suggestion does not take focus from the host's own field", async ({ page }) => {
    await openHost(page, threeMailboxes(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(SUGGEST, async (route) => {
      await gate;
      await route.fallback().catch(() => undefined);
    });
    await root(page).getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
    await root(page).getByRole("dialog").getByRole("button", { name: "Suggest reply" }).click();
    await expect(root(page).getByRole("dialog").getByRole("button", { name: "Cancel" })).toBeVisible();
    await page.locator("#host-input").focus();
    release();
    await expect(root(page).getByRole("dialog").getByRole("textbox", { name: /^Suggested reply/ })).toBeVisible();
    await expect(page.locator("#host-input")).toBeFocused();
  });

  test("the host's fetch gets a plain URL and init: the bearer token is added and a JSON body keeps its content type", async ({ page }) => {
    const seen: Array<{ method: string; url: string; auth: string | undefined; type: string | undefined }> = [];
    await openHost(page, seededState(), { at: "/labels" });
    page.on("request", (req) => {
      if (req.url().includes("/m/shiori/api/")) seen.push({ method: req.method(), url: new URL(req.url()).pathname, auth: req.headers()["authorization"], type: req.headers()["content-type"] });
    });
    await expect(h1(page, "Labels")).toBeVisible();
    await root(page).getByRole("button", { name: "Create label" }).first().click();
    await root(page).getByRole("dialog").getByLabel("Label name").fill("Receipts");
    await root(page).getByRole("dialog").getByRole("button", { name: "Create label" }).click();
    await expect.poll(() => seen.some((r) => r.method === "POST")).toBe(true);
    const post = seen.find((r) => r.method === "POST")!;
    expect(post.url).toBe("/m/shiori/api/labels");
    expect(post.auth).toBe("Bearer host-test-token");
    expect(post.type).toContain("application/json");
    expect(seen.filter((r) => r.method === "GET").every((r) => r.auth === "Bearer host-test-token")).toBe(true);
  });
});

test.describe("hosted: the built plugin.js, loaded the way the shell loads it", () => {
  test("registers window.__hinaPlugins.shiori, renders a screen into #shiori-root with the shell's React and leaves the host alone", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // The host keeps "dark" under its own "theme" key; the system says light: the built bundle must follow the system, not the host's key.
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await openHost(page, seededState(), { bundle: true, at: "/settings" });
    const shape = await page.evaluate(() => {
      const plugin = (window as unknown as { __hinaPlugins: Record<string, { nav: { label: string; path: string }[]; routes: { path: string }[]; createApiClient: unknown }> }).__hinaPlugins.shiori;
      return { nav: plugin.nav, routes: plugin.routes.map((r) => r.path), client: typeof plugin.createApiClient };
    });
    expect(shape.nav.map((n) => n.path)).toEqual(["/dashboard", "/emails", "/labels", "/settings"]);
    expect(shape.routes).toEqual(expect.arrayContaining(["/dashboard", "/emails", "/labels", "/settings"]));
    expect(shape.client).toBe("function");

    await expect(root(page)).toHaveClass(/\blight\b/);
    await expect(root(page).getByRole("navigation", { name: "Main" })).toBeVisible();
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    await root(page).getByRole("button", { name: "Switch to light theme" }).click();
    await expect(root(page)).toHaveClass(/\blight\b/);
    expect(await page.evaluate(() => [localStorage.getItem("shiori:theme"), localStorage.getItem("theme")])).toEqual(["light", "dark"]); // kept under its own key only
    await root(page).getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(root(page)).toHaveClass(/\bdark\b/);
    // No signed-in account yet (that arrives with the host's identity): the shell around the page is there, nothing is signed out of.
    await expect(root(page).getByRole("button", { name: "Sign out" })).toHaveCount(0);
    const snapshot = await hostSnapshot(page);
    expect(snapshot).toMatchObject({ htmlClass: "", htmlStyle: null, bodyClass: "", bodyStyle: null, hostRootInert: false, mainCount: 1 });
    expect(snapshot.hostH1).toMatchObject({ size: "28px" });
    expect(errors).toEqual([]);

    // At phone width the drawer opens inside the root, and the host's body is not locked.
    await page.setViewportSize(PHONE);
    await root(page).getByRole("button", { name: "Open navigation" }).click();
    const nav = root(page).getByRole("dialog", { name: "Navigation" });
    await expect(nav).toBeVisible();
    expect(await page.evaluate(() => [document.body.getAttribute("style"), document.getElementById("root")!.hasAttribute("inert")])).toEqual([null, false]);
    // The dark theme reaches the dialog; the fonts were fetched from the plugin folder (relative URLs).
    expect(await nav.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(23, 27, 33)");
    await expect.poll(() => page.evaluate(() => document.fonts.check('600 16px "Source Serif 4 Variable"'))).toBe(true);
  });
});
