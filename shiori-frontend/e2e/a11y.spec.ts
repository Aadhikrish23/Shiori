import type { Page } from "@playwright/test";
import { emptyState, mockApi, test, expect } from "./helpers/mockApi";
import { threeMailboxes } from "./helpers/inboxData";
import { settle } from "./helpers/settle";

// Accessibility floor of DESIGN.md on the real screens, in the light and the dark theme: text contrast AA (4.5:1, or 3:1
// for large text), one h1 per page, a visible focus ring on every Tab stop. Touch sizes live in shell.spec / inbox.spec.

interface Low {
  where: string;
  what: string;
}

/**
 * Contrast of every piece of visible text against the colour it really sits on: the element's colour (with its own and
 * its ancestors' opacity) over the stack of translucent backgrounds up to the first opaque one. Disabled controls are
 * exempt (WCAG 1.4.3), as is the message frame (someone else's document, a separate page).
 */
const lowContrast = (page: Page, where: string): Promise<Low[]> =>
  page.evaluate((label) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    type RGBA = [number, number, number, number];
    const parse = (css: string): RGBA => {
      ctx.fillStyle = "#000";
      ctx.fillStyle = css; // the browser normalises any CSS colour (rgb, color(srgb ...), color-mix results) to #rrggbb or rgba()
      const v = ctx.fillStyle;
      if (v.startsWith("#")) return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1];
      const c = v.match(/^color\(srgb ([^)]+)\)$/); // a colour the canvas keeps in a wider form: channels are 0..1
      if (c) {
        const [r, g, b, a = "1"] = c[1].replace("/", " ").split(/\s+/).filter(Boolean);
        return [Number(r) * 255, Number(g) * 255, Number(b) * 255, Number(a)];
      }
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (!m) throw new Error(`cannot read the colour ${css} (${v})`);
      const [r, g, b, a = "1"] = m[1].split(",").map((x) => x.trim());
      return [Number(r), Number(g), Number(b), Number(a)];
    };
    const over = (top: RGBA, under: RGBA): RGBA => {
      const a = top[3] + under[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const mix = (i: number) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
      return [mix(0), mix(1), mix(2), a];
    };
    const lum = ([r, g, b]: RGBA) => {
      const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: RGBA, b: RGBA) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };

    const low: Array<{ where: string; what: string }> = [];
    const seen = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? "").trim();
      const el = node.parentElement;
      if (!text || !el) continue;
      if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(el.tagName)) continue;
      const rect = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (rect.width <= 2 || rect.height <= 2 || s.visibility === "hidden" || s.display === "none") continue;
      if (el.closest(".sr-only, [inert], [aria-hidden=true]") && !el.closest("[role=dialog]")) continue;
      if (el.closest(":disabled, [aria-disabled=true]")) continue;

      let opacity = 1;
      const stack: RGBA[] = [];
      for (let up: Element | null = el; up; up = up.parentElement) {
        const us = getComputedStyle(up);
        opacity *= Number(us.opacity);
        const bg = parse(us.backgroundColor);
        if (bg[3] > 0) stack.push(bg);
        if (bg[3] === 1) break;
      }
      let base: RGBA = [255, 255, 255, 1];
      for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
      let fg = parse(s.color);
      fg = over([fg[0], fg[1], fg[2], fg[3] * opacity], base);
      const px = parseFloat(s.fontSize);
      const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
      const need = large ? 3 : 4.5;
      const r = ratio(fg, base);
      if (r < need) {
        const key = `${el.tagName}.${el.className}|${s.color}|${base.join(",")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        low.push({ where: label, what: `${r.toFixed(2)}:1 (need ${need}) "${text.slice(0, 40)}" in <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 60)}"> ${s.color} on ${base.map((n) => Math.round(n)).join(",")}` });
      }
    }
    return low;
  }, where);

/** Tab through the page: every stop must show a ring of at least 2 px, and focus must never be lost to <body> mid-page. */
const focusRings = async (page: Page, where: string, stops = 45): Promise<Low[]> => {
  const bad: Low[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const label = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("name") || el.id || el.tagName).trim().slice(0, 30);
      return { label: `${el.tagName.toLowerCase()} "${label}"`, style: s.outlineStyle, width: parseFloat(s.outlineWidth), visible: r.width > 2 && r.height > 2 && s.visibility !== "hidden", boxShadow: s.boxShadow };
    });
    if (!stop) break; // the cycle left the page (browser chrome): every stop was seen
    if (stop.visible && (stop.style === "none" || stop.width < 2) && stop.boxShadow === "none") bad.push({ where, what: `${stop.label} shows no focus ring` });
  }
  return bad;
};

const h1Count = (page: Page) => page.getByRole("heading", { level: 1 }).count();

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      // the message frame is sandboxed and has no localStorage: the init script runs there too
      await page.addInitScript((t) => {
        try {
          localStorage.setItem("theme", t);
        } catch {
          /* sandboxed frame */
        }
      }, theme);
    });

    test("signed-out screens: contrast, one h1, focus rings", async ({ page, expectResponse }) => {
      test.slow();
      expectResponse("POST /auth/login 401");
      const found: Low[] = [];
      const visit = async (where: string) => {
        await settle(page);
        expect(await h1Count(page), `${where}: exactly one h1`).toBe(1);
        found.push(...(await lowContrast(page, where)), ...(await focusRings(page, where, 20)));
      };
      await mockApi(page, emptyState());
      await page.goto("/auth/login?verified=0");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await visit("sign in (link not valid)");
      await page.getByLabel("Email").fill("nobody@example.com");
      await page.getByLabel("Password", { exact: true }).fill("not the password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await visit("sign in (error)");
      await page.goto("/auth/register");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await visit("register");
      expect(found).toEqual([]);
    });

    test("signed-in screens: contrast, one h1, focus rings", async ({ page, expectResponse }) => {
      expectResponse("POST /email/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/ext1/suggest-reply 503");
      expectResponse("POST /email/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/ext1/suggest-reply 429");
      test.setTimeout(240_000); // every signed-in screen, dialogs and drawers included, scanned twice: 2 minutes on a busy machine
      const found: Low[] = [];
      const dialog = page.getByRole("dialog");
      const visit = async (where: string, rings = true) => {
        await settle(page);
        found.push(...(await lowContrast(page, where)));
        if (rings) found.push(...(await focusRings(page, where)));
      };
      const { state } = await mockApi(page, threeMailboxes());
      await page.goto("/dashboard");
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      expect(await h1Count(page)).toBe(1);
      await visit("dashboard");

      await page.goto("/emails");
      await expect(page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true })).toBeVisible();
      expect(await h1Count(page)).toBe(1);
      await visit("emails");
      await page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
      await expect(dialog).toBeVisible();
      await visit("message drawer");
      // the Reply section in its states: a suggestion with a placeholder hint, the saved draft, and a failure
      await dialog.getByRole("button", { name: "Suggest reply" }).click();
      await expect(dialog.getByRole("textbox", { name: /^Suggested reply/ })).toBeVisible();
      await expect(dialog.getByText("Suggested reply (edit it before you use it)")).toBeVisible(); // the label is on screen, not only in the name
      await visit("message drawer, reply ready");
      await dialog.getByRole("button", { name: "Save as draft in Gmail" }).click();
      await expect(dialog.getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
      await visit("message drawer, draft saved");
      expect(await h1Count(page)).toBe(1);
      // the rest of the notices: edits that differ from the saved draft, the confirm row, the leave question, a danger
      // notice (assistant down) and a warn notice (too many requests)
      const suggestPath = "POST /email/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/ext1/suggest-reply";
      await dialog.getByRole("textbox", { name: /^Suggested reply/ }).fill("My own edit of the reply");
      await expect(dialog.getByText("The saved draft differs from the text above.")).toBeVisible();
      await visit("message drawer, edited after saving");
      await dialog.getByRole("button", { name: "Suggest again" }).click();
      await expect(dialog.getByText("Replace your edits with a new suggestion?")).toBeVisible();
      await visit("message drawer, replace question");
      await dialog.getByRole("button", { name: "Keep my edits" }).click();
      await page.keyboard.press("Escape");
      await expect(dialog.getByText("Discard your edits?")).toBeVisible();
      await visit("message drawer, discard question");
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      state.forced[suggestPath] = { status: 503, body: { message: "down", code: "ai_unavailable" } };
      await dialog.getByRole("button", { name: "Suggest again" }).click();
      await dialog.getByRole("button", { name: "Replace" }).click();
      await expect(dialog.getByRole("alert").filter({ hasText: "not available" })).toBeVisible();
      await visit("message drawer, assistant down");
      state.forced[suggestPath] = { status: 429, body: { message: "slow down", code: "rate_limited" } };
      await dialog.getByRole("button", { name: "Try again" }).click();
      await expect(dialog.getByRole("alert").filter({ hasText: "many replies" })).toBeVisible();
      await visit("message drawer, rate limited");
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "Discard" }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "Process mailboxes" }).click();
      await expect(dialog).toBeVisible();
      await visit("process modal");
      await dialog.getByRole("button", { name: "Process all mailboxes" }).click();
      await expect(dialog.getByRole("progressbar").first()).toBeVisible();
      await visit("process modal running");
      await page.keyboard.press("Escape");

      await page.goto("/labels");
      await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
      expect(await h1Count(page)).toBe(1);
      await visit("labels");
      await page.getByRole("button", { name: /^Create label|^New label|^Add label/ }).first().click();
      await expect(dialog).toBeVisible();
      await visit("label dialog");
      await page.keyboard.press("Escape");

      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
      expect(await h1Count(page)).toBe(1);
      await page.getByRole("button", { name: /^Schedule/ }).first().click();
      await visit("settings");
      await page.getByRole("button", { name: /^Remove/ }).first().click();
      await expect(dialog).toBeVisible();
      await visit("remove dialog");
      await page.keyboard.press("Escape");

      await page.goto("/dev/ui");
      await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
      await page.getByRole("button", { name: "Show toast" }).click();
      await visit("gallery", false);
      expect(found).toEqual([]);
    });
  });
}

// Positive controls: the checks must catch what they exist for.
test("the contrast check flags pale text, and the focus check flags a removed ring", async ({ page }) => {
  await mockApi(page, emptyState());
  await page.goto("/auth/login");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await lowContrast(page, "control")).toEqual([]);
  await page.addStyleTag({ content: `h1{color:#c9ccd3} a,button,input{outline:none !important}` });
  const low = await lowContrast(page, "control");
  expect(low.some((l) => l.what.includes("<h1"))).toBe(true);
  expect((await focusRings(page, "control", 12)).length).toBeGreaterThan(0);
});
