import type { Page } from "@playwright/test";
import { emptyState, mockApi, seededState, test, expect, type MockState } from "./helpers/mockApi";
import { threeMailboxes } from "./helpers/inboxData";
import { settle } from "./helpers/settle";

// The motion rules of DESIGN.md, checked on the real screens in real Chrome:
//  - normal motion: every transition and animation is 120-220 ms (the two looping state indicators, the spinner and the
//    skeleton, excepted), one easing, only colour, opacity and transform, never `all`, never layout;
//  - reduced motion: nothing runs longer than 0.01 ms on any screen.
// Both walk the same tour (sign-in, register, dashboard, messages with drawer and process modal, loading skeleton,
// labels with a dialog, settings with a schedule and the remove dialog, the gallery with toasts, and on phones the
// navigation drawer), scanning every element's computed style at each stop.

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

interface Finding {
  where: string;
  what: string;
}

/** Scans every element (and its ::before and ::after) of the page and returns what breaks the rules for `mode`. */
const scan = (page: Page, where: string, mode: "normal" | "reduced"): Promise<Finding[]> =>
  page.evaluate(
    ([label, kind, ease]) => {
      const seconds = (v: string) => (v.endsWith("ms") ? parseFloat(v) / 1000 : parseFloat(v));
      const list = (v: string) => v.split(/,(?![^(]*\))/).map((x) => x.trim());
      // Properties a transition may touch: colour, opacity and transform. Anything else (width, height, margin, top,
      // padding, font-size, grid, flex ...) moves layout, and `all` could pick any of them up.
      const OK_PROPERTY = /^(color|background-color|border-color|border-top-color|border-right-color|border-bottom-color|border-left-color|outline-color|text-decoration-color|fill|stroke|opacity|transform|translate|scale|rotate)$/;
      // Tailwind's `transition-colors` also lists its gradient variables; there is no gradient anywhere, so they never change.
      const TAILWIND_INERT = /^--tw-gradient-(from|via|to)$/;
      const LOOPS = new Set(["spin", "shiori-pulse"]);
      const found: Array<{ where: string; what: string }> = [];
      const describe = (el: Element, pseudo: string) =>
        `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className ? `.${el.className.split(/\s+/)[0]}` : ""}${pseudo}`;

      for (const el of document.querySelectorAll("*")) {
        for (const pseudo of ["", "::before", "::after"]) {
          const s = getComputedStyle(el, pseudo || null);
          if (pseudo && s.content === "none") continue;
          const at = describe(el, pseudo);
          const props = list(s.transitionProperty);
          const durs = list(s.transitionDuration).map(seconds);
          const fns = list(s.transitionTimingFunction);
          props.forEach((prop, i) => {
            const dur = durs[i % durs.length];
            if (kind === "reduced") {
              if (dur > 0.00001) found.push({ where: label, what: `${at} transition ${prop} ${dur}s` });
              return;
            }
            if (dur === 0) return;
            if (dur < 0.12 || dur > 0.22) found.push({ where: label, what: `${at} transition ${prop} lasts ${dur}s (want 0.12-0.22)` });
            if (!OK_PROPERTY.test(prop) && !TAILWIND_INERT.test(prop)) found.push({ where: label, what: `${at} transitions ${prop} (only colour, opacity, transform)` });
            if (fns[i % fns.length] !== ease) found.push({ where: label, what: `${at} transition easing ${fns[i % fns.length]}` });
          });

          const names = list(s.animationName);
          const adurs = list(s.animationDuration).map(seconds);
          const counts = list(s.animationIterationCount);
          names.forEach((name, i) => {
            if (name === "none") return;
            const dur = adurs[i % adurs.length];
            const count = counts[i % counts.length];
            if (kind === "reduced") {
              if (dur > 0.00001 || count === "infinite") found.push({ where: label, what: `${at} animation ${name} ${dur}s ${count}` });
              return;
            }
            if (LOOPS.has(name)) return; // a state indicator, covered by the reduced-motion pass
            if (dur < 0.12 || dur > 0.22) found.push({ where: label, what: `${at} animation ${name} lasts ${dur}s (want 0.12-0.22)` });
            if (count !== "1") found.push({ where: label, what: `${at} animation ${name} repeats ${count}` });
          });
        }
      }

      // Whatever is running right now, as the browser reports it.
      for (const a of document.getAnimations()) {
        const timing = a.effect?.getComputedTiming();
        const target = (a.effect as KeyframeEffect | null)?.target;
        const name = target ? describe(target, "") : "?";
        if (kind === "reduced") {
          if (timing && (Number(timing.duration) > 0.01 || timing.iterations === Infinity))
            found.push({ where: label, what: `running animation on ${name}: ${timing.duration}ms x ${timing.iterations}` });
        }
      }

      // @keyframes may only move opacity and transform.
      if (kind === "normal") {
        for (const sheet of document.styleSheets) {
          let rules: CSSRuleList;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          const walk = (list: CSSRuleList) => {
            for (const rule of list) {
              if (rule instanceof CSSKeyframesRule && rule.name.startsWith("shiori-")) {
                for (const frame of rule.cssRules as unknown as CSSKeyframeRule[]) {
                  for (const prop of frame.style as unknown as string[]) {
                    if (!/^(opacity|transform)$/.test(prop)) found.push({ where: label, what: `@keyframes ${rule.name} animates ${prop}` });
                  }
                }
              } else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
            }
          };
          walk(rules);
        }
      }
      return [...new Map(found.map((f) => [f.what, f])).values()];
    },
    [where, mode, EASE] as const,
  );

type Part = "messages" | "labels and settings" | "gallery";

/** The screens, each reached by real navigation and clicks, with a stop (`check`) at every distinct state. */
const tour = async (page: Page, isMobile: boolean, mode: "normal" | "reduced", part: Part) => {
  const found: Finding[] = [];
  const check = async (where: string) => {
    await settle(page);
    found.push(...(await scan(page, where, mode)));
  };
  const dialog = page.getByRole("dialog");

  // signed-in screens
  await mockApi(page, threeMailboxes());
  if (part === "messages") {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await check("dashboard");

    await page.goto("/emails");
    await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true })).toBeVisible();
    await check("emails list");
    await page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
    await expect(dialog).toBeVisible();
    await check("message drawer");
    // the Reply section: writing (only the spinner moves), the suggestion, the replace question, the leave question, the saved draft
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/email/*/ext1/suggest-reply", async (route) => {
      await gate;
      await route.fallback();
    });
    await dialog.getByRole("button", { name: "Suggest reply" }).click();
    await expect(dialog.getByRole("button", { name: "Writing a reply" })).toBeVisible();
    await check("message drawer, reply loading");
    release();
    await expect(dialog.getByRole("textbox", { name: /^Suggested reply/ })).toBeVisible();
    await check("message drawer, reply ready");
    await dialog.getByRole("textbox", { name: /^Suggested reply/ }).fill("My own words");
    await dialog.getByRole("button", { name: "Suggest again" }).click();
    await expect(dialog.getByText("Replace your edits with a new suggestion?")).toBeVisible();
    await check("message drawer, replace question");
    await dialog.getByRole("button", { name: "Keep my edits" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog.getByText("Discard your edits?")).toBeVisible();
    await check("message drawer, discard question");
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await dialog.getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog.getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await check("message drawer, draft saved");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    await expect(dialog).toBeVisible();
    await check("process modal");
    await dialog.getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog.getByRole("progressbar").first()).toBeVisible();
    await check("process modal running");
    await page.keyboard.press("Escape");
  }

  if (part === "labels and settings") {
    await page.goto("/labels");
    await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
    await check("labels");
    await page.getByRole("button", { name: /^(Create|New|Add) label|^Create label/ }).first().click();
    await expect(dialog).toBeVisible();
    await check("label dialog");
    await page.keyboard.press("Escape");

    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await page.getByRole("button", { name: /^Schedule/ }).first().click();
    await check("settings with schedule");
    await page.getByRole("button", { name: /^Remove/ }).first().click();
    await expect(dialog).toBeVisible();
    await check("remove dialog");
    await page.keyboard.press("Escape");

  }

  if (part === "gallery") {
    await page.goto("/dev/ui");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
    await check("gallery");
    // one toast: on a phone it floats over the bottom of the page and would cover the next button (it is meant to; Dismiss closes it)
    await page.getByRole("button", { name: "Show error toast" }).click();
    await expect(page.getByText("Could not save the schedule")).toBeVisible();
    await check("toasts");
    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
      await check("navigation drawer");
  }
  }
  return found;
};

for (const mode of ["normal", "reduced"] as const) {
  test.describe(`${mode} motion`, () => {
    test.beforeEach(async ({ page }) => {
      if (mode === "reduced") await page.emulateMedia({ reducedMotion: "reduce" });
    });

    for (const part of ["messages", "labels and settings", "gallery"] as const) {
      test(`${part} follow the motion rules`, async ({ page, isMobile }) => {
        test.slow();
        expect(await tour(page, isMobile, mode, part)).toEqual([]);
      });
    }

    test("signed-out screens follow the motion rules", async ({ page, expectResponse }) => {
      test.slow(); // several pages and a scan after each
      expectResponse("POST /auth/login 401");
      expectResponse("POST /auth/login 403");
      const found: Finding[] = [];
      const check = async (where: string) => {
        await settle(page);
        found.push(...(await scan(page, where, mode)));
      };
      const state: MockState = emptyState();
      state.accounts.push({ id: "u1", email: "asha@example.com", password: "correct horse battery", displayName: "Asha", verified: false, plan: "free" });
      await mockApi(page, state);
      await page.goto("/auth/login?verified=1");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await check("sign in with the verified banner");
      await page.getByLabel("Email").fill("asha@example.com");
      await page.getByLabel("Password", { exact: true }).fill("not the password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await check("sign in, wrong password");
      await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
      await check("check your email");
      await page.goto("/auth/register");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await check("register");
      expect(found).toEqual([]);
    });

    test("loading skeletons and the spinner follow the motion rules", async ({ page }) => {
      await mockApi(page, seededState());
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/email/list**", async (route) => {
        await gate;
        await route.fallback();
      });
      await page.goto("/emails");
      await expect(page.locator(".skeleton").first()).toBeVisible();
      await settle(page);
      const found = await scan(page, "loading", mode);
      if (mode === "reduced") {
        // the skeleton is a still tint and nothing is left running
        const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity).length);
        expect(running).toBe(0);
      }
      release();
      await expect(page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true })).toBeVisible();
      expect(found).toEqual([]);
    });
  });
}

// Positive controls: the scanner must see what it is there to forbid.
test("the scanner flags a long, layout-moving transition and a long animation", async ({ page }) => {
  await mockApi(page);
  await page.goto("/auth/login");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.addStyleTag({
    content: `button{transition:width 400ms ease} a{transition:all 160ms ease} h1{animation:shiori-fade 500ms 3}`,
  });
  const found = (await scan(page, "control", "normal")).map((f) => f.what).join("\n");
  expect(found).toMatch(/button.* transitions width/);
  expect(found).toMatch(/button.* lasts 0\.4s/);
  expect(found).toMatch(/a.* transitions all/);
  expect(found).toMatch(/h1.* animation shiori-fade lasts 0\.5s/);
  expect(found).toMatch(/h1.* repeats 3/);
});

test("the reduced-motion scanner flags a transition that is still running at full length", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockApi(page);
  await page.goto("/auth/login");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.addStyleTag({ content: `button{transition:opacity 200ms !important}` });
  expect((await scan(page, "control", "reduced")).map((f) => f.what).join("\n")).toMatch(/button.* transition opacity 0\.2s/);
});
