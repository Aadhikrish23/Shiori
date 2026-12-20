import type { Page } from "@playwright/test";
import { mockApi, test, expect, type MockState } from "./helpers/mockApi";
import { CONN_A, threeMailboxes } from "./helpers/inboxData";
import { smallTargets } from "./helpers/touch";
import { settle } from "./helpers/settle";

// Reply suggestions in the message drawer (phase 3, Task 7): pick a tone, ask for a reply, edit the plain text, copy it or
// save it as a draft in the mailbox the mail arrived in. Nothing is ever sent. The API is the mock of e2e/helpers/mockApi.ts
// (shapes and codes from the phase 3 plan: suggest-reply, reply-draft, GET detail with canDraft and replyDraft).

const SUBJECT = "Invoice 2214 is due Friday"; // CONN_A (asha@example.com), id ext1
const SUGGEST = `POST /email/${CONN_A}/ext1/suggest-reply`;
const SAVE = `POST /email/${CONN_A}/ext1/reply-draft`;
const REPLY = "Thanks for the note. [your answer]\n\nBest regards,";
/** The Windows clipboard turns every line end into CRLF. */
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText()).then((t) => t.replace(/\r\n/g, "\n"));
const AI_DOWN = { message: "SERVER-TEXT the reply assistant is down", code: "ai_unavailable" };

const dialog = (page: Page) => page.getByRole("dialog");
const opener = (page: Page, subject: string) => page.getByRole("button", { name: subject, exact: true });
const suggestButton = (page: Page) => dialog(page).getByRole("button", { name: /^(Suggest reply|Suggest again)$/ });
const textarea = (page: Page) => dialog(page).getByRole("textbox", { name: /^Suggested reply/ });
const live = (page: Page) => dialog(page).locator('[role="status"][aria-live="polite"]');
const saveCalls = (state: MockState) => state.calls.filter((c) => c === SAVE).length;
const suggestCalls = (state: MockState) => state.calls.filter((c) => c === SUGGEST).length;
/** Counts the suggest-reply requests the page itself sends (a request held and then aborted never reaches the mock). */
const countSuggestRequests = (page: Page) => {
  const sent = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/suggest-reply")) sent.n++;
  });
  return sent;
};
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

/** Opens the app on the merged inbox and the drawer of one message. */
const open = async (page: Page, state: MockState = threeMailboxes(), subject = SUBJECT) => {
  const api = await mockApi(page, state);
  await page.goto("/emails");
  await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
  await opener(page, subject).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("heading", { level: 3, name: "Reply" })).toBeVisible();
  return api;
};

/** Holds every request matching `pattern` until `release()`, then lets the mock answer it. */
const hold = async (page: Page, pattern: string) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(pattern, async (route) => {
    await gate;
    await route.fallback().catch(() => undefined); // a request the page gave up on cannot be answered any more
  });
  return release;
};

const suggest = async (page: Page) => {
  await suggestButton(page).click();
  await expect(textarea(page)).toBeVisible();
};

/** Asks for a reply and types over it: edits that exist nowhere else. */
const edit = async (page: Page, text = "My own words, not saved anywhere") => {
  await suggest(page);
  await textarea(page).fill(text);
};

test.describe("reply section", () => {
  test("shows the Reply section for a Gmail message and sends nothing until the button is pressed", async ({ page }) => {
    const { state } = await open(page);
    const d = dialog(page);
    await expect(d.getByText("Nothing is sent. The message text goes to the reply assistant when you press the button, and Shiori keeps no copy.")).toBeVisible();
    await expect(d.getByLabel("Tone")).toBeVisible();
    await expect(d.getByRole("button", { name: "Suggest reply" })).toBeEnabled();
    await expect(d.getByRole("textbox")).toHaveCount(0);
    await expect(d.getByRole("button", { name: /^Save as draft/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    expect(state.calls.filter((c) => /suggest-reply|reply-draft/.test(c))).toEqual([]);
  });

  test("nothing is sent: no request path contains send", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    expect(state.calls.filter((c) => /suggest-reply|reply-draft/.test(c)).length).toBe(2);
    expect(state.urls.filter((u) => /send/i.test(u))).toEqual([]);
    expect(state.calls.filter((c) => /send/i.test(c))).toEqual([]);
    await expect(page.getByRole("button", { name: /\bsend\b/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /\bsend\b/i })).toHaveCount(0);
  });

  test("tone select offers Neutral, Friendly, Formal, Brief and sends the chosen one", async ({ page }) => {
    const { state } = await open(page);
    const tone = dialog(page).getByLabel("Tone");
    await expect(tone.locator("option")).toHaveText(["Neutral", "Friendly", "Formal", "Brief"]);
    await expect(tone).toHaveValue("neutral");
    await tone.selectOption("formal");
    await suggest(page);
    expect(state.bodies.find((b) => b.call === SUGGEST)?.body).toEqual({ tone: "formal" });
  });

  test("Suggest reply shows the text in an editable textarea, focus moves to it, the live region says Reply ready", async ({ page }) => {
    await open(page);
    await expect(live(page)).toBeAttached();
    await expect(live(page)).toHaveText("");
    await suggest(page);
    await expect(textarea(page)).toHaveValue(REPLY);
    await expect(textarea(page)).toBeFocused();
    await expect(textarea(page)).toBeEditable();
    await expect(textarea(page)).toHaveAttribute("dir", "auto");
    await expect(live(page)).toHaveText("Reply ready");
    await textarea(page).fill("My own words");
    await expect(textarea(page)).toHaveValue("My own words");
  });

  test("markup in the reply stays words", async ({ page }) => {
    const markup = "<img src=x onerror=alert(1)><b>hi</b>";
    const state = threeMailboxes();
    state.reply.text = markup;
    let dialogEvents = 0;
    page.on("dialog", (d) => {
      dialogEvents++;
      void d.dismiss();
    });
    await open(page, state);
    await suggest(page);
    await expect(textarea(page)).toHaveValue(markup);
    // Outside the message frame (a separate sandboxed document) no element came from the reply.
    await expect(dialog(page).locator("img, b")).toHaveCount(0);
    await expect(page.locator("#root img, #root b")).toHaveCount(0);
    await expect(dialog(page).locator("textarea img, textarea b")).toHaveCount(0);
    expect(dialogEvents).toBe(0);
  });

  test("Cancel aborts the request, returns focus to Suggest reply, and a late answer is ignored", async ({ page }) => {
    const state = threeMailboxes();
    const aborted: string[] = [];
    const sent = countSuggestRequests(page);
    page.on("requestfailed", (r) => {
      if (r.url().endsWith("/suggest-reply") && (r.failure()?.errorText ?? "").includes("ABORTED")) aborted.push(r.url());
    });
    await open(page, state);
    // The request is held by the test, not delayed by a timer: nothing can answer before Cancel is pressed.
    const release = await hold(page, `**/api/email/${CONN_A}/ext1/suggest-reply`);
    await suggestButton(page).click();
    const writing = dialog(page).getByRole("button", { name: "Writing a reply" });
    await expect(writing).toBeVisible();
    await expect(writing).toHaveAttribute("aria-busy", "true");
    await expect(live(page)).toHaveText("Writing a reply");
    await expect(textarea(page)).toHaveCount(0); // nothing to edit yet
    await writing.click(); // pressing it again while it is busy sends nothing
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => aborted.length).toBe(1);
    await expect(dialog(page).getByRole("button", { name: "Suggest reply" })).toBeFocused();
    await expect(dialog(page).getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await expect(textarea(page)).toHaveCount(0);
    expect(sent.n).toBe(1);
    // Asking again after a cancel works (the held request is let go: it was aborted, so it reaches no one).
    release();
    await suggest(page);
    expect(sent.n).toBe(2);
  });

  test("switching to another message mid-request drops the result", async ({ page }) => {
    const sent = countSuggestRequests(page);
    await open(page);
    const release = await hold(page, `**/api/email/${CONN_A}/ext1/suggest-reply`);
    await suggestButton(page).click();
    await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Your weekly digest", exact: true }).click();
    await expect(dialog(page).getByRole("heading", { level: 3, name: "Reply" })).toBeVisible();
    release();
    await expect(dialog(page).getByRole("button", { name: "Suggest reply" })).toBeEnabled();
    await expect(textarea(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    // and back on the first message nothing of the old request is waiting
    await opener(page, SUBJECT).click();
    await expect(dialog(page).getByRole("button", { name: "Suggest reply" })).toBeEnabled();
    await expect(textarea(page)).toHaveCount(0);
    expect(sent.n).toBe(1);
  });

  test("sign out and sign in as another account shows no suggestion or draft state", async ({ page }) => {
    const second = "22222222-2222-4222-8222-222222222222";
    const secondConn = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const state = threeMailboxes();
    state.accounts.push({ id: second, email: "ben@example.com", password: "another long password", displayName: "Ben", verified: true, plan: "free" });
    state.connections.push({ ...state.connections[0], id: secondConn, accountId: second, address: "ben.work@example.com" });
    // Ben's message has the very same id and subject as Asha's: only a leaked cache could show Asha's draft on it.
    state.emails.push({ ...state.emails[0], id: "ben-1", connectionId: secondConn });
    await open(page, state);
    await suggest(page);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    await page.getByLabel("Email").fill("ben@example.com");
    await page.getByLabel("Password", { exact: true }).fill("another long password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/emails");
    await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
    await opener(page, SUBJECT).click();
    await expect(dialog(page).getByRole("heading", { level: 3, name: "Reply" })).toBeVisible();
    await expect(dialog(page).getByText("Draft saved")).toHaveCount(0);
    await expect(textarea(page)).toHaveCount(0);
    await expect(dialog(page).getByRole("button", { name: "Suggest reply" })).toBeEnabled();
    expect(state.sessionAccountId).toBe(second);
  });

  // Both "late answer" tests rely on the request being aborted (Cancel, or the section unmounting when the session ends):
  // an aborted request cannot deliver anything. The account check inside the hook is the second line, for an answer that
  // would still arrive; it is covered by reading, not by a browser test (a real response cannot be forced through an abort).
  test("an answer that arrives after another account took over the session is dropped", async ({ page }) => {
    const second = "22222222-2222-4222-8222-222222222222";
    const state = threeMailboxes();
    state.accounts.push({ id: second, email: "ben@example.com", password: "another long password", displayName: "Ben", verified: true, plan: "free" });
    await open(page, state);
    const release = await hold(page, `**/api/email/${CONN_A}/ext1/suggest-reply`);
    await suggestButton(page).click();
    await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeVisible();
    // Another tab signed in as someone else; this tab finds out when it is shown again.
    state.sessionAccountId = second;
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 60_000;
      window.dispatchEvent(new Event("focus"));
    });
    await expect(page).toHaveURL(/\/auth\/login/);
    release();
    await expect(page.getByRole("textbox", { name: /^Suggested reply/ })).toHaveCount(0);
  });
});

test.describe("failures", () => {
  test("AI unavailable shows its own message and Try again works", async ({ page, expectResponse }) => {
    expectResponse(`${SUGGEST} 503`);
    const { state } = await open(page);
    state.forced[SUGGEST] = { status: 503, body: AI_DOWN };
    await suggestButton(page).click();
    const alert = dialog(page).getByRole("alert");
    await expect(alert).toContainText("The reply assistant is not available right now.");
    await expect(alert).toContainText("Nothing was changed. Try again in a moment.");
    await expect(textarea(page)).toHaveCount(0);
    delete state.forced[SUGGEST];
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(textarea(page)).toHaveValue(REPLY);
    await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  });

  const cases = [
    { status: 502, code: "ai_bad_answer", text: "The assistant did not give a usable reply. Try again." },
    { status: 429, code: "rate_limited", text: "You asked for many replies in a short time. Try again in a few minutes." },
    { status: 409, code: "needs_reconnect", text: "asha@example.com needs to be reconnected" },
    { status: 404, code: undefined, text: "This message is no longer in asha@example.com." },
    { status: 422, code: "no_reply_address", text: "This message has no address to reply to." },
  ];
  for (const c of cases) {
    test(`${c.status} ${c.code ?? "not found"} shows its own notice, never the server's text, and keeps the message unchanged`, async ({ page, expectResponse }) => {
      expectResponse(`${SUGGEST} ${c.status}`);
      const { state } = await open(page);
      state.forced[SUGGEST] = { status: c.status, body: { message: "SERVER-TEXT must never be shown", ...(c.code ? { code: c.code } : {}) } };
      await suggestButton(page).click();
      const alert = dialog(page).getByRole("alert").filter({ hasText: c.text });
      await expect(alert).toBeVisible();
      await expect(page.getByText("SERVER-TEXT")).toHaveCount(0);
      await expect(textarea(page)).toHaveCount(0);
      // the message itself is as it was: still starrable, still has its body frame, nothing was posted but the one request
      await expect(dialog(page).getByRole("button", { name: "Star" })).toBeVisible();
      await expect(dialog(page).locator("iframe")).toBeVisible();
      expect(state.calls.filter((x) => /star|archive|reply-draft/.test(x))).toEqual([]);
      const link = alert.getByRole("link", { name: "Reconnect in Settings" });
      if (c.status === 409) await expect(link).toHaveAttribute("href", "/settings");
      else await expect(alert.getByRole("link")).toHaveCount(0);
    });
  }

  test("a failed request leaves no textarea, and a failed save keeps the person's text", async ({ page, expectResponse }) => {
    expectResponse(`${SUGGEST} 500`);
    expectResponse(`${SAVE} 500`);
    const { state } = await open(page);
    state.forced[SUGGEST] = { status: 500, body: { message: "SERVER-TEXT boom" } };
    await suggestButton(page).click();
    await expect(dialog(page).getByRole("alert").filter({ hasText: "Could not write the reply. Nothing was changed. Try again." })).toBeVisible();
    await expect(textarea(page)).toHaveCount(0);
    delete state.forced[SUGGEST];
    await suggest(page);
    await textarea(page).fill("My careful edit");
    state.forced[SAVE] = { status: 500, body: { message: "SERVER-TEXT boom" } };
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByRole("alert").filter({ hasText: "Could not save the draft. Nothing was changed." })).toBeVisible();
    await expect(page.getByText("SERVER-TEXT")).toHaveCount(0);
    await expect(textarea(page)).toHaveValue("My careful edit");
    await expect(dialog(page).getByText("Draft saved")).toHaveCount(0);
  });

  test("no reply address: after the failed save, Save stays off with a hint and the text and Copy stay; a new suggestion re-enables it", async ({ page, expectResponse }) => {
    expectResponse(`${SAVE} 422`);
    const state = threeMailboxes();
    state.emails[0].from = "Billing Team"; // no address in the From header: the backend answers 422 no_reply_address
    await open(page, state);
    await edit(page, "My careful edit");
    const save = dialog(page).getByRole("button", { name: "Save as draft in Gmail" });
    await expect(save).toBeEnabled();
    await save.click();
    const alert = dialog(page).getByRole("alert").filter({ hasText: "This message has no address to reply to." });
    await expect(alert).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(dialog(page).getByText("No address to reply to, so there is no draft to save. Copy the reply instead.")).toBeVisible();
    await expect(textarea(page)).toHaveValue("My careful edit");
    await expect(dialog(page).getByRole("button", { name: "Copy reply" })).toBeEnabled();
    // Dismissing the notice does not bring a pointless retry back, and editing does not either.
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await textarea(page).fill("My careful edit, again");
    await expect(save).toBeDisabled();
    await expect(dialog(page).getByText(/^No address to reply to/)).toBeVisible();
    expect(saveCalls(state)).toBe(1);
    // A new suggestion is a new chance: Save works again and the hint goes.
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await dialog(page).getByRole("button", { name: "Replace" }).click();
    await expect(textarea(page)).toHaveValue(REPLY);
    await expect(save).toBeEnabled();
    await expect(dialog(page).getByText(/^No address to reply to/)).toHaveCount(0);
  });

  test("a mailbox that refuses drafts says so and Copy stays", async ({ page, expectResponse }) => {
    expectResponse(`${SAVE} 422`);
    const { state } = await open(page);
    await suggest(page);
    state.forced[SAVE] = { status: 422, body: { message: "SERVER-TEXT", code: "draft_not_supported" } };
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByRole("alert").filter({ hasText: "This mailbox cannot save drafts. Copy the reply instead." })).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Copy reply" })).toBeEnabled();
    await expect(page.getByText("SERVER-TEXT")).toHaveCount(0);
  });
});

test.describe("copy and save", () => {
  test("Copy reply copies the edited text and announces Copied", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page);
    await suggest(page);
    await textarea(page).fill("Edited reply, second line\nthird");
    await dialog(page).getByRole("button", { name: "Copy reply" }).click();
    await expect(live(page)).toHaveText("Copied");
    expect(await clipboard(page)).toBe("Edited reply, second line\nthird");
  });

  test("Save as draft in Gmail sends only {body} of the edited text, shows Draft saved, links to Gmail, and the button becomes Update draft", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    await textarea(page).fill("Edited and ready");
    await expect(dialog(page).getByText("Replaces the saved draft")).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await expect(live(page)).toHaveText("Draft saved");
    expect(state.bodies.find((b) => b.call === SAVE)?.body).toEqual({ body: "Edited and ready" });
    const link = dialog(page).getByRole("link", { name: "Open draft in Gmail" });
    await expect(link).toBeVisible();
    expect(new URL((await link.getAttribute("href"))!).host).toBe("mail.google.com");
    expect((await link.getAttribute("href"))!.startsWith("https://mail.google.com/")).toBe(true);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(dialog(page).getByRole("button", { name: "Save as draft in Gmail" })).toHaveCount(0);
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeVisible();
    await expect(dialog(page).getByText("Replaces the saved draft with this text, including any edits made in Gmail.")).toBeVisible();
  });

  test("a non-Google openUrl shows no link", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    const saveNow = () => dialog(page).getByRole("button", { name: /^(Save as draft in Gmail|Update draft)$/ });
    const answer = (openUrl: string | null) => {
      state.forced[SAVE] = { status: 200, body: { draft: { savedIn: "gmail", savedAt: new Date().toISOString(), openUrl, to: "billing@vendor.example", updated: false } } };
    };
    const link = dialog(page).getByRole("link", { name: "Open draft in Gmail" });
    /** Presses Save and waits until that request has been answered and the page has drawn the answer. */
    const press = async (expectedCalls: number) => {
      await saveNow().click();
      await expect.poll(() => saveCalls(state)).toBe(expectedCalls);
      await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeEnabled();
      await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    };
    const hostile = ["https://evil.example/mail", "javascript:alert(1)", "http://mail.google.com/x", "https://mail.google.com.evil.example/x", null];
    let calls = 0;
    for (const openUrl of hostile) {
      // a good answer first puts a real link on screen, so "no link" after the hostile one is a change, not an absence
      answer("https://mail.google.com/mail/?authuser=asha@example.com#drafts?compose=good");
      await press(++calls);
      await expect(link).toHaveAttribute("href", /^https:\/\/mail\.google\.com\//);
      answer(openUrl);
      await press(++calls);
      await expect(link, String(openUrl)).toHaveCount(0);
    }
  });

  test("double click on Save sends one request", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    const release = await hold(page, `**/api/email/${CONN_A}/ext1/reply-draft`);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).dblclick();
    await expect(dialog(page).getByRole("button", { name: /Saving/ })).toBeVisible();
    release();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    expect(saveCalls(state)).toBe(1);
  });

  test("Update draft sends the new text in a second request", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeVisible();
    await textarea(page).fill("Second version");
    await dialog(page).getByRole("button", { name: "Update draft" }).click();
    await expect.poll(() => saveCalls(state)).toBe(2);
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeEnabled();
    expect(state.bodies.filter((b) => b.call === SAVE).map((b) => b.body)).toEqual([{ body: REPLY }, { body: "Second version" }]);
  });

  test("a connection that cannot draft shows no Save button, Copy still works", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const state = threeMailboxes();
    state.reply.canDraft = false;
    await open(page, state);
    await suggest(page);
    await expect(dialog(page).getByRole("button", { name: /^(Save as draft|Update draft)/ })).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Copy reply" }).click();
    await expect(live(page)).toHaveText("Copied");
    expect(await clipboard(page)).toBe(REPLY);
    expect(saveCalls(state)).toBe(0);
  });

  test("an existing draft shows as saved when the message is reopened", async ({ page }) => {
    const state = threeMailboxes();
    state.drafts.push({ connectionId: CONN_A, externalId: "ext1", draftId: "seed-1", body: "earlier text", savedAt: "2026-12-20T09:00:00.000Z" });
    await open(page, state);
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await expect(dialog(page).getByRole("link", { name: "Open draft in Gmail" })).toHaveAttribute("href", /^https:\/\/mail\.google\.com\//);
    await expect(textarea(page)).toHaveCount(0);
    // a suggestion for a message with a draft offers Update draft, with the overwrite warning
    await suggest(page);
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeVisible();
    await expect(dialog(page).getByText("Replaces the saved draft with this text, including any edits made in Gmail.")).toBeVisible();
    // the draft that is saved is an earlier one, not this text: say so
    await expect(dialog(page).getByText("The saved draft differs from the text above.")).toBeVisible();
  });

  test("Draft saved survives closing and reopening the drawer", async ({ page }) => {
    await open(page);
    await suggest(page);
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await opener(page, SUBJECT).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await expect(dialog(page).getByRole("link", { name: "Open draft in Gmail" })).toBeVisible();
    await expect(textarea(page)).toHaveCount(0);
  });
});

test.describe("draft length", () => {
  // The backend allows 10 000 characters (code points). An emoji is two UTF-16 units but one character.
  test("the limit counts characters, not UTF-16 units: 6000 emoji are saved, 10001 are refused", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    const save = dialog(page).getByRole("button", { name: "Save as draft in Gmail" });
    await textarea(page).fill("😀".repeat(6000));
    await expect(dialog(page).getByText(/too long to save as a draft/)).toHaveCount(0);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    expect(saveCalls(state)).toBe(1);
    expect((state.bodies.find((b) => b.call === SAVE)!.body.body as string).length).toBe(12_000);
    await textarea(page).fill("😀".repeat(10_001));
    await expect(dialog(page).getByText(/too long to save as a draft/)).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeDisabled();
    await textarea(page).fill("😀".repeat(10_000));
    await expect(dialog(page).getByText(/too long to save as a draft/)).toHaveCount(0);
    await expect(dialog(page).getByRole("button", { name: "Update draft" })).toBeEnabled();
  });
});

test.describe("editing", () => {
  test("Suggest again asks before replacing edited text", async ({ page }) => {
    const { state } = await open(page);
    await suggest(page);
    // untouched text is replaced without asking
    state.reply.text = "Second suggestion.";
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await expect(textarea(page)).toHaveValue("Second suggestion.");
    await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toHaveCount(0);
    expect(suggestCalls(state)).toBe(2);
    // edited text is kept until the person says
    await textarea(page).fill("Mine, edited");
    state.reply.text = "Third suggestion.";
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toBeVisible();
    expect(suggestCalls(state)).toBe(2);
    await dialog(page).getByRole("button", { name: "Keep my edits" }).click();
    await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toHaveCount(0);
    await expect(textarea(page)).toHaveValue("Mine, edited");
    expect(suggestCalls(state)).toBe(2);
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await dialog(page).getByRole("button", { name: "Replace" }).click();
    await expect(textarea(page)).toHaveValue("Third suggestion.");
    await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toHaveCount(0);
    expect(suggestCalls(state)).toBe(3);
  });

  test("placeholders show a hint and the hint goes when they are filled", async ({ page }) => {
    await open(page);
    await suggest(page);
    const hint = dialog(page).getByText("This reply has [placeholders] to fill in before you send it.");
    await expect(hint).toBeVisible();
    await textarea(page).fill("Thanks, I will pay on Friday.");
    await expect(hint).toHaveCount(0);
    await textarea(page).fill("Thanks, I will pay on [which day].");
    await expect(hint).toBeVisible();
  });

  test("nothing is kept in browser storage", async ({ page }) => {
    const state = threeMailboxes();
    state.reply.text = "Zebra-quartz-7731 is my reply";
    await open(page, state);
    await suggest(page);
    await textarea(page).fill("Zebra-quartz-7731 edited");
    await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    const kept = () =>
      page.evaluate(async () => {
        // The app's own module instance (same URL), so this is the cache the page really uses.
        const path = "/src/services/queryClient.ts";
        const { queryClient } = (await import(/* @vite-ignore */ path)) as { queryClient: { getQueryCache(): { getAll(): Array<{ state: { data?: unknown } }> } } };
        const cache = JSON.stringify(queryClient.getQueryCache().getAll().map((q) => q.state.data ?? null));
        return { local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), cache };
      });
    const found = await kept();
    expect(found.local).not.toContain("Zebra");
    expect(found.session).not.toContain("Zebra");
    expect(found.cache).not.toContain("Zebra");
    expect(found.cache, "the cache holds the message detail, so the check is looking at something").toContain("canDraft");
    // closing and reopening the drawer starts clean (only the saved-draft state, which comes from the server, returns)
    await page.keyboard.press("Escape");
    await opener(page, SUBJECT).click();
    await expect(dialog(page).getByRole("heading", { level: 3, name: "Reply" })).toBeVisible();
    await expect(textarea(page)).toHaveCount(0);
    // a new suggestion on the reopened drawer is the new text, with nothing of the earlier edits in it
    state.reply.text = "Fresh suggestion";
    await suggest(page);
    await expect(textarea(page)).toHaveValue("Fresh suggestion");
    const after = await kept();
    expect(after.cache).not.toContain("Zebra");
  });
});

test.describe("unsaved edits", () => {
  const leave = (page: Page) => dialog(page).getByText("Discard your edits?");

  test("Esc with typed edits asks first; Keep editing keeps the text and the cursor in the textarea", async ({ page }) => {
    await open(page);
    await edit(page);
    await page.keyboard.press("Escape");
    await expect(leave(page)).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Keep editing" })).toBeFocused();
    await dialog(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(leave(page)).toHaveCount(0);
    await expect(textarea(page)).toHaveValue("My own words, not saved anywhere");
    await expect(textarea(page)).toBeFocused();
    await expect(dialog(page)).toBeVisible();
  });

  test("Esc or the scrim while the question is open means Keep editing: it closes the question, not the drawer", async ({ page }) => {
    await open(page);
    await edit(page);
    await page.keyboard.press("Escape");
    await expect(leave(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(leave(page)).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    await expect(textarea(page)).toBeFocused();
    await expect(textarea(page)).toHaveValue("My own words, not saved anywhere");
    if (!isPhone(page)) {
      await page.keyboard.press("Escape");
      await expect(leave(page)).toBeVisible();
      await page.mouse.click(40, 400); // the scrim
      await expect(leave(page)).toHaveCount(0);
      await expect(dialog(page)).toBeVisible();
      await expect(textarea(page)).toBeFocused();
    }
    // asked again, Discard still closes
    await page.keyboard.press("Escape");
    await dialog(page).getByRole("button", { name: "Discard" }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("Discard closes the drawer and the edits are gone on reopening", async ({ page }) => {
    await open(page);
    await edit(page);
    await page.keyboard.press("Escape");
    await dialog(page).getByRole("button", { name: "Discard" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(opener(page, SUBJECT)).toBeFocused();
    await opener(page, SUBJECT).click();
    await expect(textarea(page)).toHaveCount(0);
  });

  test("the X button and the scrim ask too", async ({ page }) => {
    await open(page);
    await edit(page);
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(leave(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Keep editing" }).click();
    if (!isPhone(page)) {
      await page.mouse.click(40, 400); // the scrim, left of the drawer
      await expect(leave(page)).toBeVisible();
      await expect(dialog(page)).toBeVisible();
    }
    await expect(textarea(page)).toHaveValue("My own words, not saved anywhere");
  });

  test("no question when the text is as suggested, when nothing was asked for, or when the edits are saved", async ({ page }) => {
    await open(page);
    await page.keyboard.press("Escape"); // nothing asked for
    await expect(dialog(page)).toHaveCount(0);
    await opener(page, SUBJECT).click();
    await suggest(page);
    await page.keyboard.press("Escape"); // untouched suggestion
    await expect(dialog(page)).toHaveCount(0);
    await opener(page, SUBJECT).click();
    await edit(page, "Edited and then saved");
    await dialog(page).getByRole("button", { name: /^Save as draft/ }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await expect(dialog(page).getByText("The saved draft differs from the text above.")).toHaveCount(0);
    await page.keyboard.press("Escape"); // the edits are in the draft
    await expect(dialog(page)).toHaveCount(0);
  });

  test("editing again after a save asks again, and the saved notice says which text the draft holds", async ({ page }) => {
    await open(page);
    await edit(page, "Version one");
    await dialog(page).getByRole("button", { name: /^Save as draft/ }).click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    await textarea(page).fill("Version two");
    await expect(dialog(page).getByText("The saved draft differs from the text above.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(leave(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Keep editing" }).click();
    await textarea(page).fill("Version one"); // back to what is saved
    await expect(dialog(page).getByText("The saved draft differs from the text above.")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  });
});

test.describe("focus", () => {
  test("Keep my edits puts the cursor back in the text; Dismiss returns to Suggest again", async ({ page, expectResponse }) => {
    expectResponse(`${SUGGEST} 503`);
    const { state } = await open(page);
    await edit(page);
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await dialog(page).getByRole("button", { name: "Keep my edits" }).click();
    await expect(textarea(page)).toBeFocused();
    // Replace, and the assistant is down: focus is on a control that is still there, then Dismiss keeps it there
    state.forced[SUGGEST] = { status: 503, body: AI_DOWN };
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await dialog(page).getByRole("button", { name: "Replace" }).click();
    const alert = dialog(page).getByRole("alert").filter({ hasText: "not available" });
    await expect(alert).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Suggest again" })).toBeFocused();
    await expect(textarea(page)).toHaveValue("My own words, not saved anywhere"); // the edits survived the failure
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await expect(alert).toHaveCount(0);
    await expect(dialog(page).getByRole("button", { name: "Suggest again" })).toBeFocused();
    // Try again on a failure keeps focus on a control as well
    await dialog(page).getByRole("button", { name: "Suggest again" }).click();
    await dialog(page).getByRole("button", { name: "Replace" }).click();
    await expect(alert).toBeVisible();
    delete state.forced[SUGGEST];
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(textarea(page)).toHaveValue(REPLY);
    await expect(textarea(page)).toBeFocused();
  });

  test("an arriving suggestion does not pull focus from where the person has moved", async ({ page }) => {
    await open(page);
    const release = await hold(page, `**/api/email/${CONN_A}/ext1/suggest-reply`);
    await suggestButton(page).click();
    await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeVisible();
    const star = dialog(page).getByRole("button", { name: /^(Star|Unstar)$/ });
    await star.focus();
    release();
    await expect(textarea(page)).toBeVisible();
    await expect(star).toBeFocused();
  });
});

test.describe("keyboard and phone", () => {
  test("keyboard only: tone, generate, edit, copy, save", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { state } = await open(page);
    const d = dialog(page);
    // reading order: the message first, then the reply section
    await d.locator("iframe").focus();
    await page.keyboard.press("Tab");
    await expect(d.getByLabel("Tone")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(d.getByLabel("Tone")).toHaveValue("formal");
    await page.keyboard.press("Tab");
    await expect(d.getByRole("button", { name: "Suggest reply" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(textarea(page)).toBeFocused();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Kind regards, Asha");
    await page.keyboard.press("Tab");
    await expect(d.getByRole("button", { name: "Copy reply" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(live(page)).toHaveText("Copied");
    await page.keyboard.press("Tab");
    await expect(d.getByRole("button", { name: "Save as draft in Gmail" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(d.getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    expect(state.bodies.find((b) => b.call === SUGGEST)?.body).toEqual({ tone: "formal" });
    expect(state.bodies.find((b) => b.call === SAVE)?.body).toEqual({ body: `${REPLY} Kind regards, Asha` });
    expect(await clipboard(page)).toBe(`${REPLY} Kind regards, Asha`);
  });

  test("phone: no horizontal overflow, every button, link, select and textarea is at least 44 px high, Save is reachable", async ({ page }) => {
    const state = threeMailboxes();
    state.reply.text = `${"A very long reply with a link https://example.org/".repeat(1)}${"x".repeat(120)} and more words after it. [your answer]\n\nBest regards,`;
    await open(page, state);
    await suggest(page);
    await dialog(page).getByLabel("Tone").selectOption("friendly");
    const overflow = () =>
      page.evaluate(() => {
        const panel = document.querySelector('[role="dialog"]')!;
        return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, panel: panel.scrollWidth - panel.clientWidth };
      });
    expect(await overflow()).toEqual({ page: 0, panel: 0 });
    const save = dialog(page).getByRole("button", { name: "Save as draft in Gmail" });
    await save.scrollIntoViewIfNeeded();
    const box = (await save.boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await save.click();
    await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
    expect(await overflow()).toEqual({ page: 0, panel: 0 });
    if (isPhone(page)) expect(await smallTargets(page, '[role="dialog"]')).toEqual([]);
  });

  test("phone: the error notices and the confirm row fit the screen with 44 px targets", async ({ page, expectResponse }) => {
    expectResponse(`${SUGGEST} 409`);
    const { state } = await open(page);
    state.forced[SUGGEST] = { status: 409, body: { message: "x", code: "needs_reconnect" } };
    await suggestButton(page).click();
    await expect(dialog(page).getByRole("alert").filter({ hasText: "needs to be reconnected" })).toBeVisible();
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBe(0);
    if (isPhone(page)) expect(await smallTargets(page, '[role="dialog"]')).toEqual([]);
    delete state.forced[SUGGEST];
    await suggestButton(page).click();
    await expect(textarea(page)).toBeVisible();
    await textarea(page).fill("edited");
    await suggestButton(page).click();
    await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toBeVisible();
    expect(await overflow()).toBe(0);
    if (isPhone(page)) expect(await smallTargets(page, '[role="dialog"]')).toEqual([]);
  });
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`reply drawer ${theme}`, async ({ page, expectResponse }, info) => {
      test.slow();
      expectResponse(`${SUGGEST} 503`);
      const snap = async (name: string) => {
        await settle(page);
        await page.screenshot({ path: `e2e/screenshots/reply-${name}-${theme}-${info.project.name}.png`, fullPage: false });
      };
      await page.addInitScript((t) => {
        try {
          localStorage.setItem("theme", t);
        } catch {
          /* sandboxed frame */
        }
      }, theme);
      const state = threeMailboxes();
      state.emails[0].body = `<div style="font-family:Georgia"><p>Hello Asha,</p><p>Invoice 2214 for 412.00 is due on Friday. Could you confirm that you can pay by then?</p><p>Thank you,<br>Billing</p></div>`;
      await open(page, state);
      const toReply = () => dialog(page).getByRole("heading", { level: 3, name: "Reply" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await snap("message");
      await toReply();
      await snap("idle");
      state.reply.delayMs = 60_000;
      await suggestButton(page).click();
      await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeVisible();
      await snap("loading");
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
      state.reply.delayMs = 0;
      await suggest(page);
      await toReply();
      await snap("ready");
      await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
      await expect(dialog(page).getByText("Draft saved in Gmail. Nothing was sent.")).toBeVisible();
      await snap("saved");
      await textarea(page).fill("Edited");
      await dialog(page).getByRole("button", { name: "Suggest again" }).click();
      await expect(dialog(page).getByText("Replace your edits with a new suggestion?")).toBeVisible();
      await snap("confirm");
      await dialog(page).getByRole("button", { name: "Keep my edits" }).click();
      await page.keyboard.press("Escape");
      await expect(dialog(page).getByText("Discard your edits?")).toBeVisible();
      await snap("discard");
      await dialog(page).getByRole("button", { name: "Keep editing" }).click();
      state.forced[SUGGEST] = { status: 503, body: AI_DOWN };
      await dialog(page).getByRole("button", { name: "Suggest again" }).click();
      await dialog(page).getByRole("button", { name: "Replace" }).click();
      await expect(dialog(page).getByRole("alert").filter({ hasText: "not available" })).toBeVisible();
      await snap("error");
    });

    test(`reply drawer no address and deleted message ${theme}`, async ({ page, expectResponse }, info) => {
      expectResponse(`${SAVE} 422`);
      expectResponse(`GET /email/${CONN_A}/ext2 404`);
      const snap = async (name: string) => {
        await settle(page);
        await page.screenshot({ path: `e2e/screenshots/reply-${name}-${theme}-${info.project.name}.png`, fullPage: false });
      };
      await page.addInitScript((t) => {
        try {
          localStorage.setItem("theme", t);
        } catch {
          /* sandboxed frame */
        }
      }, theme);
      const state = threeMailboxes();
      state.emails[0].from = "Billing Team";
      await open(page, state);
      await suggest(page);
      await dialog(page).getByRole("button", { name: "Save as draft in Gmail" }).click();
      await expect(dialog(page).getByText(/^No address to reply to/)).toBeVisible();
      await dialog(page).getByRole("heading", { level: 3, name: "Reply" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await snap("no-address");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      state.forced[`GET /email/${CONN_A}/ext2`] = { status: 404, body: { message: "Not found" } };
      await opener(page, "Your weekly digest").click();
      await expect(dialog(page).getByRole("alert")).toContainText("This message is no longer in the mailbox.");
      await snap("deleted");
    });
  }
});
