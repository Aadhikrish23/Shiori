import { mockApi, seededState, test, expect } from "./helpers/mockApi";

// The signed-in app shell and the shared components, on the desktop and phone projects.

const noOverflow = async (page: import("@playwright/test").Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * Visible interactive controls whose box is shorter than 44 px (the skip link is 1 px until focused and is skipped).
 * Checkboxes and radios are not measured themselves: their 44 px label is the target.
 */
const shortControls = (page: import("@playwright/test").Page) =>
  page
    .locator('button, a[href], input:not([type="checkbox"]):not([type="radio"]), select, textarea, [role="button"]')
    .evaluateAll((els) =>
      els
        .map((el) => ({ el: el as HTMLElement, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 2 && r.height > 2 && getComputedStyle(els[0].ownerDocument.body).display !== "none")
        .filter(({ r }) => r.height < 43.5)
        .map(({ el, r }) => `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute("aria-label") || el.id).trim().slice(0, 30)}" ${Math.round(r.height)}px`),
    );

test.describe("app shell", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    await expect(page.getByRole("main")).toBeVisible();
  });

  test("has landmarks, a skip link that moves focus to main, and no horizontal overflow", async ({ page }) => {
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("navigation is a rail on desktop and a drawer on phones", async ({ page, isMobile }) => {
    const nav = page.getByRole("navigation", { name: "Main" });
    if (!isMobile) {
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("button", { name: "Open navigation" })).toBeHidden();
      return;
    }
    await expect(nav).toBeHidden();
    const open = page.getByRole("button", { name: "Open navigation" });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Navigation" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Dashboard" })).toBeVisible();
    // Focus is trapped: tabbing many times never leaves the drawer.
    for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("drawer: Shift+Tab from the panel itself wraps to the last link, and the page behind is inert", async ({ page, isMobile }) => {
    test.skip(!isMobile, "the drawer only exists on phones");
    await page.getByRole("button", { name: "Open navigation" }).click();
    const dialog = page.getByRole("dialog", { name: "Navigation" });
    await expect(dialog).toBeVisible();
    await expect(page.locator("#root")).toHaveAttribute("inert", "");
    await dialog.click({ position: { x: 150, y: 600 } }); // empty panel space: focus lands on the panel
    await expect(dialog).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("link", { name: "Settings" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
  });

  test("drawer closes when the viewport grows past 768 px", async ({ page, isMobile }) => {
    test.skip(!isMobile, "the drawer only exists on phones");
    await page.getByRole("button", { name: "Open navigation" }).click();
    const dialog = page.getByRole("dialog", { name: "Navigation" });
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(dialog).toBeHidden();
    await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });

  test("every control is at least 44px tall on phones", async ({ page, isMobile }) => {
    test.skip(!isMobile, "touch target size is checked on the phone project");
    expect(await shortControls(page)).toEqual([]);
  });
});

test.describe("component gallery", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/dev/ui");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
  });

  test("every control is at least 44px tall on phones", async ({ page, isMobile }) => {
    test.skip(!isMobile, "touch target size is checked on the phone project");
    expect(await shortControls(page)).toEqual([]);
  });

  test("dialog opens with focus inside, traps Tab, closes on Escape and returns focus", async ({ page }) => {
    const opener = page.getByRole("button", { name: "Open dialog" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Remove studio@example.com" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(dialog.getByRole("textbox")).toBeFocused();
    for (let i = 0; i < 9; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test("dialog: Shift+Tab from the panel itself wraps to the last control, Tab on the last wraps to the first", async ({ page }) => {
    await page.getByRole("button", { name: "Open dialog" }).click();
    const dialog = page.getByRole("dialog", { name: "Remove studio@example.com" });
    await dialog.click({ position: { x: 4, y: 4 } }); // padding of the panel: focus lands on the panel
    await expect(dialog).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Remove mailbox" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  });

  test("while a dialog is open the page behind is inert and cannot take focus", async ({ page }) => {
    const root = page.locator("#root");
    await page.getByRole("button", { name: "Open dialog" }).click();
    await expect(root).toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    // Programmatic focus on a background control does nothing while inert.
    await page.evaluate(() => (document.querySelector("#root button") as HTMLElement).focus());
    expect(await page.evaluate(() => !!document.activeElement?.closest("#root"))).toBe(false);
    await page.keyboard.press("Escape");
    await expect(root).not.toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });

  test("stacked dialogs: Escape closes only the top one, overflow and inert are restored once, at the end", async ({ page }) => {
    await page.getByRole("button", { name: "Open dialog" }).click();
    await page.getByRole("button", { name: "Review what is deleted" }).click();
    const top = page.getByRole("dialog", { name: "What is deleted" });
    const first = page.getByRole("dialog", { name: "Remove studio@example.com" });
    await expect(top).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(top).toBeHidden();
    await expect(first).toBeVisible();
    await expect(page.locator("#root")).toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    await expect(page.getByRole("button", { name: "Review what is deleted" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(first).toBeHidden();
    await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });

  test("toast announces and can be dismissed", async ({ page }) => {
    await page.getByRole("button", { name: "Show toast" }).click();
    const region = page.locator("[aria-live=polite]");
    const toast = region.getByText("Schedule saved");
    await expect(toast).toBeVisible();
    await region.getByRole("button", { name: "Dismiss" }).click();
    await expect(toast).toBeHidden();
  });

  test("a danger toast is announced by one alert region, not an alert nested in a polite region", async ({ page }) => {
    await page.getByRole("button", { name: "Show error toast" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "Could not save the schedule" });
    await expect(alert).toBeVisible();
    expect(await page.locator("[aria-live=polite] [role=alert]").count()).toBe(0);
    expect(await alert.locator("[role=alert], [role=status]").count()).toBe(0);
  });

  test("toast auto-dismiss pauses on hover", async ({ page }) => {
    await page.clock.install();
    await page.goto("/dev/ui");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
    await page.getByRole("button", { name: "Show toast" }).click();
    const toast = page.locator("[aria-live=polite]").getByText("Schedule saved");
    await expect(toast).toBeVisible();
    await toast.hover();
    await page.clock.fastForward(8000);
    await expect(toast).toBeVisible();
    await page.mouse.move(5, 5);
    await page.clock.fastForward(8000);
    await expect(toast).toBeHidden();
  });

  test("field errors are tied to their control", async ({ page }) => {
    const password = page.getByLabel("Password");
    await expect(password).toHaveAttribute("aria-invalid", "true");
    const describedBy = await password.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toHaveText("Use at least 8 characters.");
  });

  test("connection chips expose the address as their accessible name", async ({ page }) => {
    // compact chips are role=img with the address in the name
    await expect(page.getByRole("img", { name: /studio@example\.com, Gmail, needs reconnect/ })).toBeVisible();
    await expect(page.getByRole("img", { name: /^asha@example\.com, Gmail$/ })).toBeVisible();
    // full chips show the address and the reconnect words as text
    await expect(page.getByText("Needs reconnect").first()).toBeVisible();
  });

  test("a loading button keeps a clean accessible name and a readable label", async ({ page }) => {
    const loading = page.getByRole("button", { name: "Processing" });
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await expect(loading.getByRole("status")).toHaveCount(0);
    const opacity = await loading.evaluate((el) => getComputedStyle(el).opacity);
    expect(Number(opacity)).toBe(1);
  });

  test("reduced motion stops the skeleton and the spinner", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const durations = await page.evaluate(() =>
      ["#loading-card .skeleton", "#loading-card svg.animate-spin"].map((sel) => {
        const el = document.querySelector(sel)!;
        const s = getComputedStyle(el);
        return { sel, name: s.animationName, duration: parseFloat(s.animationDuration) };
      }),
    );
    for (const d of durations) expect(d.name === "none" || d.duration <= 0.001, JSON.stringify(d)).toBe(true);
  });
});

test("@shots shell and gallery screenshots", async ({ page, isMobile }, testInfo) => {
  await mockApi(page, seededState());
  const name = testInfo.project.name;
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.goto("/dashboard");
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText("Labels in use")).toBeVisible();
    await page.screenshot({ path: `e2e/screenshots/dashboard-${theme}-${name}.png` });
    await page.goto("/dev/ui");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
    await page.screenshot({ path: `e2e/screenshots/gallery-${theme}-${name}.png`, fullPage: true });
    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
      await page.waitForTimeout(400); // let the drawer finish sliding in
      await page.screenshot({ path: `e2e/screenshots/drawer-${theme}-${name}.png` });
    } else {
      await page.getByRole("button", { name: "Open dialog" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `e2e/screenshots/dialog-${theme}-${name}.png` });
    }
  }
});
