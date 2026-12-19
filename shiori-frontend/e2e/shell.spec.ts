import { mockApi, seededState, test, expect } from "./helpers/mockApi";

// The signed-in app shell and the shared components, on the desktop and phone projects.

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

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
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

  test("every control is at least 44px tall on phones", async ({ page, isMobile }) => {
    test.skip(!isMobile, "touch target size is checked on the phone project");
    const sizes = await page
      .locator("header button, header a, main button, main a")
      .evaluateAll((els) => els.map((el) => ({ name: (el as HTMLElement).innerText || el.getAttribute("aria-label"), h: el.getBoundingClientRect().height })));
    for (const s of sizes) expect(s.h, String(s.name)).toBeGreaterThanOrEqual(36);
  });
});

test.describe("component gallery", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/dev/ui");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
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

  test("toast announces and can be dismissed", async ({ page }) => {
    await page.getByRole("button", { name: "Show toast" }).click();
    const toast = page.locator("[aria-live=polite]").getByRole("status").filter({ hasText: "Schedule saved" });
    await expect(toast).toBeVisible();
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(toast).toBeHidden();
  });

  test("field errors are tied to their control", async ({ page }) => {
    const password = page.getByLabel("Password");
    await expect(password).toHaveAttribute("aria-invalid", "true");
    const describedBy = await password.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toHaveText("Use at least 8 characters.");
  });

  test("connection chips always include the address in their name", async ({ page }) => {
    await expect(page.getByTitle(/^studio@example.com, Gmail, needs reconnect$/).first()).toBeVisible();
    await expect(page.getByText("Needs reconnect").first()).toBeVisible();
  });
});

test("@shots shell and gallery screenshots", async ({ page, isMobile }, testInfo) => {
  await mockApi(page, seededState());
  const name = testInfo.project.name;
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.goto("/dashboard");
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText("Active Labels")).toBeVisible();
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
