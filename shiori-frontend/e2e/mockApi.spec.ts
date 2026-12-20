import { mockApi, seededState, ACCOUNT_ID, CONN_A, CONN_B, CONN_C, test, expect } from "./helpers/mockApi";
import type { Page } from "@playwright/test";
import { AxiosError, CanceledError } from "axios";
import { safeDraftUrl } from "../src/features/email/lib/draftUrl";
import { hasPlaceholders } from "../src/features/email/lib/placeholders";
import { toReplyFailure } from "../src/features/email/lib/replyFailure";

// The mock must keep answering like the Backend, or every UI test built on it proves nothing.
// These pin the behaviours the backend source defines (messages and status codes copied from it).

const call = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(`http://localhost:3000/api${p as string}`, {
        method: m as string,
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body] as const,
  );

test.describe("mock API contract", () => {
  test("unauthenticated routes answer 401 { message: 'Unauthorized' }", async ({ page, expectResponse }) => {
    expectResponse("GET /connections 401");
    await mockApi(page);
    await page.goto("/auth/login");
    expect(await call(page, "GET", "/connections")).toEqual({ status: 401, body: { message: "Unauthorized" } });
  });

  test("register treats a new and an existing address the same", async ({ page }) => {
    await mockApi(page, seededState({ sessionAccountId: null }));
    await page.goto("/auth/login");
    const fresh = await call(page, "POST", "/auth/register", { email: "new@example.com", password: "long enough password" });
    const taken = await call(page, "POST", "/auth/register", { email: "asha@example.com", password: "long enough password" });
    expect(fresh).toEqual(taken);
    expect(fresh.status).toBe(201);
    expect(fresh.body).toEqual({ message: "Check your inbox for a link to confirm your email address." });
  });

  test("register 400 texts match the backend", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/register 400");
    await mockApi(page);
    await page.goto("/auth/login");
    expect((await call(page, "POST", "/auth/register", { email: "nope", password: "long enough password" })).body).toEqual({
      message: "Enter a valid email address.",
    });
    expect((await call(page, "POST", "/auth/register", { email: "a@b.co", password: "short" })).body).toEqual({
      message: "Password must be at least 10 characters.",
    });
    expect((await call(page, "POST", "/auth/register", { email: "a@b.co", password: "x".repeat(257) })).body).toEqual({
      message: "Password is too long.",
    });
  });

  test("a connection id the account does not own is a 404 for the whole request", async ({ page, expectResponse }) => {
    expectResponse("GET /email/list 404");
    expectResponse("GET /email/stats 404");
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const foreign = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    expect(await call(page, "GET", `/email/list?connectionIds=${CONN_A},${foreign}`)).toEqual({
      status: 404,
      body: { message: "Not found" },
    });
    expect((await call(page, "GET", `/email/stats?connectionIds=${foreign}`)).status).toBe(404);
    expect((await call(page, "GET", `/email/list?connectionIds=${CONN_A}`)).status).toBe(200);
  });

  test("an empty connectionIds, or one with an empty segment, is a 404 like the backend's parseIds", async ({ page, expectResponse }) => {
    expectResponse("GET /email/stats 404");
    expectResponse("GET /email/list 404");
    expectResponse("POST /email/archiveall 404");
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const notFound = { status: 404, body: { message: "Not found" } };
    expect(await call(page, "GET", "/email/stats?connectionIds=")).toEqual(notFound);
    expect(await call(page, "GET", `/email/list?connectionIds=${CONN_A},,${CONN_B}`)).toEqual(notFound);
    expect(await call(page, "POST", "/email/archiveall", { connectionIds: [CONN_A, ""] })).toEqual(notFound);
    expect((await call(page, "GET", `/email/stats?connectionIds=${CONN_A},${CONN_B}`)).status).toBe(200);
    expect((await call(page, "GET", "/email/stats")).status).toBe(200);
  });

  test("list limit is capped at 50", async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const res = await call(page, "GET", "/email/list?limit=500");
    expect(res.body.pagination.limit).toBe(50);
  });

  test("messages of a needs_reconnect connection answer 409 with a code", async ({ page, expectResponse }) => {
    expectResponse(`GET /email/${CONN_B}/ext3 409`);
    expectResponse(`POST /email/${CONN_B}/ext3/archive 409`);
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const expected = { status: 409, body: { message: "Reconnect required", code: "needs_reconnect" } };
    expect(await call(page, "GET", `/email/${CONN_B}/ext3`)).toEqual(expected);
    expect(await call(page, "POST", `/email/${CONN_B}/ext3/archive`)).toEqual(expected);
    expect((await call(page, "GET", `/email/${CONN_A}/ext1`)).status).toBe(200);
  });

  test("schedule PUT validates like the backend and only keeps whitelisted fields", async ({ page, expectResponse }) => {
    expectResponse(`PUT /schedule/${CONN_A} 400`);
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const put = (body: unknown) => call(page, "PUT", `/schedule/${CONN_A}`, body);
    expect((await put({ intervalMinutes: 0 })).body).toEqual({ message: "intervalMinutes must be a whole number from 1 to 10080" });
    expect((await put({ dailyInterval: 366 })).body).toEqual({ message: "dailyInterval must be a whole number from 1 to 365" });
    expect((await put({ dailyTime: "9:30" })).body).toEqual({ message: "dailyTime must look like 09:30" });
    expect((await put({ type: "weekly" })).body).toEqual({ message: "type must be interval or daily" });
    expect((await put({ enabled: "yes" })).body).toEqual({ message: "enabled must be true or false" });
    expect(await put({ enabled: false, isRunning: true })).toEqual({ status: 200, body: { message: "Schedule saved" } });
    expect((await call(page, "GET", `/schedule/${CONN_A}`)).body).toMatchObject({ enabled: false, isRunning: false });
  });

  test("reconnect answers { url } with a Google consent URL", async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const res = await call(page, "POST", `/connections/${CONN_B}/reconnect`);
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  });

  // The fixture only forgives a CSP block that comes from the message frame (about:srcdoc). This one comes from the app's
  // own page, so the fixture must fail the test: `test.fail()` makes that failure the passing outcome.
  test("a CSP block outside the message frame fails the test", async ({ page, expectConsole }) => {
    test.fail();
    expectConsole(/violates the following Content Security Policy|Refused to/); // leave the requestfailed check as the only guard
    await mockApi(page);
    await page.goto("/auth/login");
    await page.evaluate(() => {
      const meta = document.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = "img-src 'none'";
      document.head.append(meta);
      const img = new Image();
      img.src = "https://tracker.example/pixel.gif";
      document.body.append(img);
    });
    await expect(page.locator("img[src*='tracker.example']")).toBeAttached();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  });

  // The twin of the test above: the same block, but from inside the message frame (about:srcdoc), which is the one place
  // the app means to block pictures. That must not fail a test.
  test("a CSP block inside the message frame is forgiven", async ({ page, expectConsole }) => {
    expectConsole(/violates the following Content Security Policy|Refused to/);
    await mockApi(page);
    await page.goto("/auth/login");
    const blocked = page.waitForEvent("requestfailed", (req) => req.url().includes("tracker.example")); // proves the block really happened
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.title = "Message body";
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="img-src 'none'"><img src="https://tracker.example/pixel.gif" alt="">`;
      document.body.append(frame);
    });
    await expect(page.locator("iframe[title='Message body']")).toBeAttached();
    const request = await blocked;
    expect(request.failure()?.errorText).toMatch(/csp/i);
    expect(request.frame()?.url()).toBe("about:srcdoc");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  });

  // ---- Phase 3: reply suggestions (API contract in the phase 3 plan; the real backend follows the same strings and codes) ----

  test("mock: suggest-reply returns the configured text and records the tone", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    state.reply.text = "Hello. [your answer]";
    await page.goto("/dashboard");
    const res = await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, { tone: "formal" });
    expect(res).toEqual({
      status: 200,
      body: { suggestion: { subject: "Re: Invoice 2214 is due Friday", body: "Hello. [your answer]" }, canDraft: true },
    });
    expect(state.bodies.filter((b) => b.call.endsWith("/suggest-reply")).map((b) => b.body)).toEqual([{ tone: "formal" }]);
    // A request with no tone is accepted (the backend reads it as neutral); the unknown tone is refused in the next test.
    expect((await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, {})).status).toBe(200);
  });

  test("mock: suggest-reply refuses an unknown tone, an unknown message and a foreign connection", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_A}/ext1/suggest-reply 400`);
    expectResponse(`POST /email/${CONN_A}/nope/suggest-reply 404`);
    expectResponse(`POST /email/${CONN_C}/ext1/suggest-reply 404`);
    expectResponse(`POST /email/${CONN_A}/${"x".repeat(513)}/suggest-reply 404`);
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const bad = await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, { tone: "sarcastic" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("bad_request");
    const notFound = { status: 404, body: { message: "Not found" } };
    expect(await call(page, "POST", `/email/${CONN_A}/nope/suggest-reply`, {})).toEqual(notFound);
    expect(await call(page, "POST", `/email/${CONN_C}/ext1/suggest-reply`, {})).toEqual(notFound);
    expect(await call(page, "POST", `/email/${CONN_A}/${"x".repeat(513)}/suggest-reply`, {})).toEqual(notFound);
  });

  test("mock: reply-draft creates then updates, one entry in state.drafts", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    const first = await call(page, "POST", `/email/${CONN_A}/ext1/reply-draft`, { body: "  First text  " });
    expect(first.status).toBe(200);
    expect(first.body.draft).toMatchObject({ savedIn: "gmail", to: "billing@vendor.example", updated: false });
    expect(first.body.draft.savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(first.body.draft.openUrl).toMatch(
      /^https:\/\/mail\.google\.com\/mail\/\?authuser=asha@example\.com#drafts\?compose=.+/,
    );
    const second = await call(page, "POST", `/email/${CONN_A}/ext1/reply-draft`, { body: "Second text" });
    expect(second.body.draft).toMatchObject({ updated: true, openUrl: first.body.draft.openUrl });
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]).toMatchObject({ connectionId: CONN_A, externalId: "ext1", body: "Second text" });
    // Another message makes another draft.
    await call(page, "POST", `/email/${CONN_A}/ext2/reply-draft`, { body: "Other" });
    expect(state.drafts).toHaveLength(2);
  });

  test("mock: reply-draft validates the body, canDraft and the address", async ({ page, expectResponse }) => {
    const path = `/email/${CONN_A}/ext1/reply-draft`;
    expectResponse(`POST ${path} 400`);
    expectResponse(`POST ${path} 422`);
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    for (const body of [{}, { body: "" }, { body: "   " }, { body: 5 }, { body: "x".repeat(10_001) }]) {
      const res = await call(page, "POST", path, body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(res.body.code).toBe("bad_request");
    }
    expect((await call(page, "POST", path, { body: "x".repeat(10_000) })).status).toBe(200);
    state.reply.canDraft = false;
    const cannot = await call(page, "POST", path, { body: "text" });
    expect(cannot.status).toBe(422);
    expect(cannot.body.code).toBe("draft_not_supported");
    state.reply.canDraft = true;
    state.emails[0].from = "undisclosed recipients";
    const noAddress = await call(page, "POST", path, { body: "text" });
    expect(noAddress.status).toBe(422);
    expect(noAddress.body.code).toBe("no_reply_address");
  });

  test("mock: a seeded draft without a time reports the same savedAt on every read", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    state.drafts.push({ connectionId: CONN_A, externalId: "ext1", draftId: "seed-1", body: "earlier" });
    await page.goto("/dashboard");
    const first = (await call(page, "GET", `/email/${CONN_A}/ext1`)).body.replyDraft;
    await expect.poll(() => Date.now() - Date.parse(first.savedAt)).toBeGreaterThan(5); // time passes between the reads
    const second = (await call(page, "GET", `/email/${CONN_A}/ext1`)).body.replyDraft;
    expect(first.savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(second.savedAt).toBe(first.savedAt);
  });

  test("mock: detail carries canDraft and replyDraft after a save", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    const before = await call(page, "GET", `/email/${CONN_A}/ext1`);
    expect(before.body).toMatchObject({ canDraft: true, replyDraft: null });
    const saved = (await call(page, "POST", `/email/${CONN_A}/ext1/reply-draft`, { body: "text" })).body.draft;
    const after = await call(page, "GET", `/email/${CONN_A}/ext1`);
    expect(after.body.replyDraft).toEqual({ savedIn: "gmail", savedAt: saved.savedAt, openUrl: saved.openUrl });
    expect((await call(page, "GET", `/email/${CONN_A}/ext2`)).body.replyDraft).toBeNull();
    state.reply.canDraft = false;
    expect((await call(page, "GET", `/email/${CONN_A}/ext2`)).body.canDraft).toBe(false);
  });

  test("mock: reconnect connection answers 409 for both, a foreign one 404", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_B}/ext3/suggest-reply 409`);
    expectResponse(`POST /email/${CONN_B}/ext3/reply-draft 409`);
    expectResponse(`POST /email/${CONN_C}/ext3/reply-draft 404`);
    await mockApi(page, seededState());
    await page.goto("/dashboard");
    const expected = { status: 409, body: { message: "Reconnect required", code: "needs_reconnect" } };
    expect(await call(page, "POST", `/email/${CONN_B}/ext3/suggest-reply`, {})).toEqual(expected);
    expect(await call(page, "POST", `/email/${CONN_B}/ext3/reply-draft`, { body: "text" })).toEqual(expected);
    expect((await call(page, "POST", `/email/${CONN_C}/ext3/reply-draft`, { body: "text" })).status).toBe(404);
  });

  test("mock: signed out the reply routes answer 401, and a forced answer overrides them", async ({ page, expectResponse }) => {
    expectResponse(`POST /email/${CONN_A}/ext1/suggest-reply 401`);
    expectResponse(`POST /email/${CONN_A}/ext2/suggest-reply 503`);
    const { state } = await mockApi(page, seededState({ sessionAccountId: null }));
    await page.goto("/auth/login");
    expect((await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, {})).status).toBe(401);
    state.sessionAccountId = ACCOUNT_ID;
    state.forced[`POST /email/${CONN_A}/ext2/suggest-reply`] = {
      status: 503,
      body: { message: "The reply assistant is not available right now.", code: "ai_unavailable" },
    };
    expect(await call(page, "POST", `/email/${CONN_A}/ext2/suggest-reply`, {})).toEqual({
      status: 503,
      body: { message: "The reply assistant is not available right now.", code: "ai_unavailable" },
    });
  });

  test("mock: suggest-reply waits delayMs and survives the page aborting it", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    state.reply.delayMs = 400;
    await page.goto("/dashboard");
    const started = Date.now();
    await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, {});
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    // An aborted request must not throw inside the mock (the fixture would report the page error / failed route).
    state.reply.delayMs = 300;
    const outcome = await page.evaluate(async (url) => {
      const c = new AbortController();
      const p = fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}", signal: c.signal });
      setTimeout(() => c.abort(), 50);
      try {
        await p;
        return "answered";
      } catch (e) {
        return (e as Error).name;
      }
    }, `http://localhost:3000/api/email/${CONN_A}/ext1/suggest-reply`);
    expect(outcome).toBe("AbortError");
    // The aborted request's timer was set first and has the same length as this one's, so once this answer is back the
    // aborted handler has run to its end: no sleeping, and a throw inside it would already have failed the fixture.
    expect((await call(page, "POST", `/email/${CONN_A}/ext1/suggest-reply`, {})).status).toBe(200);
    expect((await call(page, "GET", "/connections")).status).toBe(200); // the mock is still answering
  });

  test("replyService uses the contract paths, encodes ids and passes the abort signal", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    state.emails.push({ ...state.emails[0], id: "m9", externalId: "a b?c=-_#d/e" });
    await page.goto("/dashboard");
    const modulePath = "/src/services/replyService.ts";
    const result = await page.evaluate(async ([mod, conn]) => {
      const svc = await import(/* @vite-ignore */ mod);
      const tones = svc.REPLY_TONES.map((t: { value: string; label: string }) => `${t.value}:${t.label}`);
      const suggested = await svc.suggestReply(conn, "ext1", "friendly");
      const saved = await svc.saveReplyDraft(conn, "ext1", "Hello");
      const again = await svc.saveReplyDraft(conn, "ext1", "Hello again");
      const controller = new AbortController();
      const pending = svc.suggestReply(conn, "ext2", "brief", controller.signal).then(
        () => "answered",
        (e: { code?: string }) => e.code,
      );
      controller.abort();
      const odd = await svc.suggestReply(conn, "a b?c=-_#d/e", "neutral");
      return { tones, suggested, saved, again, odd, aborted: await pending };
    }, [modulePath, CONN_A] as const);
    expect(result.tones).toEqual(["neutral:Neutral", "friendly:Friendly", "formal:Formal", "brief:Brief"]);
    expect(result.suggested.suggestion.subject).toBe("Re: Invoice 2214 is due Friday");
    expect(result.suggested.canDraft).toBe(true);
    expect(result.saved.draft.updated).toBe(false);
    expect(result.again.draft.updated).toBe(true);
    expect(result.aborted).toBe("ERR_CANCELED");
    expect(result.odd.canDraft).toBe(true);
    expect(state.calls).toContain(`POST /email/${CONN_A}/a%20b%3Fc%3D-_%23d%2Fe/suggest-reply`);
    expect(state.bodies.filter((b) => b.call.endsWith("/suggest-reply")).map((b) => b.body)[0]).toEqual({ tone: "friendly" });
    expect(state.bodies.filter((b) => b.call.endsWith("/reply-draft")).map((b) => b.body)).toEqual([{ body: "Hello" }, { body: "Hello again" }]);
    expect(state.calls).toContain(`POST /email/${CONN_A}/ext1/suggest-reply`);
  });

  test("safeDraftUrl lets only https mail.google.com through", () => {
    const ok = "https://mail.google.com/mail/?authuser=asha@example.com#drafts?compose=abc";
    expect(safeDraftUrl(ok)).toBe(ok);
    for (const bad of [
      "http://mail.google.com/mail/",
      "https://evil.example/mail/",
      "https://mail.google.com.evil.example/",
      "https://mail.google.com@evil.example/",
      "https://user:pw@mail.google.com/",
      "https://mail.google.com:8443/",
      "https://user@mail.google.com/mail/",
      "https://evilmail.google.com/mail/",
      "https://notmail.google.com/",
      "https://mail.google.com.evil.example/x",
      "https://sub.mail.google.com/mail/",
      "https://google.com/mail/",
      "javascript:alert(1)",
      "data:text/html,hi",
      "//mail.google.com/mail",
      "not a url",
      "",
      "   ",
    ])
      expect(safeDraftUrl(bad), bad).toBeNull();
    expect(safeDraftUrl(null)).toBeNull();
    expect(safeDraftUrl(undefined)).toBeNull();
    // a capitalised host is the same host; the default https port is no port
    expect(safeDraftUrl("https://MAIL.GOOGLE.COM/mail/")).toBe("https://mail.google.com/mail/");
    expect(safeDraftUrl("https://mail.google.com:443/mail/")).toBe("https://mail.google.com/mail/");
  });

  test("hasPlaceholders finds a short [bracketed] phrase only", () => {
    expect(hasPlaceholders("Thanks. [your answer]")).toBe(true);
    expect(hasPlaceholders("[date]")).toBe(true);
    expect(hasPlaceholders("a [x")).toBe(false);
    expect(hasPlaceholders("x]")).toBe(false);
    expect(hasPlaceholders("[]")).toBe(false);
    expect(hasPlaceholders(`[${"a".repeat(100)}]`)).toBe(false);
    expect(hasPlaceholders(`[${"a".repeat(80)}]`)).toBe(true);
    expect(hasPlaceholders("[line\nbreak]")).toBe(false);
    expect(hasPlaceholders("")).toBe(false);
  });

  test("toReplyFailure maps statuses and 422 codes, and treats a canceled request as canceled", () => {
    const http = (status: number, code?: string) =>
      new AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, {
        status,
        statusText: "",
        headers: {},
        config: {} as never,
        data: code ? { message: "m", code } : { message: "m" },
      });
    const kind = (e: unknown, step: "suggest" | "save" = "suggest") => toReplyFailure(e, step);
    expect(kind(http(503, "ai_unavailable"))).toEqual({ step: "suggest", kind: "unavailable" });
    expect(kind(http(502, "ai_bad_answer"))).toEqual({ step: "suggest", kind: "bad_answer" });
    expect(kind(http(429, "rate_limited"), "save")).toEqual({ step: "save", kind: "rate_limited" });
    expect(kind(http(409, "needs_reconnect"))).toEqual({ step: "suggest", kind: "reconnect" });
    expect(kind(http(404), "save")).toEqual({ step: "save", kind: "gone" });
    expect(kind(http(422, "no_reply_address"))).toEqual({ step: "suggest", kind: "no_address" });
    expect(kind(http(422, "draft_not_supported"), "save")).toEqual({ step: "save", kind: "cannot_draft" });
    expect(kind(http(422))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(http(422, "something_else"))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(http(400, "bad_request"))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(http(500))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(new AxiosError("Network Error", "ERR_NETWORK"))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(new Error("boom"))).toEqual({ step: "suggest", kind: "other" });
    expect(kind(undefined)).toEqual({ step: "suggest", kind: "other" });
    expect(kind(new CanceledError())).toBe("canceled");
    expect(kind(new AxiosError("canceled", "ERR_CANCELED"))).toBe("canceled");
  });
});
