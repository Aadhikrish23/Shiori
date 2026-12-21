import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { mail, threeMailboxes } from "./helpers/inboxData";
import { CONN_A, mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";

// Task C2: Shiori inside a host page. e2e/harness/host.html stands in for the Hina shell (its real stylesheet, e2e/harness/shell.css, its grid and
// `.content.full` area, its own #root and #main, a field of its own) around the real hosted screens (src/plugin/index.tsx), with the plugin's BUILT
// stylesheet (../Backend/web/dist/plugin.css, built by e2e/helpers/ensurePluginBuild.ts). One spec at the end loads the BUILT plugin.js too.
// What must hold: the host's page (<html>, <body>, #root, #main, its keys, its storage, its scrolling) is never touched.

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(FRONTEND, "..", "Backend", "web", "dist");
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

declare global {
  interface Window {
    __host: { keys: string[]; hashes: string[] };
  }
}

/** The folder the shell serves at /m/shiori/_web/ (the host's static route for the module's built screens). */
const serveDist = (page: Page) =>
  page.route("**/m/shiori/_web/**", (route) => {
    const file = join(DIST, new URL(route.request().url()).pathname.replace(/^.*\/_web\//, ""));
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "not in the plugin folder" });
  });

const openHost = async (
  page: Page,
  state: MockState,
  opts: { at?: string; size?: { width: number; height: number }; bundle?: boolean; theme?: string; attr?: string; fixed?: number } = {},
) => {
  await page.setViewportSize(opts.size ?? DESKTOP);
  await serveDist(page);
  const api = await mockApi(page, state);
  const query = new URLSearchParams({ at: opts.at ?? "/dashboard" });
  if (opts.bundle) query.set("bundle", "1");
  if (opts.theme) query.set("theme", opts.theme);
  if (opts.attr) query.set("attr", opts.attr);
  if (opts.fixed) query.set("fixed", String(opts.fixed));
  await page.goto(`/e2e/harness/host.html?${query.toString()}`);
  return api;
};

/** Sixty messages in the first mailbox on top of the three-mailbox data: a tall Emails page (it lists 20 at a time and loads more). */
const sixtyMessages = (): MockState => {
  const state = threeMailboxes();
  for (let n = 100; n < 160; n++) state.emails.push(mail(n, CONN_A, { processedAt: new Date(Date.now() - n * 60_000).toISOString() }));
  return state;
};

// Two kinds of host: the Hina shell's, whose content area is as tall as its content (the WINDOW scrolls), and one that gives the
// content area a height of its own and scrolls it (a fixed frame). The app must lay out and keep its rail and top bar in view in both.
const HOSTS = [
  { name: "the shell (the window scrolls)", fixed: undefined },
  { name: "a fixed-height host (its content area scrolls)", fixed: 600 },
] as const;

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

// The test elements for the look comparison: one of each kind of element a host's stylesheet sets rules on.
const PROBES = `
  <div id="probe" style="width: 600px">
    <h1 data-probe="h1">Heading one</h1><h2 data-probe="h2">Heading two</h2><h3 data-probe="h3">Heading three</h3>
    <p data-probe="p">A paragraph of text that is long enough to wrap onto a second line when the room is narrow, and to show a maximum width when it has one, with a few more words.</p>
    <label data-probe="label">A label <input data-probe="input-in-label" /></label>
    <label data-probe="label-for" for="p-in">Label for</label><input id="p-in" data-probe="input" type="text" placeholder="text" />
    <input data-probe="input-disabled" type="text" disabled />
    <a data-probe="a" href="#x">A link</a>
    <ul data-probe="ul"><li data-probe="li">One</li><li>Two</li></ul>
    <ol data-probe="ol"><li data-probe="ol-li">One</li></ol>
    <button data-probe="button" type="button">Button</button><button data-probe="button-disabled" type="button" disabled>Disabled</button>
    <select data-probe="select"><option>One</option></select>
    <textarea data-probe="textarea">Text</textarea>
    <table data-probe="table"><tbody><tr data-probe="tr"><th data-probe="th">H</th><td data-probe="td">Cell</td></tr></tbody></table>
    <pre data-probe="pre">pre</pre><code data-probe="code">code</code><strong data-probe="strong">bold</strong><small data-probe="small">small</small>
    <img data-probe="img" alt="" width="40" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
    <div data-probe="div">div</div><span data-probe="span">span</span>
  </div>`;
// Every property any of the host's rules (or the browser's defaults for a bare element) could change.
const LOOK = [
  "display", "position", "width", "max-width", "min-width", "height", "box-sizing",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "word-spacing", "text-transform", "text-align", "text-decoration-line", "text-indent",
  "color", "background-color", "opacity", "cursor",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width", "border-top-style", "border-top-color", "border-top-left-radius",
  "outline-style", "list-style-type", "vertical-align", "white-space",
] as const;

/** The computed look of every probe element in the app's root, by name. */
const lookOf = (page: Page) =>
  page.evaluate(async (props) => {
    // Text widths depend on the fonts, which load when the first text that uses them is laid out.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await document.fonts.ready;
    const out: Record<string, Record<string, string>> = {};
    for (const el of document.querySelectorAll("#shiori-root #probe [data-probe]")) {
      const style = getComputedStyle(el);
      out[(el as HTMLElement).dataset.probe!] = Object.fromEntries(props.map((p) => [p, style.getPropertyValue(p)]));
    }
    return out;
  }, LOOK as unknown as string[]);

test.describe("hosted: the host's stylesheet does not restyle Shiori's elements", () => {
  test("p, label, input, h1-h3, a, ul, button, select, textarea, table... look the same under the shell's real stylesheet as in a page without one", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await serveDist(page);

    // The control: the built plugin.css and nothing else.
    await page.goto("/e2e/harness/bare.html");
    await page.locator("#shiori-root").evaluate((rootEl, html) => {
      const el = rootEl as HTMLElement;
      el.className = "light";
      el.innerHTML = html;
    }, PROBES);
    const bare = await lookOf(page);
    expect(Object.keys(bare).length).toBeGreaterThan(20);

    // The same markup inside the hosted app's root, in the page that has the shell's stylesheet (shell.css: p, label, input, h1...).
    await openHost(page, seededState(), { at: "/settings" });
    await expect(h1(page, "Settings")).toBeVisible();
    await expect(root(page)).toHaveClass(/\blight\b/);
    await root(page).evaluate((el, html) => el.insertAdjacentHTML("beforeend", html), PROBES);
    // (it really is the shell's stylesheet that is applied to the host's own elements)
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("host-input")!).display)).toBe("block");
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("host-title")!).letterSpacing)).not.toBe("normal");
    const hosted = await lookOf(page);

    // Widths of block elements follow the room, which is the 600 px box in both pages; everything else must be equal.
    for (const name of Object.keys(bare)) expect(hosted[name], name).toEqual(bare[name]);
    // And the specific properties the shell sets, by name (so a failure says which one leaked):
    expect(hosted.p["max-width"]).toBe("none");
    expect(hosted.label.display).toBe("inline");
    expect(hosted.input.display).toBe(bare.input.display);
    expect(hosted.input.width).toBe(bare.input.width);
    expect(hosted.h1["letter-spacing"]).toBe("normal");
    expect(hosted.h1["line-height"]).toBe(bare.p["line-height"]);
  });

  test("a message row's sender and snippet use the room they have, not the host's 60-character paragraph limit", async ({ page }) => {
    await openHost(page, threeMailboxes(), { at: "/emails", size: { width: 1440, height: 900 } });
    await expect(h1(page, "Emails")).toBeVisible();
    const widths = await page.evaluate(() => [...document.querySelectorAll("#shiori-root p")].map((p) => getComputedStyle(p).maxWidth));
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths)).toEqual(new Set(["none"]));
  });

  test("the shell fixture is still a verbatim copy of the real shell stylesheet", async () => {
    const real = process.env.HINA_SHELL_CSS ?? resolve(FRONTEND, "..", "..", "Hina", "apps", "shell", "src", "styles.css");
    if (!existsSync(real)) {
      // A skip is easy to miss: say it in the log and put it in the report's annotations too.
      const reason = `the real shell stylesheet was not found at ${real}: shell.css is NOT checked against it (set HINA_SHELL_CSS or put the Hina repository next to this one)`;
      console.warn(`[pluginHosted] ${reason}`);
      test.info().annotations.push({ type: "skip-reason", description: reason });
      test.skip(true, reason);
    }
    const body = (text: string) => text.replace(/\r\n/g, "\n").replace(/^\/\*[\s\S]*?\*\/\n/, "");
    const fixture = readFileSync(join(FRONTEND, "e2e", "harness", "shell.css"), "utf8");
    expect(body(fixture).trim(), "copy E:\\Hina\\apps\\shell\\src\\styles.css over e2e/harness/shell.css (below its header comment)").toBe(readFileSync(real, "utf8").replace(/\r\n/g, "\n").trim());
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
      hostMainStyle: document.getElementById("main")!.getAttribute("style"),
    }));
    expect(frozen).toEqual({ bodyOverflow: "", bodyStyle: null, hostRootInert: false, appInert: true, hostMainStyle: null });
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
    }));
    expect(after).toEqual({ bodyStyle: null, appInert: false });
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

test.describe("hosted: a dialog in a host whose page scrolls", () => {
  const dialog = (page: Page) => root(page).getByRole("dialog");
  const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

  test("the wheel over the scrim or over a panel that cannot scroll does not scroll the host's page; the page scrolls again once it is closed", async ({ page }) => {
    await openHost(page, sixtyMessages(), { at: "/emails", size: { width: 1280, height: 600 } });
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).getByText("Message number 100").first()).toBeVisible();
    await page.mouse.move(700, 300);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => scrollY(page)).toBeGreaterThan(200); // control: the page does scroll with the wheel

    await root(page).getByRole("button", { name: "Process mailboxes" }).click(); // (scrolls the button into view, back at the top)
    await expect(dialog(page)).toBeVisible();
    const before = await scrollY(page);
    const panel = (await dialog(page).boundingBox())!;
    await page.mouse.move(8, 300); // the scrim, left of the centred panel
    await page.mouse.wheel(0, 600);
    await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2); // the middle of the panel
    await page.mouse.wheel(0, 600);
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(250); // a smooth scroll would still be under way
    expect(await scrollY(page), "the wheel did not move the page behind the dialog").toBe(before);
    expect(await page.evaluate(() => [document.body.getAttribute("style"), document.getElementById("main")!.getAttribute("style")])).toEqual([null, null]);

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.mouse.move(700, 300);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => scrollY(page)).toBeGreaterThan(before + 200);
  });


  test("a panel that can scroll still scrolls under the wheel, and stops at its end instead of passing the wheel on to the page", async ({ page }) => {
    await openHost(page, sixtyMessages(), { at: "/emails", size: { width: 1280, height: 600 } });
    await expect(h1(page, "Emails")).toBeVisible();
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    const panel = dialog(page);
    await expect(panel).toBeVisible();
    // Make the panel's body taller than the panel (the app's own dialogs are short; the guard is what is under test).
    await panel.evaluate((el) => {
      const body = el.querySelector<HTMLElement>(".overflow-y-auto")!;
      const filler = document.createElement("div");
      filler.style.height = "1500px";
      body.appendChild(filler);
    });
    const box = (await panel.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => panel.evaluate((el) => el.querySelector<HTMLElement>(".overflow-y-auto")!.scrollTop)).toBeGreaterThan(100);
    await page.mouse.wheel(0, 5000); // to the end, and beyond it
    await page.mouse.wheel(0, 5000);
    await page.waitForTimeout(250);
    expect(await scrollY(page)).toBe(0);
  });

  test("Escape closes the top dialog when focus has fallen to <body>, and leaves the host's keys alone", async ({ page }) => {
    await openHost(page, seededState(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(dialog(page)).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    // The key still reached the host's own listener, and a key pressed in the host's field with a dialog open does not close it.
    expect(await page.evaluate(() => window.__host.keys)).toContain("Escape");
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(dialog(page)).toBeVisible();
    await page.locator("#host-input").press("Escape");
    await expect(dialog(page)).toBeVisible();
  });

  test("a dialog covers a host element with a positive z-index: the app's root is not a stacking context of its own", async ({ page }) => {
    await openHost(page, seededState(), { at: "/emails" });
    await expect(h1(page, "Emails")).toBeVisible();
    expect(await root(page).evaluate((el) => [getComputedStyle(el).isolation, getComputedStyle(el).zIndex])).toEqual(["auto", "auto"]);
    // The host's own overlay (a toast, a menu, a banner) over the top-left corner of the window, above the app's content.
    await page.evaluate(() => {
      const overlay = document.createElement("div");
      overlay.id = "host-overlay";
      overlay.textContent = "host overlay";
      overlay.style.cssText = "position:fixed;left:0;top:0;width:260px;height:120px;z-index:10;background:red";
      document.body.appendChild(overlay);
    });
    const topAt = (x: number, y: number) => page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("#host-overlay, #shiori-root")?.id, [x, y]);
    expect(await topAt(100, 60)).toBe("host-overlay");
    await root(page).getByRole("button", { name: "Process mailboxes" }).click();
    await expect(dialog(page)).toBeVisible();
    expect(await topAt(100, 60)).toBe("shiori-root"); // the scrim is above the host's overlay
  });
});

test.describe("hosted: a dialog in a host whose page scrolls (touch)", () => {
  test.use({ hasTouch: true });
  const dialog = (page: Page) => root(page).getByRole("dialog");
  const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

    test("a touch swipe on the scrim does not scroll the host's page", async ({ page }) => {
      await openHost(page, sixtyMessages(), { at: "/emails", size: { width: 390, height: 700 } });
      await expect(h1(page, "Emails")).toBeVisible();
      await expect(root(page).getByText("Message number 100").first()).toBeVisible();
      const session = await page.context().newCDPSession(page);
      // A finger drag upward by 400 px from (x, y), in small steps: the page scrolls down with it.
      const swipe = async (x: number, y: number) => {
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 10; i++) {
          await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - i * 40 }] });
          await page.waitForTimeout(16);
        }
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      // A fast swipe leaves fling inertia that keeps the page moving after the finger is up (how long depends on the machine), and a
      // scrollTo does not always cancel it. So nothing is read or reset until the page has stood still for a while.
      const settled = async () => {
        let last = -1;
        let stable = 0;
        while (stable < 6) {
          const now = await scrollY(page);
          stable = now === last ? stable + 1 : 0;
          last = now;
          await page.waitForTimeout(50);
        }
        return last;
      };
      await swipe(200, 500);
      expect(await settled(), "control: with no dialog open a swipe scrolls the page").toBeGreaterThan(100);

      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      expect(await settled(), "back at the top before the dialog opens").toBe(0);
      await root(page).getByRole("button", { name: "Open navigation" }).click();
      const drawer = dialog(page);
      await expect(drawer).toBeVisible();
      const box = (await drawer.boundingBox())!;
      await swipe(Math.min(380, box.x + box.width + 40), 500); // on the scrim, right of the drawer
      await swipe(box.x + box.width / 2, 600); // on the drawer, which does not scroll
      expect(await settled(), "the swipes on the scrim and the drawer did not move the page").toBe(0);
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
  /** How the page and the host's content area scroll, and how wide things are. */
  const measure = (page: Page) =>
    page.evaluate(() => {
      const de = document.documentElement;
      const rootEl = document.getElementById("shiori-root")!;
      const main = document.getElementById("main")!;
      const box = rootEl.getBoundingClientRect();
      return {
        pageOverflowX: de.scrollWidth - de.clientWidth,
        rootOverflowX: rootEl.scrollWidth - rootEl.clientWidth,
        mainOverflowX: main.scrollWidth - main.clientWidth,
        pageScrolls: de.scrollHeight > window.innerHeight + 1,
        mainScrolls: main.scrollHeight > main.clientHeight + 1,
        rootHeight: Math.round(box.height),
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    });

  for (const host of HOSTS) {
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
        test(`${heading} at ${label} in ${host.name}: no sideways overflow, and only one thing scrolls`, async ({ page }) => {
          await openHost(page, threeMailboxes(), { at: route, size, fixed: host.fixed });
          await expect(h1(page, heading)).toBeVisible();
          // Let the lists load (the data decides how tall the page is).
          await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
          const m = await measure(page);
          // Inside a host the app's own rail needs 1024 px (the host has one too); below that its navigation is the menu button.
          await expect(root(page).getByRole("navigation", { name: "Main" })).toHaveCount(size.width >= 1024 ? 1 : 0);
          await expect(root(page).getByRole("button", { name: "Open navigation" })).toHaveCount(size.width >= 1024 ? 0 : 1);
          expect(m.pageOverflowX).toBeLessThanOrEqual(0);
          expect(m.rootOverflowX).toBeLessThanOrEqual(0);
          expect(m.mainOverflowX).toBeLessThanOrEqual(0);
          // Never both: the window and the host's content area scrolling at once is the double scrollbar.
          expect(m.pageScrolls && m.mainScrolls, JSON.stringify(m)).toBe(false);
          // The app fills the host's content area: the window's height in the shell, the frame's in a fixed host (desktop widths:
          // below 44rem the shell stacks its own rail above the app).
          if (size.width > 704) expect(m.rootHeight).toBeGreaterThanOrEqual((host.fixed ?? m.viewport.h) - 1);
        });
      }
    }
  }

  for (const host of HOSTS) {
    for (const [label, size] of [
      ["desktop (1280 px)", DESKTOP],
      ["phone (390 px)", PHONE],
    ] as const) {
      test(`Emails with 60 messages at ${label} in ${host.name}: the rail and the top bar stay in view after scrolling 1500 px`, async ({ page }) => {
        await openHost(page, sixtyMessages(), { at: "/emails", size, fixed: host.fixed });
        await expect(h1(page, "Emails")).toBeVisible();
        await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
        await expect(root(page).getByRole("button", { name: /^Message number 100/ }).or(root(page).getByText("Message number 100").first())).toBeVisible();
        const header = root(page).locator("header").first();
        const nav = root(page).getByRole("navigation", { name: "Main" });

        // Scroll whatever the host scrolls by 1500 px, and say how far it really went (the page must be tall enough to prove anything).
        const scrolled = await page.evaluate(async () => {
          const main = document.getElementById("main")!;
          const scroller = main.scrollHeight > main.clientHeight + 1 ? main : null;
          if (scroller) scroller.scrollTop = 1500;
          else window.scrollTo(0, 1500);
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return scroller ? scroller.scrollTop : window.scrollY;
        });
        expect(scrolled, "the page is tall enough to scroll far").toBeGreaterThan(900);

        // The top of what scrolls: the window's top, or the host's content area's top.
        const frameTop = await page.evaluate(() => (document.getElementById("main")!.scrollHeight > document.getElementById("main")!.clientHeight + 1 ? document.getElementById("main")!.getBoundingClientRect().top : 0));
        const headerTop = (await header.boundingBox())!.y;
        expect(Math.abs(headerTop - frameTop), "the top bar sticks to the top").toBeLessThanOrEqual(1);
        await expect(header).toBeInViewport({ ratio: 1 });
        if (size.width >= 1024) {
          await expect(nav).toBeInViewport({ ratio: 1 });
          expect((await nav.boundingBox())!.y).toBeGreaterThanOrEqual(frameTop - 1);
        } else {
          // The phone: no rail, the same links are the drawer, opened from the top bar that is still there.
          await root(page).getByRole("button", { name: "Open navigation" }).click();
          const drawer = root(page).getByRole("dialog", { name: "Navigation" });
          await expect(drawer).toBeInViewport({ ratio: 0.99 });
          await expect(drawer.getByRole("link", { name: "Emails" })).toBeInViewport();
          await page.keyboard.press("Escape");
          await expect(drawer).toHaveCount(0);
        }
        const m = await measure(page);
        expect(m.pageOverflowX).toBeLessThanOrEqual(0);
        expect(m.pageScrolls && m.mainScrolls, JSON.stringify(m)).toBe(false);
      });
    }
  }

  test("a fixed-height host: the app grows to fill the frame and its content scrolls the frame, not the page", async ({ page }) => {
    await openHost(page, sixtyMessages(), { at: "/emails", fixed: 420 });
    await expect(h1(page, "Emails")).toBeVisible();
    await expect(root(page).locator('[aria-busy="true"]')).toHaveCount(0);
    const m = await measure(page);
    expect(m.rootHeight).toBeGreaterThanOrEqual(420);
    expect(m.mainScrolls).toBe(true);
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
