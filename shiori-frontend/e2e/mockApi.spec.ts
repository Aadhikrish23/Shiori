import { mockApi, seededState, CONN_A, CONN_B, test, expect } from "./helpers/mockApi";
import type { Page } from "@playwright/test";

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
});
