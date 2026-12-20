import type { Page } from "@playwright/test";
import { mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";
import { A, B, C, CONN_A, CONN_B, CONN_C, threeMailboxes } from "./helpers/inboxData";
import { settle } from "./helpers/settle";

// The dashboard: totals, waiting-to-be-processed, a per-mailbox breakdown and label counts. It follows the same
// mailbox filter (?connectionIds=) as the inbox. Shapes come from the backend (getDashboardStats, getEmailOverview).

const open = async (page: Page, state: MockState = threeMailboxes(), path = "/dashboard") => {
  const api = await mockApi(page, state);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  return api;
};

const figure = (page: Page, name: string) => page.locator("dt", { hasText: new RegExp(`^${name}$`) }).locator("xpath=following-sibling::dd[1]");
const table = (page: Page) => page.getByRole("table", { name: "Processed messages by mailbox" });
const tableRow = (page: Page, address: string) => table(page).getByRole("row").filter({ hasText: address });
const filter = (page: Page) => page.getByRole("group", { name: "Show messages from" });
/** Every GET of a path so far, decoded (the page also asks once per mailbox for the breakdown). */
const gets = (state: MockState, path: string) => state.urls.filter((u) => u.startsWith(`GET ${path}`)).map((u) => decodeURIComponent(u));

test.describe("dashboard", () => {
  test("one page title; totals over every mailbox by default", async ({ page }) => {
    const { state } = await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(figure(page, "Processed")).toHaveText("6");
    await expect(figure(page, "Waiting to be processed")).toHaveText("60"); // 20 per connected mailbox in the mock
    expect(gets(state, "/email/dashboard")).toContain("GET /email/dashboard"); // no connectionIds: all
    expect(gets(state, "/email/overview")).toEqual(["GET /email/overview"]);
  });

  test("the breakdown is a table with one row per mailbox, counts and chips", async ({ page }) => {
    await open(page);
    await expect(tableRow(page, A)).toContainText("2");
    await expect(tableRow(page, B)).toContainText("2");
    await expect(tableRow(page, C)).toContainText("2");
    await expect(table(page).getByRole("columnheader", { name: "Processed", exact: true })).toBeVisible();
    await expect(table(page).locator('[title*="@"]')).toHaveCount(3);
  });

  test("label counts are a plain bar list in the accent colour", async ({ page }) => {
    await open(page);
    const list = page.getByRole("list", { name: "Messages by label" });
    await expect(list.getByRole("listitem")).not.toHaveCount(0);
    await expect(list.getByText("Finance", { exact: true })).toBeVisible();
    const bars = list.getByTestId("label-bar").locator("> div");
    const accent = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.className = "bg-accent";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    expect(await bars.first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(accent);
    // no looping or pulsing motion anywhere on the page
    expect(await page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName).length)).toBe(0);
    await expect(page.locator(".animate-pulse")).toHaveCount(0);
  });

  test("it follows the mailbox filter: the URL, the totals, and the table", async ({ page }) => {
    const { state } = await open(page);
    await filter(page).getByRole("checkbox", { name: new RegExp(C) }).click();
    await expect(figure(page, "Processed")).toHaveText("2");
    await expect(figure(page, "Waiting to be processed")).toHaveText("20");
    expect(new URL(page.url()).searchParams.get("connectionIds")).toBe(CONN_C);
    expect(gets(state, "/email/dashboard")).toContain(`GET /email/dashboard?connectionIds=${CONN_C}`);
    expect(gets(state, "/email/overview")).toContain(`GET /email/overview?connectionIds=${CONN_C}`);
    await expect(table(page).getByRole("row").filter({ hasText: "@" })).toHaveCount(1);
    await expect(tableRow(page, C)).toBeVisible();
  });

  test("the filter in the URL survives a reload and is shared with the inbox", async ({ page }) => {
    await open(page, threeMailboxes(), `/dashboard?connectionIds=${CONN_A},${CONN_B}`);
    await expect(figure(page, "Processed")).toHaveText("4");
    await page.reload();
    await expect(figure(page, "Processed")).toHaveText("4");
    await expect(filter(page).getByRole("checkbox", { name: new RegExp(A) })).toBeChecked();
    await expect(filter(page).getByRole("checkbox", { name: new RegExp(C) })).not.toBeChecked();
  });

  test("an unknown id in the URL is ignored, not sent", async ({ page }) => {
    const { state } = await open(page, threeMailboxes(), "/dashboard?connectionIds=00000000-0000-4000-8000-000000000000");
    await expect(figure(page, "Processed")).toHaveText("6");
    expect(gets(state, "/email/overview")).toEqual(["GET /email/overview"]);
    expect(gets(state, "/email/dashboard").some((u) => u.includes("00000000"))).toBe(false);
  });

  test("a mailbox that needs a reconnect is not counted, and the page says so", async ({ page }) => {
    await open(page, seededState());
    await expect(page.getByText("Some mailboxes could not be counted")).toBeVisible();
    await expect(page.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(figure(page, "Waiting to be processed")).toHaveText("20"); // only the connected mailbox
  });

  test("no mailboxes at all: Connect your first mailbox", async ({ page }) => {
    await open(page, seededState({ connections: [], emails: [] }));
    await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "/settings");
  });

  test("mailboxes but nothing processed: a specific empty state", async ({ page }) => {
    await open(page, seededState({ emails: [] }));
    await expect(page.getByRole("heading", { name: "No messages processed yet" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to Emails" })).toHaveAttribute("href", "/emails");
  });

  test("the totals failing says so and offers to try again", async ({ page, expectResponse }) => {
    expectResponse("GET /email/dashboard 500");
    await mockApi(page, threeMailboxes());
    await page.route("**/api/email/dashboard**", (route) => route.fulfill({ status: 500, json: { error: "Internal Server Error" } }));
    await page.goto("/dashboard");
    await expect(page.getByRole("alert").filter({ hasText: "Could not load the totals" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Load totals again" })).toBeVisible();
  });

  test("no horizontal overflow at the viewport width", async ({ page }) => {
    await open(page);
    await expect(table(page)).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(0);
  });
});

test.describe("layout of the mailbox filter and the cards", () => {
  test("on a phone the mailbox pills are one column, not a staircase", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "one column is the phone layout");
    await open(page);
    const xs = await filter(page).getByRole("checkbox").evaluateAll((boxes) => boxes.map((b) => Math.round(b.getBoundingClientRect().x)));
    expect(xs).toHaveLength(4);
    expect(new Set(xs).size, "the checkboxes line up").toBe(1);
  });

  test("on a wide screen By mailbox and Labels are the same height", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-desktop", "side by side from 1024 px");
    await open(page);
    const heights = await Promise.all(
      ["By mailbox", "Labels"].map(async (name) => Math.round((await page.getByRole("region", { name }).boundingBox())!.height)),
    );
    expect(heights[0]).toBe(heights[1]);
  });
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`dashboard ${theme}`, async ({ page }, info) => {
      test.slow(); // several pages and screenshots in one test
      await page.addInitScript((t) => { if (window === window.top) localStorage.setItem("theme", t); }, theme);
      await open(page);
      await expect(figure(page, "Waiting to be processed")).toHaveText("60");
      await settle(page);
      await page.screenshot({ path: `e2e/screenshots/dashboard-${theme}-${info.project.name}.png`, fullPage: true });
    });
  }
});
