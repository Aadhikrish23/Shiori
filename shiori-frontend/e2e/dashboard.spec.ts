import type { Page } from "@playwright/test";
import { mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";
import { A, C, CONN_A, CONN_B, CONN_C, threeMailboxes } from "./helpers/inboxData";
import { settle } from "./helpers/settle";

// The dashboard: totals, waiting-to-be-processed, a per-mailbox breakdown and label counts. It follows the same
// mailbox filter (?connectionIds=) as the inbox. Shapes come from the backend (getDashboardStats, getEmailOverview).

const open = async (page: Page, state: MockState = threeMailboxes(), path = "/dashboard") => {
  const api = await mockApi(page, state);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  return api;
};

const needs = (page: Page) => page.getByRole("list", { name: "Needs you" });
const sorted = (page: Page) => page.getByRole("list", { name: "Messages by label" });
/** Every processed message is in exactly one label, so the counts under the bar add up to the total. */
const total = async (page: Page) => (await sorted(page).getByRole("listitem").allInnerTexts()).reduce((n, t) => n + Number.parseInt(t, 10), 0);
const filter = (page: Page) => page.getByRole("group", { name: "Show messages from" });
/** Every GET of a path so far, decoded (the page also asks once per mailbox for the breakdown). */
const gets = (state: MockState, path: string) => state.urls.filter((u) => u.startsWith(`GET ${path}`)).map((u) => decodeURIComponent(u));

test.describe("dashboard", () => {
  test("one page title; what needs you first, over every mailbox by default", async ({ page }) => {
    const state = threeMailboxes();
    const { state: s } = await open(page, state);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    const wanted = state.emails.filter((e) => e.action === "needs_action");
    await expect(page.getByText(`${wanted.length} messages need you`)).toBeVisible();
    await expect(needs(page).getByRole("listitem")).toHaveCount(wanted.length);
    await expect(page.getByText("60 new messages are waiting to be sorted.")).toBeVisible(); // 20 per mailbox in the mock
    await expect.poll(() => total(page)).toBe(6);
    expect(gets(s, "/email/overview")).toEqual(["GET /email/overview"]);
  });

  test("a message opens from the list", async ({ page }) => {
    const state = threeMailboxes();
    await open(page, state);
    const first = state.emails.find((e) => e.action === "needs_action")!;
    await needs(page).getByRole("button", { name: first.subject }).click();
    await expect(page.getByRole("dialog")).toContainText(first.subject);
  });

  test("noise still in the inbox is counted without what is archived already, and can be archived from here", async ({ page }) => {
    const state = threeMailboxes();
    state.emails[0].action = "noise";
    state.emails[1].action = "noise";
    state.emails[2].action = "noise";
    state.emails[2].isArchived = true;
    const noise = state.emails.filter((e) => e.action === "noise" && !e.isArchived).length;
    const { state: s } = await open(page, state);
    await expect(page.getByRole("heading", { name: `${noise} noise messages are still in your inbox` })).toBeVisible();
    await page.getByRole("button", { name: "Archive noise" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Archive/ }).click();
    await expect(page.getByRole("heading", { name: /still in your inbox/ })).toHaveCount(0);
    expect(s.calls).toContain("POST /email/archiveall");
  });

  test("it follows the mailbox filter: the URL, the lists and the counts", async ({ page }) => {
    const { state } = await open(page);
    await filter(page).getByRole("checkbox", { name: new RegExp(C) }).click();
    await expect.poll(() => total(page)).toBe(2);
    await expect(page.getByText("20 new messages are waiting to be sorted.")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("connectionIds")).toBe(CONN_C);
    expect(gets(state, "/email/dashboard")).toContain(`GET /email/dashboard?connectionIds=${CONN_C}`);
    expect(gets(state, "/email/overview")).toContain(`GET /email/overview?connectionIds=${CONN_C}`);
  });

  test("the filter in the URL survives a reload and is shared with the inbox", async ({ page }) => {
    await open(page, threeMailboxes(), `/dashboard?connectionIds=${CONN_A},${CONN_B}`);
    await expect.poll(() => total(page)).toBe(4);
    await page.reload();
    await expect.poll(() => total(page)).toBe(4);
    await expect(filter(page).getByRole("checkbox", { name: new RegExp(A) })).toBeChecked();
    await expect(filter(page).getByRole("checkbox", { name: new RegExp(C) })).not.toBeChecked();
  });

  test("an unknown id in the URL is ignored, not sent", async ({ page }) => {
    const { state } = await open(page, threeMailboxes(), "/dashboard?connectionIds=00000000-0000-4000-8000-000000000000");
    await expect.poll(() => total(page)).toBe(6);
    expect(gets(state, "/email/overview")).toEqual(["GET /email/overview"]);
    expect(gets(state, "/email/dashboard").some((u) => u.includes("00000000"))).toBe(false);
  });

  test("a mailbox that needs a reconnect is not counted, and the page says so", async ({ page }) => {
    await open(page, seededState());
    await expect(page.getByText("Some mailboxes could not be counted")).toBeVisible();
    await expect(page.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(page.getByText("20 new messages are waiting to be sorted.")).toBeVisible(); // only the connected mailbox
  });

  test("no mailboxes at all: Connect your first mailbox", async ({ page }) => {
    await open(page, seededState({ connections: [], emails: [] }));
    await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What you will see" })).toBeVisible();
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
    await expect(needs(page)).toBeVisible();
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
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`dashboard ${theme}`, async ({ page }, info) => {
      test.slow(); // several pages and screenshots in one test
      await page.addInitScript((t) => { if (window === window.top) localStorage.setItem("theme", t); }, theme);
      await open(page);
      await expect(needs(page)).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `e2e/screenshots/dashboard-${theme}-${info.project.name}.png`, fullPage: true });
    });
  }
});
