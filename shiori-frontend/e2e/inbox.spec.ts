import type { Locator, Page } from "@playwright/test";
import { mockApi, test, expect, seededState, type MockState } from "./helpers/mockApi";
import { A, B, C, CONN_A, CONN_B, CONN_C, mail, manyMailboxes, threeMailboxes } from "./helpers/inboxData";
import { smallTargets } from "./helpers/touch";
import { settle } from "./helpers/settle";

// The merged inbox: one list over the chosen mailboxes, the mailbox filter in the URL, row actions on the right
// :connectionId route, the message drawer, the process modal with per-mailbox progress, and the per-mailbox run strip.
// Shapes and status codes come from the backend (emailController, processController, jobController, socket).

/**
 * Under 640 px the mailbox strip and the filters sit behind two toggles (so the first message is on the first screen).
 * Most tests are about those controls, not about the toggles: they open them, the way a person who wants them would.
 */
const expandControls = async (page: Page) => {
  for (const name of ["Mailboxes", "Filters"]) {
    const toggle = page.getByRole("button", { name: new RegExp(`^${name}\\b`), expanded: false });
    if (await toggle.isVisible({ timeout: 3000 }).catch(() => false)) await toggle.click();
  }
};

const open = async (page: Page, state: MockState = threeMailboxes(), path = "/emails", opts: { collapsed?: boolean } = {}) => {
  const api = await mockApi(page, state);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
  if (!opts.collapsed && (page.viewportSize()?.width ?? 1440) < 640 && state.connections.length > 0) {
    await page.getByRole("button", { name: /^Mailboxes\b/ }).waitFor({ timeout: 5000 }).catch(() => undefined);
    await expandControls(page);
  }
  return api;
};

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const list = (page: Page) => page.getByRole("list", { name: "Messages" });
const rows = (page: Page) => list(page).getByRole("listitem");
const opener = (page: Page, subject: string) => page.getByRole("button", { name: subject, exact: true });
const row = (page: Page, subject: string): Locator => rows(page).filter({ has: opener(page, subject) });
const dialog = (page: Page) => page.getByRole("dialog");
const mailboxFilter = (page: Page) => page.getByRole("group", { name: "Show messages from" });
const mailboxBox = (page: Page, address: string) => mailboxFilter(page).getByRole("checkbox", { name: new RegExp(address) });
const urlIds = (page: Page) => new URL(page.url()).searchParams.get("connectionIds");
const lastList = (state: MockState) => decodeURIComponent([...state.urls].reverse().find((u) => u.startsWith("GET /email/list"))!);

/** One of the "Show" buttons over the list. */
const show = (page: Page, name: string) => page.getByRole("group", { name: "Show", exact: true }).getByRole("radio", { name, exact: true });

test.describe("merged list", () => {
  test("one page title, and the mail of every mailbox in one list, each row with its address chip", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(rows(page)).toHaveCount(6);
    await expect(row(page, "Invoice 2214 is due Friday")).toContainText(A);
    await expect(row(page, "Venue contract for review")).toContainText(B);
    await expect(row(page, "Receipt from the print shop")).toContainText(C);
    // newest processed first, across mailboxes (the backend orders by processedAt)
    await expect(rows(page).first().getByRole("button").first()).toHaveText("Invoice 2214 is due Friday");
  });

  test("the chips use a different colour per mailbox", async ({ page }) => {
    await open(page);
    const color = (subject: string) => row(page, subject).locator('[title*="@"]').first().evaluate((el) => getComputedStyle(el).color);
    const colors = [await color("Invoice 2214 is due Friday"), await color("Venue contract for review"), await color("Receipt from the print shop")];
    expect(new Set(colors).size).toBe(3);
  });

  test("two mailboxes with the same sender and subject give two rows", async ({ page }) => {
    const state = threeMailboxes();
    state.emails.push(
      mail(31, CONN_A, { subject: "Same hello", from: "Same Sender <same@example.org>", externalId: "same-1" }),
      mail(32, CONN_B, { subject: "Same hello", from: "Same Sender <same@example.org>", externalId: "same-1" }),
    );
    await open(page, state);
    const same = rows(page).filter({ hasText: "Same hello" });
    await expect(same).toHaveCount(2);
    const chips = await same.locator('[title*="@"]').evaluateAll((els) => els.map((el) => el.getAttribute("title")));
    expect(new Set(chips).size).toBe(2);
  });

  test("while loading it shows skeleton rows and says what is loading", async ({ page }) => {
    await mockApi(page, threeMailboxes());
    await page.route("**/api/email/list**", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.fallback();
    });
    await page.goto("/emails");
    await expect(page.getByText("Loading messages")).toBeAttached();
    await expect(page.locator(".skeleton").first()).toBeVisible();
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByText("Loading messages")).toHaveCount(0);
  });

  test("a failed load says so and can be retried", async ({ page, expectResponse }) => {
    expectResponse("GET /email/list 500");
    const state = threeMailboxes();
    state.forced["GET /email/list"] = { status: 500, body: { error: "Internal Server Error" } };
    await open(page, state);
    await expect(page.getByRole("alert").filter({ hasText: "Could not load your messages" })).toBeVisible();
    delete state.forced["GET /email/list"];
    await page.getByRole("button", { name: "Load messages again" }).click();
    await expect(rows(page)).toHaveCount(6);
  });

  test("the totals line follows the mailbox filter", async ({ page }) => {
    await open(page);
    const totals = page.getByRole("group", { name: "Totals" });
    await expect(totals).toContainText("6 processed");
    await mailboxBox(page, A).click();
    await expect(mailboxBox(page, A)).toBeChecked();
    await expect(totals).toContainText("2 processed");
  });
});

test.describe("mailbox filter", () => {
  test("All mailboxes is the default; picking one filters the list and the URL", async ({ page }) => {
    const { state } = await open(page);
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
    expect(lastList(state)).not.toContain("connectionIds");

    await mailboxBox(page, B).click();
    await expect(mailboxBox(page, B)).toBeChecked();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText(B);
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).not.toBeChecked();
    expect(urlIds(page)).toBe(CONN_B);
    expect(lastList(state)).toContain(`connectionIds=${CONN_B}`);
  });

  test("two mailboxes: a comma-separated list; going back to All clears it", async ({ page }) => {
    const { state } = await open(page);
    await mailboxBox(page, A).click();
    await expect(mailboxBox(page, A)).toBeChecked();
    await mailboxBox(page, C).click();
    await expect(mailboxBox(page, C)).toBeChecked();
    await expect(rows(page)).toHaveCount(4);
    expect(urlIds(page)).toBe(`${CONN_A},${CONN_C}`);
    expect(lastList(state)).toContain(`connectionIds=${CONN_A},${CONN_C}`);
    await mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" }).click();
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
    await expect(rows(page)).toHaveCount(6);
    expect(urlIds(page)).toBeNull();
    // unchecking the last chosen mailbox is also "All"
    await mailboxBox(page, A).click();
    await expect(mailboxBox(page, A)).toBeChecked();
    await mailboxBox(page, A).click();
    await expect(mailboxBox(page, A)).not.toBeChecked();
    expect(urlIds(page)).toBeNull();
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
  });

  test("choosing every mailbox one by one is the same as All", async ({ page }) => {
    await open(page);
    for (const address of [A, B, C]) await mailboxBox(page, address).click();
    expect(urlIds(page)).toBeNull();
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
  });

  test("two mailbox boxes ticked in the same moment are both kept (nothing is read from a stale render)", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLInputElement>("fieldset input[type=checkbox]")]; // All, A, B, C
      boxes[1].click();
      boxes[2].click();
    });
    await expect.poll(() => urlIds(page)).toBe(`${CONN_A},${CONN_B}`);
  });

  test("the choice and the other filters survive a reload", async ({ page }) => {
    const { state } = await open(page, threeMailboxes(), `/emails?connectionIds=${CONN_A},${CONN_B}&action=needs_action&type=primary&label=Finance`);
    await expect(mailboxBox(page, A)).toBeChecked();
    await expect(mailboxBox(page, B)).toBeChecked();
    await expect(mailboxBox(page, C)).not.toBeChecked();
    await expect(show(page, "Needs action")).toBeChecked();
    await expect(page.getByLabel("Type")).toHaveValue("primary");
    await expect(page.getByLabel("Label")).toHaveValue("Finance");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
    if ((page.viewportSize()?.width ?? 1440) < 640) {
      await page.getByRole("button", { name: /^Mailboxes\b/ }).waitFor();
      await expandControls(page); // a reload starts with the panels closed on a phone
    }
    await expect(mailboxBox(page, B)).toBeChecked();
    await expect(rows(page)).toHaveCount(1);
    const q = lastList(state);
    expect(q).toContain(`connectionIds=${CONN_A},${CONN_B}`);
    expect(q).toContain("action=needs_action");
    expect(q).toContain("type=primary");
    expect(q).toContain("label=Finance");
  });

  test("an id that is not one of the account's mailboxes is ignored, never sent", async ({ page }) => {
    const { state } = await open(page, threeMailboxes(), "/emails?connectionIds=dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    await expect(rows(page)).toHaveCount(6);
    expect(state.urls.filter((u) => u.includes("dddddddd"))).toEqual([]);
    await expect(mailboxFilter(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
  });

  test("changing a filter goes back to page 1", async ({ page }) => {
    const state = threeMailboxes();
    for (let i = 40; i < 65; i++) state.emails.push(mail(i, CONN_A));
    await open(page, state, "/emails?page=2");
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await page.getByLabel("Type").selectOption("update");
    await expect(page).not.toHaveURL(/page=/);
    await expect(rows(page)).toHaveCount(1);
  });
});

test.describe("filters and pages", () => {
  test("action, type and label filters ask the server", async ({ page }) => {
    const { state } = await open(page);
    await show(page, "Needs action").click();
    await expect(rows(page)).toHaveCount(2);
    expect(lastList(state)).toContain("action=needs_action");
    await show(page, "All").click();
    await page.getByLabel("Type").selectOption("update");
    await expect(rows(page)).toHaveCount(1);
    await page.getByLabel("Type").selectOption("");
    await page.getByLabel("Label").selectOption("Finance");
    await expect(rows(page)).toHaveCount(2);
    expect(lastList(state)).toContain("label=Finance");
  });

  test("two filter changes in the same moment both apply (nothing is read from a stale render)", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const set = (id: string, value: string) => {
        const el = document.getElementById(id) as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      (document.getElementById("filter-action-needs_action") as HTMLInputElement).click();
      set("filter-type", "primary");
    });
    await expect.poll(() => new URL(page.url()).search).toContain("action=needs_action");
    expect(new URL(page.url()).searchParams.get("type")).toBe("primary");
  });

  test("Archived and Important are flags, not actions", async ({ page }) => {
    const state = threeMailboxes();
    state.emails[1].isArchived = true;
    const { state: s } = await open(page, state);
    await show(page, "Archived").click();
    await expect(rows(page)).toHaveCount(1);
    expect(lastList(s)).toContain("isArchived=true");
    expect(lastList(s)).not.toContain("action=");
    await show(page, "Important").click();
    await expect(rows(page)).toHaveCount(2);
    expect(lastList(s)).toContain("isImportant=true");
  });

  test("pages: Next and Previous, the page in the URL, and it survives a reload", async ({ page }) => {
    const state = threeMailboxes();
    for (let i = 40; i < 65; i++) state.emails.push(mail(i, CONN_A));
    await open(page, state);
    await expect(page.getByText("Page 1 of 2")).toBeVisible();
    await expect(rows(page)).toHaveCount(20);
    await expect(page.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(rows(page)).toHaveCount(11);
    await page.reload();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(page.getByText("Page 1 of 2")).toBeVisible();
  });

  test("no messages for the filter: a specific empty state with a way out", async ({ page }) => {
    await open(page, threeMailboxes(), "/emails?type=alert");
    await expect(page.getByRole("heading", { name: "No messages match these filters" })).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(rows(page)).toHaveCount(6);
  });

  test("a mailbox with nothing processed yet says what to do", async ({ page }) => {
    await open(page, seededState({ emails: [] }));
    await expect(page.getByRole("heading", { name: "No messages processed yet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Process mailboxes" })).toHaveCount(1);
  });

  test("no mailboxes at all: Connect your first mailbox, with a link to Settings", async ({ page }) => {
    const { state } = await open(page, seededState({ connections: [], emails: [] }));
    await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "/settings");
    expect(state.calls.filter((c) => c.startsWith("GET /email/list"))).toEqual([]);
    await expect(page.getByRole("button", { name: "Process mailboxes" })).toHaveCount(0);
  });
});

test.describe("row actions", () => {
  test("star and unstar call the mailbox's own route and update the row", async ({ page }) => {
    const { state } = await open(page);
    const r = row(page, "Photos from Saturday"); // studio
    await r.getByRole("button", { name: "Star Photos from Saturday", exact: true }).click();
    await expect(r.getByRole("button", { name: "Unstar Photos from Saturday", exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_B}/ext4/mark-important`);
    await expect(r).toContainText("Needs action"); // the backend sets action needs_action
    await r.getByRole("button", { name: "Unstar Photos from Saturday", exact: true }).click();
    await expect(r.getByRole("button", { name: "Star Photos from Saturday", exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_B}/ext4/unmark-important`);
  });

  test("archive and unarchive use the right :connectionId and keep the row", async ({ page }) => {
    const { state } = await open(page);
    const r = row(page, "Receipt from the print shop"); // billing
    await r.getByRole("button", { name: "Archive Receipt from the print shop", exact: true }).click();
    await expect(r.getByRole("button", { name: "Unarchive Receipt from the print shop", exact: true })).toBeVisible();
    await expect(r.getByText("Archived", { exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_C}/ext-x21/archive`);
    await r.getByRole("button", { name: "Unarchive Receipt from the print shop", exact: true }).click();
    await expect(r.getByRole("button", { name: "Archive Receipt from the print shop", exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_C}/ext-x21/unarchive`);
  });

  test("a failed archive keeps the row as it was and says what happened", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_A}/ext1/archive 500`);
    const { state } = await open(page);
    state.forced[`POST /email/${CONN_A}/ext1/archive`] = { status: 500, body: { error: "Internal Server Error" } };
    const r = row(page, "Invoice 2214 is due Friday");
    await r.getByRole("button", { name: "Archive Invoice 2214 is due Friday", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not archive “Invoice 2214 is due Friday”" })).toBeVisible();
    await expect(r.getByRole("button", { name: "Archive Invoice 2214 is due Friday", exact: true })).toBeEnabled();
    await expect(r.getByText("Archived", { exact: true })).toHaveCount(0);
    // the same row still works once the server does
    delete state.forced[`POST /email/${CONN_A}/ext1/archive`];
    await r.getByRole("button", { name: "Archive Invoice 2214 is due Friday", exact: true }).click();
    await expect(r.getByText("Archived", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("a mailbox that needs a reconnect answers 409: plain message with a Reconnect link, row untouched", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_B}/ext3/archive 409`);
    await open(page, seededState());
    const r = row(page, "Venue contract for review");
    await r.getByRole("button", { name: "Archive Venue contract for review", exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: `${B} needs to be reconnected` });
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("This message was not changed.");
    await expect(alert.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(r.getByText("Archived", { exact: true })).toHaveCount(0);
    await expect(r.getByRole("button", { name: "Archive Venue contract for review", exact: true })).toBeEnabled();
  });

  test("keyboard only: Tab reaches star and archive after the subject, Enter archives", async ({ page }) => {
    const { state } = await open(page);
    const r = row(page, "Invoice 2214 is due Friday");
    await opener(page, "Invoice 2214 is due Friday").focus();
    await page.keyboard.press("Tab");
    await expect(r.getByRole("button", { name: /^(Star|Unstar) Invoice 2214/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(r.getByRole("button", { name: "Archive Invoice 2214 is due Friday", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(r.getByRole("button", { name: "Unarchive Invoice 2214 is due Friday", exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_A}/ext1/archive`);
    // focus stays on the button that was used
    await expect(r.getByRole("button", { name: "Unarchive Invoice 2214 is due Friday", exact: true })).toBeFocused();
  });

  test("every row action names its message", async ({ page }) => {
    await open(page);
    const names = await rows(page).getByRole("button").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? el.textContent ?? ""));
    for (const n of names) expect(n.trim().length).toBeGreaterThan(0);
    const actions = names.filter((n) => /^(Star|Unstar|Archive|Unarchive) /.test(n));
    expect(actions).toHaveLength(12); // two per row
  });

  test("Archive noise asks first, names the scope and sends the chosen mailboxes", async ({ page }) => {
    const { state } = await open(page, threeMailboxes(), `/emails?connectionIds=${CONN_A}`);
    await page.getByRole("button", { name: "Archive noise" }).click();
    await expect(dialog(page).getByRole("heading", { name: /^Archive noise in/ })).toBeVisible();
    await expect(dialog(page)).toContainText(A);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    expect(state.calls).not.toContain("POST /email/archiveall");
    await page.getByRole("button", { name: "Archive noise" }).click();
    await dialog(page).getByRole("button", { name: "Archive noise" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Archived 1 message" })).toBeVisible();
    expect(state.bodies.find((b) => b.call === "POST /email/archiveall")?.body).toEqual({ connectionIds: [CONN_A] });
  });

  test("Archive noise with All mailboxes sends no mailbox list", async ({ page }) => {
    const { state } = await open(page);
    await page.getByRole("button", { name: "Archive noise" }).click();
    await dialog(page).getByRole("button", { name: "Archive noise" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Archived" })).toBeVisible();
    expect(state.bodies.find((b) => b.call === "POST /email/archiveall")?.body).toEqual({});
  });
});

test.describe("message drawer", () => {
  test("opens GET /email/:connectionId/:id, shows the mailbox chip, and Escape returns focus", async ({ page }) => {
    const { state } = await open(page);
    await opener(page, "Venue contract for review").click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("heading", { name: "Venue contract for review" })).toBeVisible();
    await expect(dialog(page)).toContainText(B);
    await expect(dialog(page)).toContainText("Lena <lena@venue.example>");
    expect(state.calls).toContain(`GET /email/${CONN_B}/ext3`);
    await expect(dialog(page).locator("iframe")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(opener(page, "Venue contract for review")).toBeFocused();
  });

  test("while the body loads the preview from the list is shown, not a spinner on blank", async ({ page }) => {
    await mockApi(page, threeMailboxes());
    // The body answer is held until the test lets it go: no timer to lose a race against on a busy machine.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/email/${CONN_A}/ext1`, async (route) => {
      await released;
      await route.fallback();
    });
    await page.goto("/emails");
    await opener(page, "Invoice 2214 is due Friday").click();
    await expect(dialog(page).getByText("Invoice 2214 is due Friday. Preview text for message 1.")).toBeVisible();
    await expect(dialog(page).getByText("Loading message")).toBeAttached();
    release();
    await expect(dialog(page).locator("iframe")).toBeVisible();
  });

  test("a body cannot run script: sandboxed frame, no scripts, no same-origin, locked-down CSP", async ({ page, expectConsole }) => {
    // The browser reports every thing the frame refuses; that is the containment working.
    expectConsole(/Blocked script execution in 'about:srcdoc'|violates the following Content Security Policy/);
    const state = threeMailboxes();
    state.emails[0].body =
      `<p>Hello</p><img src="x" onerror="parent.postMessage('pwned-img','*')"><script>parent.postMessage('pwned-script','*')</script>` +
      `<a href="javascript:parent.postMessage('pwned-link','*')">link</a><meta http-equiv="refresh" content="0;url=https://evil.example/">` +
      `<iframe src="https://evil.example/"></iframe>`;
    await page.addInitScript(() => {
      (window as unknown as { __msgs: unknown[] }).__msgs = [];
      window.addEventListener("message", (e) => (window as unknown as { __msgs: unknown[] }).__msgs.push(e.data));
    });
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).locator("iframe");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("sandbox", "");
    const srcdoc = (await frame.getAttribute("srcdoc")) ?? "";
    expect(srcdoc).toContain("Content-Security-Policy");
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).not.toMatch(/<meta[^>]+refresh/i);
    expect(srcdoc).toContain("Hello");
    await frameLoaded(page);
    expect(await page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)).toEqual([]);
    // the frame stayed on the message, it did not navigate away
    expect(await frame.getAttribute("src")).toBeNull();
  });

  /** Resolves once the message frame has finished loading, so every request it was going to make has been made. */
  const frameLoaded = async (page: Page) => {
    const handle = await dialog(page).locator("iframe").elementHandle();
    const frame = await handle!.contentFrame();
    await frame!.waitForLoadState("load");
  };

  /** Counts every request that reaches `tracker.example` (what a sender uses to learn that a message was opened). */
  const watchTracker = async (page: Page) => {
    const hits: string[] = [];
    await page.route(/^https:\/\/tracker\.example\//, (route) => {
      hits.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64") });
    });
    return hits;
  };

  test("remote images stay blocked until asked for: no request reaches the tracker before Show images", async ({ page, expectConsole }) => {
    expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
    const hits = await watchTracker(page);
    const state = threeMailboxes();
    state.emails[0].body = `<p>Photo</p><img src="https://tracker.example/pixel.gif">`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).locator("iframe");
    await expect(frame).toBeVisible();
    expect(await frame.getAttribute("srcdoc")).toContain("img-src data:;");
    await frameLoaded(page);
    expect(hits).toEqual([]);
    await dialog(page).getByRole("button", { name: "Show images" }).click();
    expect(await frame.getAttribute("srcdoc")).toContain("img-src data: https:;");
    await expect.poll(() => hits.length).toBeGreaterThan(0);
    await expect(dialog(page).getByRole("button", { name: "Show images" })).toHaveCount(0);
  });

  for (const [name, html] of [
    ["srcset", `<img srcset="https://tracker.example/a.gif 1x, https://tracker.example/b.gif 2x">`],
    ["a later srcset candidate (the first is relative)", `<img srcset="a.gif 1x, https://tracker.example/b.gif 2x">`],
    ["a protocol-relative srcset candidate", `<img srcset="a.gif 1x, //tracker.example/b.gif 2x">`],
    ["a protocol-relative src", `<img src="//tracker.example/pixel.gif">`],
    ["a picture source", `<picture><source srcset="https://tracker.example/a.gif"><img alt="x"></picture>`],
    ["a video poster", `<video poster="https://tracker.example/poster.gif"></video>`],
    ["an image input", `<input type="image" src="https://tracker.example/button.gif">`],
  ] as const) {
    test(`Show images is offered for ${name}, and nothing loads before it`, async ({ page, expectConsole }) => {
      expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
      const hits = await watchTracker(page);
      const state = threeMailboxes();
      state.emails[0].body = `<p>Hello</p>${html}`;
      await open(page, state);
      await opener(page, "Invoice 2214 is due Friday").click();
      await expect(dialog(page).locator("iframe")).toBeVisible();
      await expect(dialog(page).getByRole("button", { name: "Show images" })).toBeVisible();
      await frameLoaded(page);
      expect(hits).toEqual([]);
    });
  }

  test("the frame's policy also refuses a changed base and form posts", async ({ page }) => {
    const state = threeMailboxes();
    state.emails[0].body = "<p>Hello</p>";
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const srcdoc = (await dialog(page).locator("iframe").getAttribute("srcdoc")) ?? "";
    expect(srcdoc).toContain("base-uri 'none'");
    expect(srcdoc).toContain("form-action 'none'");
  });

  const BLOCKED_SCRIPT = /Blocked script execution in 'about:srcdoc'/;

  /** The message's document as the frame will parse it. */
  const frameDoc = <T,>(page: Page, read: (doc: Document) => T) =>
    dialog(page)
      .locator("iframe")
      .getAttribute("srcdoc")
      .then((srcdoc) => page.evaluate(([html, fn]) => (new Function("doc", `return (${fn})(doc)`) as (d: Document) => unknown)(new DOMParser().parseFromString(html as string, "text/html")), [srcdoc ?? "", read.toString()] as const) as Promise<T>);

  test("a newsletter's own body background and text colour survive; class, id and handlers on <body> do not", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT); // Playwright's own probe of the sandboxed frame
    const state = threeMailboxes();
    state.emails[0].body =
      `<html><body bgcolor="#102030" text="#f0e0d0" class="big" id="x" onload="alert(1)" style="font-family: Georgia, serif; padding: 24px"><p>Dark newsletter</p></body></html>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const body = dialog(page).frameLocator("iframe").locator("body");
    await expect(body).toContainText("Dark newsletter");
    await expect(body).toHaveCSS("background-color", "rgb(16, 32, 48)");
    await expect(body).toHaveCSS("color", "rgb(240, 224, 208)");
    await expect(body).toHaveCSS("padding-top", "24px");
    await expect(body).toHaveCSS("font-family", /Georgia/);
    const attrs = await frameDoc(page, (doc) => [...doc.body.attributes].map((a) => a.name).sort());
    expect(attrs).toEqual(["style"]); // no class, id, onload, bgcolor or text: only the cleaned style
  });

  test("a body style with url(), expression, @import or layout-breaking properties is cleaned; the safe part stays", async ({ page, expectConsole }) => {
    expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
    const hits = await watchTracker(page);
    const state = threeMailboxes();
    state.emails[0].body =
      `<body style="background: url(https://tracker.example/bg.gif); color: #aa0000; width: expression(alert(1)); ` +
      `overflow: hidden; position: fixed; behavior: url(x.htc); background-image: url('//tracker.example/b2.gif'); ` +
      `margin: 0 auto; font-size: 18px"><p>Hello</p></body>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const body = dialog(page).frameLocator("iframe").locator("body");
    await expect(body).toContainText("Hello");
    await expect(body).toHaveCSS("color", "rgb(170, 0, 0)");
    await expect(body).toHaveCSS("font-size", "18px");
    await expect(body).toHaveCSS("overflow", "visible");
    await expect(body).toHaveCSS("position", "static");
    const style = (await frameDoc(page, (doc) => doc.body.getAttribute("style"))) ?? "";
    expect(style).not.toMatch(/url|expression|import|behavior|overflow|position|tracker/i);
    await frameLoaded(page);
    expect(hits).toEqual([]);
  });

  test("a wide message fits the frame: the body uses the whole width and a table is not cut off", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT);
    const state = threeMailboxes();
    state.emails[0].body =
      `<div style="font-family:Georgia"><h2>Invoice 2214</h2><p>Hello Asha,</p><p>This is a reminder that invoice 2214 for 412.00 is due on Friday. Please find the details below.</p>` +
      `<table border="1" cellpadding="6"><tr><td>Design work</td><td>300.00</td></tr><tr><td>Hosting</td><td>112.00</td></tr></table><p>Thank you,<br>Billing</p></div>` +
      `<table width="640" border="1"><tr><td>A fixed 640 px newsletter table</td><td>second column</td></tr></table><img width="900" alt="wide picture" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).locator("iframe");
    await expect(frame).toBeVisible();
    const inner = dialog(page).frameLocator("iframe");
    await expect(inner.locator("body")).toContainText("Hello Asha");
    await frameLoaded(page);
    const box = (await frame.boundingBox())!;
    const body = await inner.locator("body").evaluate((el) => el.getBoundingClientRect().width);
    expect(body).toBeGreaterThanOrEqual(box.width * 0.9 - 2);
    const edges = await inner.locator("html").evaluate((html) =>
      [...html.querySelectorAll("table, img")].map((el) => {
        const r = el.getBoundingClientRect();
        return { what: el.tagName.toLowerCase(), left: r.left, right: r.right, width: html.clientWidth };
      }),
    );
    expect(edges).toHaveLength(3); // the two tables and the picture
    for (const e of edges) {
      expect(e.left, e.what).toBeGreaterThanOrEqual(0);
      expect(e.right, e.what).toBeLessThanOrEqual(e.width + 1);
    }
    // nothing scrolls sideways inside the frame
    expect(await inner.locator("html").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  /** Parses the srcdoc as the frame will, and reports anything live: active elements, event handlers, link targets; and whether writing it back and parsing again changes it (it must not). */
  const inspectSrcdoc = async (page: Page) => {
    const srcdoc = (await dialog(page).locator("iframe").getAttribute("srcdoc")) ?? "";
    return page.evaluate((html) => {
      const active = "script, iframe, frame, frameset, object, embed, applet, form, base, link, noscript, meta[http-equiv=refresh], set, animate, animateTransform, animateMotion";
      const live: string[] = [];
      const walk = (root: Document | DocumentFragment | Element) => {
        for (const el of root.querySelectorAll("*")) {
          if (el.matches(active)) live.push(`element ${el.tagName.toLowerCase()}`);
          for (const a of el.attributes) {
            const n = a.name.toLowerCase();
            if (n.startsWith("on") || n === "href" || n.endsWith(":href")) live.push(`${el.tagName.toLowerCase()}[${a.name}]`);
          }
          if (el instanceof HTMLTemplateElement) walk(el.content);
        }
      };
      const parseBody = (text: string) => new DOMParser().parseFromString(text, "text/html").body.innerHTML;
      const doc = new DOMParser().parseFromString(html, "text/html");
      walk(doc.body);
      const once = doc.body.innerHTML;
      return { live, stable: parseBody(`<!doctype html><body>${once}`) === once };
    }, srcdoc);
  };

  for (const [name, payload] of [
    ["MathML mglyph in a table", `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;/mglyph&gt;&lt;img src=1 onerror=alert(1)&gt;">`],
    ["an svg style that closes early", `<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">`],
    ["noscript with an attribute that looks like its end tag", `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`],
    ["nested noscript", `<noscript><noscript><p title="</noscript></noscript><img src=x onerror=alert(1)>"></noscript>`],
    ["a template", `<template><img src=x onerror=alert(1)><a href="https://tracker.example/t">t</a></template>`],
    ["a template inside an svg", `<svg><template><img src=x onerror=alert(1)></template></svg><form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>`],
  ] as const) {
    test(`mutation XSS: ${name} leaves nothing live and survives a second parse unchanged`, async ({ page, expectConsole }) => {
      expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
      const hits = await watchTracker(page);
      const state = threeMailboxes();
      state.emails[0].body = `<p>Hello</p>${payload}`;
      await open(page, state);
      await opener(page, "Invoice 2214 is due Friday").click();
      await expect(dialog(page).locator("iframe")).toBeVisible();
      const seen = await inspectSrcdoc(page);
      expect(seen.live).toEqual([]);
      expect(seen.stable).toBe(true);
      await frameLoaded(page);
      expect(hits).toEqual([]);
    });
  }

  for (const [name, style] of [
    ["a CSS escape in url(", String.raw`background-color:#00aa00;background-image:u\72l(https://tracker.example/a.gif)`],
    ["image-set(", `background:image-set('https://tracker.example/a.gif' 1x) #00aa00`],
    ["a comment around url", `background-image:/*url*/ url(https://tracker.example/a.gif);background-color:#00aa00`],
    ["upper-case URL(", `background:URL(https://tracker.example/a.gif) #00aa00`],
    ["an escaped @import", String.raw`background-color:#00aa00;font-family:x;behavior:u\72l(x.htc)`],
  ] as const) {
    test(`body style with ${name} keeps the colour and loads nothing`, async ({ page, expectConsole }) => {
      expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
      const hits = await watchTracker(page);
      const state = threeMailboxes();
      state.emails[0].body = `<body style="${style.replace(/"/g, "&quot;")}"><p>Hello</p></body>`;
      await open(page, state);
      await opener(page, "Invoice 2214 is due Friday").click();
      const body = dialog(page).frameLocator("iframe").locator("body");
      await expect(body).toContainText("Hello");
      await expect(body).toHaveCSS("background-color", "rgb(0, 170, 0)");
      const attr = (await frameDoc(page, (doc) => doc.body.getAttribute("style"))) ?? "";
      expect(attr).not.toMatch(/url|image|import|behavior|tracker|\\|\/\*/i);
      await frameLoaded(page);
      expect(hits).toEqual([]);
    });
  }

  test("xlink:href and href on svg and MathML elements are removed everywhere, not only on links", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT);
    const hits = await watchTracker(page);
    const state = threeMailboxes();
    state.emails[0].body =
      `<p>Hello</p><svg width="60" height="20"><a id="sv" xlink:href="https://tracker.example/x"><rect width="60" height="20"/></a>` +
      `<use xlink:href="https://tracker.example/u"/><image href="https://tracker.example/i"/></svg><math href="https://tracker.example/m"><mi>x</mi></math>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    await expect(dialog(page).frameLocator("iframe").locator("#sv")).toBeAttached();
    expect((await inspectSrcdoc(page)).live).toEqual([]);
    await dialog(page).frameLocator("iframe").locator("#sv").click();
    await frameLoaded(page);
    expect(hits).toEqual([]);
  });

  test("SVG animation elements are removed, so nothing can put an href back on an svg link", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT);
    const hits = await watchTracker(page);
    const state = threeMailboxes();
    state.emails[0].body =
      `<p>Hello</p><svg width="80" height="20"><a id="sv"><set attributeName="href" to="https://tracker.example/x"/><rect width="40" height="20"/></a>` +
      `<a id="sv2"><animate attributeName="xlink:href" values="https://tracker.example/y;https://tracker.example/z" dur="1s"/><rect x="40" width="40" height="20"/></a>` +
      `<a id="sv3"><animateTransform attributeName="transform" type="rotate" to="90"/><animateMotion path="M0,0 L1,1"/><rect width="1" height="1"/></a></svg>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    await expect(dialog(page).frameLocator("iframe").locator("#sv")).toBeAttached();
    expect((await inspectSrcdoc(page)).live).toEqual([]);
    const smil = await frameDoc(page, (doc) => doc.querySelectorAll("set, animate, animateTransform, animateMotion").length);
    expect(smil).toBe(0);
    // give an animation (if one survived) its second to run, then look at the links in the live frame
    await frameLoaded(page);
    const linked = await frameDoc(page, (doc) => [...doc.querySelectorAll("a")].filter((a) => a.hasAttribute("href") || a.hasAttribute("xlink:href")).length);
    expect(linked).toBe(0);
    expect(hits).toEqual([]);
  });

  test("a body the cleaner cannot settle is shown as escaped text, never as markup", async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
    const result = await page.evaluate(async () => {
      const path = "/src/features/email/lib/messageHtml.ts";
      const mod = (await import(/* @vite-ignore */ path)) as { stripActiveElements: (body: string, clean?: (html: string) => string) => string };
      const body = `<b onclick="x()">hi</b> & <script>bad()</script>`;
      let calls = 0;
      const neverSettles = (html: string) => { calls++; return `${html}<i>`; }; // every pass changes the text
      const out = mod.stripActiveElements(body, neverSettles);
      const parsed = new DOMParser().parseFromString(out, "text/html");
      return { out, calls, elements: [...parsed.body.querySelectorAll("*")].map((e) => e.tagName.toLowerCase()), text: parsed.body.textContent };
    });
    expect(result.calls).toBe(7); // the first pass and the cap of six more
    expect(result.out).toBe("<pre>&lt;b onclick=\"x()\"&gt;hi&lt;/b&gt; &amp; &lt;script&gt;bad()&lt;/script&gt;</pre>");
    expect(result.elements).toEqual(["pre"]);
    expect(result.text).toBe(`<b onclick="x()">hi</b> & <script>bad()</script>`);
  });

  for (const [name, attrs, background, color] of [
    ["a hash-less six digit hex", `bgcolor="ff0000" text="00ff00"`, "rgb(255, 0, 0)", "rgb(0, 255, 0)"],
    ["a colour name", `bgcolor="navy" text="white"`, "rgb(0, 0, 128)", "rgb(255, 255, 255)"],
    ["a word that is not a colour", `bgcolor="bogus" text="notacolor"`, "rgb(255, 255, 255)", "rgb(20, 23, 28)"],
    ["something that is not a colour at all", `bgcolor="url(x)" text="red;position:fixed"`, "rgb(255, 255, 255)", "rgb(20, 23, 28)"],
  ] as const) {
    test(`old body colour attributes: ${name}`, async ({ page, expectConsole }) => {
      expectConsole(BLOCKED_SCRIPT);
      const state = threeMailboxes();
      state.emails[0].body = `<body ${attrs}><p>Hello</p></body>`;
      await open(page, state);
      await opener(page, "Invoice 2214 is due Friday").click();
      const body = dialog(page).frameLocator("iframe").locator("body");
      await expect(body).toContainText("Hello");
      await expect(body).toHaveCSS("background-color", background);
      await expect(body).toHaveCSS("color", color);
    });
  }

  test("a body with no presentation attributes keeps the reading defaults", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT);
    await open(page);
    await opener(page, "Invoice 2214 is due Friday").click();
    const body = dialog(page).frameLocator("iframe").locator("body");
    await expect(body).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(body).toHaveCSS("color", "rgb(20, 23, 28)");
  });

  test("a link in a message does not navigate the frame or reach the sender; the text stays and the address shows on hover", async ({ page, expectConsole }) => {
    expectConsole(BLOCKED_SCRIPT);
    const hits: string[] = [];
    await page.route(/^https:\/\/tracker\.example\//, (route) => {
      hits.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "text/html", body: "<p>LANDED</p>" });
    });
    const state = threeMailboxes();
    state.emails[0].body =
      `<p>Hello</p><a id="l" href="https://tracker.example/landing?u=1" target="_blank" ping="https://tracker.example/ping">Click me</a>` +
      `<map name="m"><area id="ar" shape="rect" coords="0,0,10,10" href="https://tracker.example/area"></map>` +
      `<svg width="40" height="20"><a id="sv" href="https://tracker.example/svg"><rect width="40" height="20"/></a></svg>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).frameLocator("iframe");
    await expect(frame.locator("#l")).toHaveText("Click me");
    // nothing in the markup can navigate: no href, no target, no ping on any link
    const live = await frameDoc(page, (doc) => [...doc.querySelectorAll("a, area")].filter((e) => e.hasAttribute("href") || e.hasAttribute("xlink:href") || e.hasAttribute("target") || e.hasAttribute("ping")).map((e) => e.outerHTML.slice(0, 80)));
    expect(live).toEqual([]);
    await expect(frame.locator("#l")).toHaveAttribute("title", "https://tracker.example/landing?u=1");
    await frame.locator("#l").click();
    await frame.locator("#sv").click();
    await frameLoaded(page);
    await expect(frame.locator("#l")).toHaveText("Click me"); // still the message, not the sender's page
    expect(page.frames().map((f) => f.url()).filter((u) => u.includes("tracker.example"))).toEqual([]);
    expect(hits).toEqual([]);
    // the way out is still there
    await expect(dialog(page).getByRole("link", { name: "Open in Gmail" })).toBeVisible();
  });

  test("a payload split by the strip cannot come back as a live tag (nested meta, base, link, iframe, object, embed, form)", async ({ page, expectConsole }) => {
    expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
    const hits = await watchTracker(page);
    const state = threeMailboxes();
    state.emails[0].body =
      `<p>Hello</p>` +
      `<me<meta>ta http-equiv="refresh" content="0;url=https://tracker.example/refresh">` +
      `<ba<base>se href="https://tracker.example/base/">` +
      `<li<link>nk rel="stylesheet" href="https://tracker.example/style.css">` +
      `<ifr<iframe>ame src="https://tracker.example/frame"></iframe>` +
      `<obj<object>ect data="https://tracker.example/object"></object>` +
      `<emb<embed>ed src="https://tracker.example/embed">` +
      `<fo<form>rm action="https://tracker.example/form"><input type="submit"></form>`;
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).locator("iframe");
    await expect(frame).toBeVisible();
    const srcdoc = (await frame.getAttribute("srcdoc")) ?? "";
    // parse what the frame will parse: none of these may exist as elements (the CSP meta is the one allowed meta)
    const live = await page.evaluate(
      (html) => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("meta[http-equiv=refresh], base, link, iframe, object, embed, form")].map((e) => e.outerHTML.slice(0, 80)),
      srcdoc,
    );
    expect(live).toEqual([]);
    expect(srcdoc).not.toMatch(/<meta[^>]*refresh/i);
    expect(srcdoc).toContain("Hello");
    await frameLoaded(page);
    expect(hits).toEqual([]); // the frame never navigated or fetched anything from the sender
    expect(await frame.getAttribute("src")).toBeNull();
  });

  test("a plain text body is shown as text, never as markup", async ({ page }) => {
    const state = threeMailboxes();
    state.emails[0].body = "Line one\nLine two <b>not bold</b>";
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    await expect(dialog(page).getByText("Line two <b>not bold</b>")).toBeVisible();
    await expect(dialog(page).locator("iframe")).toHaveCount(0);
    await expect(dialog(page).locator("b")).toHaveCount(0);
  });

  test("archive and star work from the drawer and update the row behind it", async ({ page }) => {
    const { state } = await open(page);
    await opener(page, "Invoice 2214 is due Friday").click();
    await dialog(page).getByRole("button", { name: "Archive", exact: true }).click();
    await expect(dialog(page).getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
    expect(state.calls).toContain(`POST /email/${CONN_A}/ext1/archive`);
    // the seeded message was starred; archiving removes the star
    await dialog(page).getByRole("button", { name: "Star", exact: true }).click();
    await expect(dialog(page).getByRole("button", { name: "Unstar", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const r = row(page, "Invoice 2214 is due Friday");
    await expect(r.getByRole("button", { name: "Unarchive Invoice 2214 is due Friday", exact: true })).toBeVisible();
    await expect(r.getByRole("button", { name: "Unstar Invoice 2214 is due Friday", exact: true })).toBeVisible();
  });

  test("a failed action in the drawer is shown in the drawer", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_A}/ext2/archive 500`);
    const { state } = await open(page);
    state.forced[`POST /email/${CONN_A}/ext2/archive`] = { status: 500, body: { error: "Internal Server Error" } };
    await opener(page, "Your weekly digest").click();
    await dialog(page).getByRole("button", { name: "Archive", exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Could not archive “Your weekly digest”");
    await expect(dialog(page).getByRole("button", { name: "Archive", exact: true })).toBeEnabled();
  });

  test("a mailbox that needs a reconnect: the preview stays and Reconnect is offered", async ({ page, expectResponse }) => {
    expectResponse(`GET /email/${CONN_B}/ext3 409`);
    await open(page, seededState());
    await opener(page, "Venue contract for review").click();
    await expect(dialog(page).getByText("Venue contract for review. Preview text for message 3.")).toBeVisible();
    const notice = dialog(page).getByRole("alert");
    await expect(notice).toContainText(`${B} needs to be reconnected`);
    await expect(notice.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(dialog(page).locator("iframe")).toHaveCount(0);
  });

  test("any other failure to load offers Try again", async ({ page, expectResponse }) => {
    expectResponse(`GET /email/${CONN_A}/ext1 500`);
    const { state } = await open(page);
    state.forced[`GET /email/${CONN_A}/ext1`] = { status: 500, body: { error: "Internal Server Error" } };
    await opener(page, "Invoice 2214 is due Friday").click();
    await expect(dialog(page).getByRole("alert")).toContainText("Could not load the full message");
    delete state.forced[`GET /email/${CONN_A}/ext1`];
    await dialog(page).getByRole("button", { name: "Try again" }).click();
    await expect(dialog(page).locator("iframe")).toBeVisible();
  });

  test("a message deleted in the mailbox says so calmly, with no Try again, and keeps the preview", async ({ page, expectResponse }) => {
    expectResponse(`GET /email/${CONN_A}/ext1 404`);
    const { state } = await open(page);
    state.forced[`GET /email/${CONN_A}/ext1`] = { status: 404, body: { message: "Not found" } };
    await opener(page, "Invoice 2214 is due Friday").click();
    const notice = dialog(page).getByRole("alert");
    await expect(notice).toContainText("This message is no longer in the mailbox.");
    await expect(notice).not.toContainText("Could not load");
    await expect(dialog(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(dialog(page).getByText("Invoice 2214 is due Friday. Preview text for message 1.")).toBeVisible();
    await expect(dialog(page).locator("iframe")).toHaveCount(0);
  });

  test("Open in Gmail targets the right mailbox", async ({ page }) => {
    await open(page);
    await opener(page, "Venue contract for review").click();
    const link = dialog(page).getByRole("link", { name: "Open in Gmail" });
    await expect(link).toHaveAttribute("href", `https://mail.google.com/mail/?authuser=${encodeURIComponent(B)}#all/ext3`);
    await expect(link).toHaveAttribute("rel", /noopener/);
  });
});

test.describe("mailbox strip", () => {
  const strip = (page: Page) => page.getByRole("region", { name: "Mailboxes" });
  const item = (page: Page, address: string) => strip(page).getByRole("listitem").filter({ hasText: address });

  test("each mailbox shows Running, Idle or Disabled, and an approximate next run", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[2].isRunning = true; // billing is running now
    state.connections[2].schedule.isRunning = true;
    await open(page, state);
    await expect(item(page, A).getByText("Idle", { exact: true })).toBeVisible();
    await expect(item(page, A)).toContainText(/Next run in (3\d|4\d) minutes/); // ran 20 minutes ago, every 60
    await expect(item(page, B).getByText("Disabled", { exact: true })).toBeVisible();
    await expect(item(page, B)).toContainText("Not scheduled");
    await expect(item(page, C).getByText("Running", { exact: true })).toBeVisible();
    await expect(strip(page)).toContainText("approximate");
    await expect(strip(page).getByRole("link", { name: "Manage in Settings" })).toHaveAttribute("href", "/settings");
  });

  test("no editing here: the schedule lives in Settings", async ({ page }) => {
    await open(page);
    await expect(strip(page).getByRole("spinbutton")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save schedule" })).toHaveCount(0);
  });

  test("a mailbox that needs a reconnect says so and links to Settings", async ({ page }) => {
    await open(page, seededState());
    await expect(item(page, B)).toContainText("Needs reconnect");
    await expect(item(page, B).getByRole("link", { name: `Reconnect ${B}` })).toHaveAttribute("href", "/settings");
  });

  // Backend/src/cron/scheduler.ts shouldRun, daily branch: the slot is Date.UTC(<UTC date of now>, hour, minute) minus 330 min,
  // it runs when now >= slot and not (lastRun >= slot AND lastRun on the same UTC date as now). The clock is pinned, so each
  // case is one instant and the expected text is what that function implies (worked out by hand below), not something that
  // depends on when the suite runs. The next run after a run is max(slot + 24 h, the next UTC midnight).
  const dailyCases: Array<{ name: string; now: string; dailyTime: string; lastRun: string | null; expected: string }> = [
    { name: "slot later today", now: "2026-12-19T10:00:00Z", dailyTime: "17:30", lastRun: null, expected: "Next run in 2 hours" }, // slot 12:00 UTC
    { name: "slot passed and it ran today", now: "2026-12-19T10:00:00Z", dailyTime: "09:00", lastRun: "2026-12-19T05:00:00Z", expected: "Next run in 17 hours" }, // slot 03:30, next 03:30 tomorrow
    { name: "slot passed and it never ran", now: "2026-12-19T10:00:00Z", dailyTime: "09:00", lastRun: null, expected: "Next run due now" },
    // Known backend quirk, mirrored on purpose: a time before 05:30 on the scheduler's clock (03:00 is 21:30 UTC of the PREVIOUS
    // day) always has its slot behind us on the current UTC date, so until it has run on that date it is due for the WHOLE UTC
    // day, morning and evening alike; and once it has run, the next run is the next UTC midnight, not the slot 24 h later.
    { name: "morning UTC, a time before 05:30 that has not run", now: "2026-12-19T10:00:00Z", dailyTime: "03:00", lastRun: null, expected: "Next run due now" }, // slot Dec 18 21:30Z passed
    { name: "morning UTC, a time before 05:30 that ran earlier the same UTC day", now: "2026-12-19T10:00:00Z", dailyTime: "03:00", lastRun: "2026-12-19T08:00:00Z", expected: "Next run in 14 hours" }, // ran (08:00 >= slot, same date): next Dec 20 00:00Z
    { name: "evening UTC, a time before 05:30 that has not run", now: "2026-12-19T20:00:00Z", dailyTime: "03:00", lastRun: null, expected: "Next run due now" },
    { name: "evening UTC, a time before 05:30 that ran earlier the same UTC day", now: "2026-12-19T20:00:00Z", dailyTime: "03:30", lastRun: "2026-12-19T19:00:00Z", expected: "Next run in 4 hours" }, // slot Dec 18 22:00Z, ran: max(Dec 19 22:00Z, Dec 20 00:00Z) = midnight
    { name: "evening UTC, last run on the previous UTC day does not count", now: "2026-12-19T20:00:00Z", dailyTime: "03:30", lastRun: "2026-12-18T23:00:00Z", expected: "Next run due now" }, // 23:00 >= slot but another UTC date
  ];
  for (const c of dailyCases) {
    test(`a daily schedule, ${c.name}: ${c.expected}`, async ({ page }) => {
      const state = threeMailboxes();
      state.connections[2].schedule = { ...state.connections[2].schedule, enabled: true, type: "daily", dailyTime: c.dailyTime, lastScheduledRunAt: c.lastRun };
      await page.clock.setFixedTime(new Date(c.now));
      await open(page, state);
      await expect(item(page, C)).toContainText(c.expected);
    });
  }
});

test.describe("process modal", () => {
  const openModal = async (page: Page) => {
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    await expect(dialog(page)).toBeVisible();
  };
  const boxes = (page: Page) => dialog(page).getByRole("group", { name: "Mailboxes to process" });
  const bar = (page: Page, address: string) => dialog(page).getByRole("progressbar", { name: `Progress for ${address}` });

  test("offers all mailboxes or a subset; needs_reconnect ones are disabled with the reason", async ({ page }) => {
    await open(page, seededState());
    await openModal(page);
    await expect(boxes(page).getByRole("checkbox", { name: "All mailboxes" })).toBeChecked();
    await expect(boxes(page).getByRole("checkbox", { name: new RegExp(A) })).toBeChecked();
    const b = boxes(page).getByRole("checkbox", { name: new RegExp(B) });
    await expect(b).toBeDisabled();
    await expect(b).not.toBeChecked();
    await expect(boxes(page)).toContainText("Needs reconnect");
    await expect(boxes(page).getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(dialog(page).getByRole("button", { name: "Process all mailboxes" })).toBeEnabled();
  });

  test("a subset starts exactly the chosen jobs, as one request with connectionIds", async ({ page }) => {
    const { state } = await open(page);
    await openModal(page);
    await boxes(page).getByRole("checkbox", { name: "All mailboxes" }).uncheck();
    await expect(dialog(page).getByRole("button", { name: /^Process/ })).toBeDisabled();
    await boxes(page).getByRole("checkbox", { name: new RegExp(A) }).check();
    await boxes(page).getByRole("checkbox", { name: new RegExp(C) }).check();
    await expect(boxes(page).getByRole("checkbox", { name: "All mailboxes" })).not.toBeChecked();
    await dialog(page).getByRole("button", { name: "Process 2 mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(2);
    expect(state.calls.filter((c) => c === "POST /email/process-user")).toHaveLength(1);
    expect(state.bodies.find((b) => b.call === "POST /email/process-user")?.body).toEqual({ connectionIds: [CONN_A, CONN_C] });
    expect(state.jobs.map((j) => j.connectionId).sort()).toEqual([CONN_A, CONN_C].sort());
    await expect(bar(page, B)).toHaveCount(0);
  });

  test("all mailboxes starts one job per connection", async ({ page }) => {
    const { state } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    // every mailbox chosen: no connectionIds, so the server takes all of the account's mailboxes
    expect(state.bodies.find((b) => b.call === "POST /email/process-user")?.body).toEqual({});
    expect(state.jobs.map((j) => j.connectionId).sort()).toEqual([CONN_A, CONN_B, CONN_C].sort());
  });

  test("with every mailbox chosen, connectionIds is left out (the server's own set, not capped at 20)", async ({ page }) => {
    const { state } = await open(page, manyMailboxes(21));
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(21);
    expect(state.bodies.find((b) => b.call === "POST /email/process-user")?.body).toEqual({});
  });

  test("a subset of more than 20 cannot be submitted and says why; 20 can", async ({ page }) => {
    const { state } = await open(page, manyMailboxes(22));
    await openModal(page);
    const submit = dialog(page).getByRole("button", { name: /^Process/ });
    await boxes(page).getByRole("checkbox", { name: /box22@example\.com/ }).uncheck();
    await expect(submit).toHaveText("Process 21 mailboxes");
    await expect(submit).toBeDisabled();
    await expect(dialog(page).getByText("At most 20 mailboxes can be processed at a time.")).toBeVisible();
    await boxes(page).getByRole("checkbox", { name: /box21@example\.com/ }).uncheck();
    await expect(submit).toHaveText("Process 20 mailboxes");
    await expect(submit).toBeEnabled();
    await expect(dialog(page).getByText("At most 20 mailboxes can be processed at a time.")).toHaveCount(0);
    await submit.click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(20);
    const ids = (state.bodies.find((b) => b.call === "POST /email/process-user")?.body as { connectionIds: string[] }).connectionIds;
    expect(ids).toHaveLength(20);
  });

  test("a date range sends process-custom with the range and the reprocess flag", async ({ page }) => {
    const { state } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("radio", { name: "A date range" }).check();
    await dialog(page).getByRole("button", { name: /^Process/ }).click();
    await expect(dialog(page).getByText("Choose the first day.")).toBeVisible();
    await dialog(page).getByLabel("From", { exact: true }).fill("2026-12-01");
    await dialog(page).getByLabel("To", { exact: true }).fill("2026-11-01");
    await dialog(page).getByRole("button", { name: /^Process/ }).click();
    await expect(dialog(page).getByText("The last day cannot be before the first.")).toBeVisible();
    await dialog(page).getByLabel("To", { exact: true }).fill("2026-12-10");
    await dialog(page).getByRole("checkbox", { name: "Process again messages that were already processed" }).check();
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    const body = state.bodies.find((b) => b.call === "POST /email/process-custom")!.body as Record<string, unknown>;
    expect(body.includeProcessed).toBe(true);
    expect(body.connectionIds).toBeUndefined(); // every mailbox chosen
    expect(new Date(String(body.startDate)).getTime()).toBeLessThan(new Date(String(body.endDate)).getTime());
    expect(state.calls).not.toContain("POST /email/process-user");
  });

  test("the whole mailbox sends process-bulk", async ({ page }) => {
    const { state } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("radio", { name: "Everything" }).check();
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    expect(state.bodies.find((b) => b.call === "POST /email/process-bulk")?.body).toMatchObject({ includeProcessed: false });
  });

  test("a bulk run already going is shown in the server's words, and the choice stays", async ({ page, expectResponse }) => {
    expectResponse("POST /email/process-bulk 400");
    const { state } = await open(page);
    state.forced["POST /email/process-bulk"] = { status: 400, body: { message: "Bulk processing already running. Try later." } };
    await openModal(page);
    await dialog(page).getByRole("radio", { name: "Everything" }).check();
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Bulk processing already running. Try later.");
    await expect(dialog(page).getByRole("radio", { name: "Everything" })).toBeChecked();
    await expect(dialog(page).getByRole("button", { name: "Process all mailboxes" })).toBeEnabled();
  });

  test("the 400 No connected mailbox answer says which mailboxes need a reconnect", async ({ page, expectResponse }) => {
    expectResponse("POST /email/process-user 400");
    const { state } = await open(page);
    state.forced["POST /email/process-user"] = { status: 400, body: { message: "No connected mailbox", skipped: [CONN_A] } };
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    const alert = dialog(page).getByRole("alert");
    await expect(alert).toContainText("None of the chosen mailboxes could be processed");
    await expect(alert).toContainText(A);
    await expect(alert.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(0);
  });

  test("all mailboxes with one needing a reconnect: the run starts and the skipped mailbox is named in the result", async ({ page }) => {
    // seededState: asha is active, studio needs a reconnect. "All" leaves connectionIds out, so the server skips studio.
    const { state } = await open(page, seededState());
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(1);
    expect(state.bodies.find((b) => b.call === "POST /email/process-user")?.body).toEqual({});
    const skipped = dialog(page).getByRole("status").filter({ hasText: "1 mailbox skipped: needs reconnect" });
    await expect(skipped).toContainText(B);
    await expect(skipped.getByRole("link", { name: "Reconnect in Settings" })).toHaveAttribute("href", "/settings");
    await expect(dialog(page).locator('[aria-live="polite"]')).toContainText(`Processing started for 1 mailbox. Skipped, needs reconnect: ${B}`);
  });

  test("a run with nothing skipped shows no skipped notice", async ({ page }) => {
    await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    await expect(dialog(page).getByText(/skipped: needs reconnect/)).toHaveCount(0);
  });

  test("progress bars follow job-progress and job-complete socket events, per mailbox", async ({ page }) => {
    const { state, emit } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "0");
    await expect(dialog(page).getByText("Waiting to start")).toHaveCount(3);

    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "fetching", fetched: 10 });
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "2");
    await expect(dialog(page).getByText("Fetching messages (10)")).toBeVisible();
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 5, fetched: 10 });
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "60");
    await expect(dialog(page).getByText("Sorting 5 of 10")).toBeVisible();
    // another mailbox is not touched
    await expect(bar(page, C)).toHaveAttribute("aria-valuenow", "0");
    emit("job-progress", { accountId: "x", connectionId: CONN_C, stage: "processing", processed: 1, fetched: 4 });
    await expect(bar(page, C)).toHaveAttribute("aria-valuenow", "40");
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "60");

    // the list refreshes when a job completes
    state.emails.push(mail(99, CONN_A, { subject: "Fresh from the job", processedAt: new Date().toISOString() }));
    emit("job-complete", { accountId: "x", connectionId: CONN_A });
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "100");
    await expect(dialog(page).getByText("Done", { exact: true })).toBeVisible();
    emit("job-complete", { accountId: "x", connectionId: CONN_C, error: true });
    await expect(dialog(page).getByText("Failed", { exact: true })).toBeVisible();
    await expect(bar(page, C)).toHaveAttribute("aria-valuenow", "40");
    await page.keyboard.press("Escape");
    await expect(row(page, "Fresh from the job")).toBeVisible();
  });

  test("progress is announced politely when a mailbox starts or finishes, not on every tick", async ({ page }) => {
    const { emit } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    const live = dialog(page).locator('[aria-live="polite"]');
    await expect(live).toHaveCount(1);
    await expect(live).toContainText("Processing started for 3 mailboxes");
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 1, fetched: 10 });
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 2, fetched: 10 });
    await expect(bar(page, A)).toHaveAttribute("aria-valuenow", "36");
    await expect(live).not.toContainText("%");
    emit("job-complete", { accountId: "x", connectionId: CONN_A });
    await expect(live).toContainText(`${A} finished`);
    emit("job-complete", { accountId: "x", connectionId: CONN_C, error: true });
    await expect(live).toContainText(`${C} failed`);
    // the bars themselves are not live regions
    await expect(bar(page, B).locator("xpath=ancestor-or-self::*[@aria-live]")).toHaveCount(0);
  });

  test("a waiting job can be cancelled per mailbox; the others keep going", async ({ page }) => {
    const { state } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    await dialog(page).getByRole("button", { name: `Cancel ${C}` }).click();
    await expect(bar(page, C)).toHaveCount(0);
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(2);
    expect(state.bodies.find((b) => b.call === "POST /email/cancel-job")?.body).toEqual({ connectionId: CONN_C });
    expect(state.jobs.map((j) => j.connectionId).sort()).toEqual([CONN_A, CONN_B].sort());
  });

  test("once a run has started it has no Cancel; the server's 409 is explained if it races", async ({ page, expectResponse }) => {
    expectResponse("POST /email/cancel-job 409");
    const { state, emit } = await open(page);
    await openModal(page);
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "fetching", fetched: 3 });
    await expect(dialog(page).getByRole("button", { name: `Cancel ${A}` })).toHaveCount(0);
    // studio still looks queued here, but a worker took it a moment ago: the backend answers 409
    state.jobs.find((j) => j.connectionId === CONN_B)!.status = "active";
    await dialog(page).getByRole("button", { name: `Cancel ${B}` }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("already started and cannot be cancelled");
    await expect(bar(page, B)).toBeVisible();
  });

  test("job-status restores the progress after a reload, on the page and in the modal", async ({ page }) => {
    const state = threeMailboxes();
    state.jobs = [
      { connectionId: CONN_A, status: "active", progress: 40 },
      { connectionId: CONN_C, status: "waiting", progress: 0 },
      { connectionId: CONN_B, status: "completed", progress: 100 }, // an old finished run is not "in progress"
    ];
    const { emit } = await open(page, state);
    const panel = page.getByRole("region", { name: "Processing" });
    await expect(panel.getByRole("progressbar")).toHaveCount(2);
    await expect(panel.getByRole("progressbar", { name: `Progress for ${A}` })).toHaveAttribute("aria-valuenow", "40");
    await expect(panel.getByRole("progressbar", { name: `Progress for ${C}` })).toHaveAttribute("aria-valuenow", "0");
    // a later socket event moves it on
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 8, fetched: 10 });
    await expect(panel.getByRole("progressbar", { name: `Progress for ${A}` })).toHaveAttribute("aria-valuenow", "84");
    // and the same state is in the process modal
    await page.reload();
    await expect(page.getByRole("region", { name: "Processing" }).getByRole("progressbar")).toHaveCount(2);
    await openModal(page);
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(2);
  });

  test("a mailbox that is already processing cannot be started again from the modal", async ({ page }) => {
    const state = threeMailboxes();
    state.jobs = [{ connectionId: CONN_A, status: "active", progress: 40 }];
    await open(page, state);
    await openModal(page);
    await expect(boxes(page).getByRole("checkbox", { name: new RegExp(A) })).toBeDisabled();
    await expect(boxes(page)).toContainText("Processing now");
    await expect(dialog(page).getByRole("button", { name: "Process 2 mailboxes" })).toBeEnabled();
  });

  test("the modal is a proper dialog: focus in, Escape closes, focus returns, no blur", async ({ page }) => {
    await open(page);
    const trigger = page.getByRole("button", { name: "Process mailboxes" });
    await trigger.focus();
    await trigger.click();
    await expect(dialog(page)).toBeVisible();
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true);
    const blurred = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((el) => getComputedStyle(el).backdropFilter !== "none").length);
    expect(blurred).toBe(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test.describe("layout and legacy styling", () => {
  test("no horizontal overflow, even with long subjects and a drawer or modal open", async ({ page }, info) => {
    const state = threeMailboxes();
    state.emails.push(
      mail(70, CONN_A, {
        subject: "An extremely long subject line that keeps going and going so that it cannot possibly fit on a phone screen at all",
        from: "A very long sender name <an-address-that-is-quite-long-indeed@a-very-long-domain-name.example.org>",
        processedAt: new Date().toISOString(),
      }),
    );
    await open(page, state);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    if (info.project.name === "chrome-phone") expect(await smallTargets(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await rows(page).first().getByRole("button").first().click();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    if (info.project.name === "chrome-phone") expect(await smallTargets(page)).toEqual([]);
  });

  test("touch targets on the page are at least 44 px on a phone", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "phone only");
    await open(page);
    expect(await smallTargets(page)).toEqual([]);
  });

  test("none of the banned legacy effects: blur, gradient, shadow, all-property transitions, hover scale", async ({ page }) => {
    await open(page);
    const first = rows(page).first();
    const before = await first.evaluate((el) => getComputedStyle(el).transform);
    await first.hover();
    await settle(page); // any hover transition has run to its end
    expect(await first.evaluate((el) => getComputedStyle(el).transform)).toBe(before);
    const bad = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => {
          const s = getComputedStyle(el);
          return (
            s.backdropFilter !== "none" ||
            s.backgroundImage.includes("gradient") ||
            s.boxShadow !== "none" ||
            (s.transitionProperty === "all" && s.transitionDuration !== "0s")
          );
        })
        .map((el) => (el as HTMLElement).outerHTML.slice(0, 120)),
    );
    expect(bad).toEqual([]);
  });
});

test.describe("phone first screen and the one-pattern controls", () => {
  test("on a phone the first message starts within the first screen, the mailbox strip and filters behind two toggles", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "the toggles exist under 640 px");
    await open(page, threeMailboxes(), "/emails", { collapsed: true });
    const first = rows(page).first();
    await expect(first).toBeVisible();
    const box = (await first.boundingBox())!;
    expect(box.y + box.height, "the whole first message is inside the first screen (844 px)").toBeLessThanOrEqual(844);
    await expect(mailboxFilter(page)).toBeHidden();
    await expect(show(page, "All")).toBeHidden();
    await expect(page.getByRole("region", { name: "Mailboxes" })).toBeHidden();

    const mailboxes = page.getByRole("button", { name: /^Mailboxes\b/ });
    await expect(mailboxes).toHaveAttribute("aria-expanded", "false");
    await mailboxes.click();
    await expect(mailboxes).toHaveAttribute("aria-expanded", "true");
    await expect(mailboxFilter(page)).toBeVisible();
    await expect(page.getByRole("region", { name: "Mailboxes" })).toBeVisible();
    await mailboxBox(page, A).click();
    await expect(mailboxes).toContainText("1 of 3"); // what is chosen stays readable when the panel is closed again

    const filters = page.getByRole("button", { name: /^Filters\b/ });
    await expect(filters).toContainText("None");
    await filters.click();
    await page.getByLabel("Type").selectOption("update");
    await expect(filters).toContainText("1 on");
    await filters.click();
    await expect(page.getByLabel("Type")).toBeHidden();
  });

  test("the closed Mailboxes toggle still says when a mailbox needs a reconnect, in words", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "the toggles exist under 640 px");
    const state = threeMailboxes();
    state.connections[1].status = "needs_reconnect";
    await open(page, state, "/emails", { collapsed: true });
    const toggle = page.getByRole("button", { name: /^Mailboxes\b/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("1 needs reconnect");
    await expect(toggle.locator("svg.lucide-triangle-alert")).toBeVisible(); // an icon too, not colour alone
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    const small = await smallTargets(page, "main");
    expect(small).toEqual([]);
    await settle(page);
    await page.screenshot({ path: `e2e/screenshots/inbox-toggle-warning-${info.project.name}.png`, fullPage: false });
  });

  test("the warning counts the mailboxes and agrees in number", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "the toggles exist under 640 px");
    const state = threeMailboxes();
    state.connections[0].status = "needs_reconnect";
    state.connections[1].status = "needs_reconnect";
    await open(page, state, "/emails", { collapsed: true });
    const toggle = page.getByRole("button", { name: /^Mailboxes\b/ });
    await expect(toggle).toContainText("2 need reconnect");
    await expect(toggle).not.toContainText("2 needs");
  });

  test("with nothing to reconnect the toggle has no warning", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "the toggles exist under 640 px");
    await open(page, threeMailboxes(), "/emails", { collapsed: true });
    await expect(page.getByRole("button", { name: /^Mailboxes\b/ })).not.toContainText("needs reconnect");
  });

  test("from 640 px nothing is hidden and there are no toggles", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-desktop", "the controls are always shown from 640 px");
    await open(page);
    await expect(page.getByRole("button", { name: /^Filters\b/ })).toBeHidden();
    await expect(page.getByRole("button", { name: /^Mailboxes\b/ })).toBeHidden();
    await expect(mailboxFilter(page)).toBeVisible();
    await expect(show(page, "All")).toBeVisible();
    await expect(page.getByRole("region", { name: "Mailboxes" })).toBeVisible();
  });

  test("every mailbox pill has its checkbox in the same place, one under another on a phone", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "one column is the phone layout");
    await open(page);
    const xs = await mailboxFilter(page).getByRole("checkbox").evaluateAll((boxes) => boxes.map((b) => Math.round(b.getBoundingClientRect().x)));
    expect(xs).toHaveLength(4); // All mailboxes and three mailboxes
    expect(new Set(xs).size, "the checkboxes line up").toBe(1);
  });

  test("the process window's percentages are one aligned column that never wraps", async ({ page }) => {
    const { emit } = await open(page);
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
    emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 1, fetched: 20 });
    emit("job-progress", { accountId: "x", connectionId: CONN_B, stage: "fetching", fetched: 25 });
    const figures = dialog(page).getByText(/^\d+%$/);
    await expect(figures).toHaveCount(3);
    const boxes = await figures.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { right: Math.round(r.right), height: r.height, line: parseFloat(getComputedStyle(el).lineHeight) };
      }),
    );
    for (const b of boxes) expect(b.height, "a percentage wrapped onto two lines").toBeLessThanOrEqual(b.line + 1);
    expect(new Set(boxes.map((b) => b.right)).size, "the percentages share a right edge").toBe(1);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("a mailbox that cannot be picked shows why instead of an empty grey box", async ({ page }) => {
    const state = threeMailboxes();
    state.connections[1].status = "needs_reconnect";
    await open(page, state);
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    const item = dialog(page).getByRole("listitem").filter({ hasText: B });
    await expect(item.getByRole("checkbox")).toBeDisabled();
    const checkbox = await item.getByRole("checkbox").boundingBox();
    expect(checkbox!.width, "the disabled box is not drawn").toBeLessThanOrEqual(2);
    await expect(item.locator("svg.lucide-triangle-alert").first()).toBeVisible();
    await expect(item.getByRole("link", { name: "Reconnect in Settings" })).toBeVisible();
  });

  test("Clear finished and every Dismiss end on the content edge of their container", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-desktop", "right-aligned from 640 px");
    const { emit } = await open(page);
    await page.getByRole("button", { name: "Process mailboxes" }).click();
    await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
    await expect(dialog(page).getByRole("progressbar")).toHaveCount(3); // the jobs exist before an event can be about one
    emit("job-complete", { accountId: "x", connectionId: CONN_A });
    const clear = dialog(page).getByRole("button", { name: "Clear finished" });
    await expect(clear).toBeVisible();
    const gap = await clear.evaluate((el) => {
      const section = el.closest("section")!.getBoundingClientRect();
      return Math.round(section.right - el.getBoundingClientRect().right);
    });
    expect(gap, "the ghost button's invisible padding hangs outside the content edge").toBe(-12);
  });
});

test.describe("message drawer facts", () => {
  test("the confidence shares a line with the other facts, it never sits alone", async ({ page }) => {
    await open(page);
    await opener(page, "Invoice 2214 is due Friday").click();
    const sure = dialog(page).getByText(/% sure$/);
    await expect(sure).toBeVisible();
    const badge = dialog(page).getByText("Needs action", { exact: true });
    const [a, b] = [(await sure.boundingBox())!, (await badge.boundingBox())!];
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)), "same line as the Needs action badge").toBeLessThan(6);
  });

  test("a short message does not leave a tall empty frame", async ({ page }) => {
    const state = threeMailboxes();
    state.emails[0].body = "<p>Short note.</p>";
    await open(page, state);
    await opener(page, "Invoice 2214 is due Friday").click();
    const frame = dialog(page).locator("iframe");
    await expect(frame).toBeVisible();
    const height = (await frame.boundingBox())!.height;
    const viewport = page.viewportSize()!.height;
    expect(height, "a one-line message gets the minimum frame, not 60% of the screen").toBeLessThan(viewport * 0.45);
    expect(height).toBeGreaterThanOrEqual(viewport * 0.4 - 1);
  });
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`inbox ${theme}`, async ({ page }, info) => {
      test.slow(); // several pages and screenshots in one test
      const snap = async (name: string, fullPage = true) => {
        await settle(page);
        await page.screenshot({ path: `e2e/screenshots/inbox-${name}-${theme}-${info.project.name}.png`, fullPage });
      };
      await page.addInitScript((t) => { if (window === window.top) localStorage.setItem("theme", t); }, theme); // not in the sandboxed message frame
      const state = threeMailboxes();
      state.emails[1].isArchived = true;
      state.emails[0].body = `<div style="font-family:Georgia"><h2>Invoice 2214</h2><p>Hello Asha,</p><p>This is a reminder that invoice 2214 for 412.00 is due on Friday. Please find the details below.</p><table border="1" cellpadding="6"><tr><td>Design work</td><td>300.00</td></tr><tr><td>Hosting</td><td>112.00</td></tr></table><p>Thank you,<br>Billing</p></div>`;
      const { emit } = await open(page, state, "/emails", { collapsed: true });
      await snap("list-first-screen", false); // what a phone shows before any scrolling
      await expandControls(page);
      await snap("list");
      await opener(page, "Invoice 2214 is due Friday").click();
      await expect(dialog(page).locator("iframe")).toBeVisible();
      await snap("drawer", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Process mailboxes" }).click();
      await snap("process", false);
      await dialog(page).getByRole("button", { name: "Process all mailboxes" }).click();
      await expect(dialog(page).getByRole("progressbar")).toHaveCount(3);
      emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 14, fetched: 20 });
      emit("job-progress", { accountId: "x", connectionId: CONN_B, stage: "fetching", fetched: 25 });
      emit("job-complete", { accountId: "x", connectionId: CONN_C });
      await expect(dialog(page).getByText("Done", { exact: true })).toBeVisible();
      await snap("progress", false);
    });
  }
});
