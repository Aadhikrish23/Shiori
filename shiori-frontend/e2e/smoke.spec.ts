import { mockApi, test, expect } from "./helpers/mockApi";

// Smoke test of the signed-out entry page: it renders, is quiet, fits the phone, is keyboard reachable and themeable.

test.describe("login page", () => {
  // The theme test must not depend on the runner's system theme.
  test.use({ colorScheme: "light" });

  test.beforeEach(async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
  });

  test("shows a visible h1 and no console errors", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
  });

  test("has no horizontal overflow", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("tab reaches the first control with a visible focus ring", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    const first = page.locator(":focus");
    await expect(first).toBeVisible();
    // The first stop is the skip link; it must show a ring (outline) when focused.
    const ring = await first.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(ring.style).not.toBe("none");
    expect(ring.width).toBeGreaterThanOrEqual(2);
    // A second tab lands on a real control that also shows the ring.
    await page.keyboard.press("Tab");
    const second = page.locator(":focus");
    await expect(second).toBeVisible();
    const ring2 = await second.evaluate((el) => {
      const s = getComputedStyle(el);
      return { tag: el.tagName, style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(["BUTTON", "A", "INPUT"]).toContain(ring2.tag);
    expect(ring2.style).not.toBe("none");
    expect(ring2.width).toBeGreaterThanOrEqual(2);
  });

  test("theme toggle switches the html class and persists across reload", async ({ page }) => {
    const html = page.locator("html");
    await expect(html).toHaveClass(/light/);
    await page.getByRole("button", { name: /switch to dark theme/i }).click();
    await expect(html).toHaveClass(/dark/);
    await page.reload();
    await expect(html).toHaveClass(/dark/);
    await page.getByRole("button", { name: /switch to light theme/i }).click();
    await expect(html).toHaveClass(/light/);
  });
});

test.describe("system theme", () => {
  test.use({ colorScheme: "dark" });

  test("follows a dark system theme when nothing is saved", async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("button", { name: /switch to light theme/i })).toBeVisible();
  });
});

test("@shots login page screenshots", async ({ page }, testInfo) => {
  test.slow(); // several pages and screenshots in one test
  await mockApi(page);
  await page.goto("/auth/login");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/login-light-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: /switch to dark theme/i }).click();
  await page.screenshot({ path: `e2e/screenshots/login-dark-${testInfo.project.name}.png` });
});
