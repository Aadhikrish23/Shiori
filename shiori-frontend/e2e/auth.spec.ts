import type { Page } from "@playwright/test";
import { ACCOUNT_ID, emptyState, mockApi, seededState, test, expect, type MockState } from "./helpers/mockApi";

// Sign in, sign up and sign out against the mocked API (shapes copied from Backend authController/authService).

const EMAIL = "asha@example.com";
const PASSWORD = "correct horse battery";

/** The seeded verified account, but nobody is signed in yet. */
const signedOut = (over: Partial<MockState> = {}): MockState => seededState({ sessionAccountId: null, ...over });

const unverifiedAccount = (): MockState => {
  const state = emptyState();
  state.accounts.push({
    id: ACCOUNT_ID,
    email: EMAIL,
    password: PASSWORD,
    displayName: "Asha",
    verified: false,
    plan: "free",
  });
  return state;
};

const fillLogin = async (page: Page, email = EMAIL, password = PASSWORD) => {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
};

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("sign in", () => {
  test("password sign in lands on the dashboard", async ({ page }) => {
    const { state } = await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(state.calls).toContain("POST /auth/login");
  });

  test("the form is labelled and uses the right autocomplete values", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "email");
    await expect(page.getByLabel("Email")).toHaveAttribute("type", "email");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
  });

  test("a wrong password shows one inline error, keeps the email and focuses the password", async ({
    page,
    expectResponse,
  }) => {
    expectResponse("POST /auth/login 401");
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    const submit = page.getByRole("button", { name: "Sign in" });
    const before = await submit.boundingBox();
    await fillLogin(page, EMAIL, "not the password");
    await submit.click();

    const error = page.getByText("Incorrect email or password.");
    await expect(error).toHaveCount(1);
    await expect(error).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue(EMAIL);
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toHaveValue("");
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute("aria-invalid", "true");
    const errorId = await page.getByRole("alert").filter({ hasText: "Incorrect email or password." }).getAttribute("id");
    expect(errorId).toBeTruthy();
    await expect(password).toHaveAttribute("aria-describedby", new RegExp(errorId!));
    await expect(submit).toBeEnabled();
    // The error had its space reserved: nothing moved.
    const after = await submit.boundingBox();
    expect(after!.y).toBe(before!.y);
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("an unknown email gets the same error", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/login 401");
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await fillLogin(page, "nobody@example.com", "whatever it is");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Incorrect email or password.")).toBeVisible();
  });

  test("empty fields are explained before anything is sent", async ({ page }) => {
    const { state } = await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Enter your email address.")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeFocused();
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Enter your password.")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
    expect(state.calls).not.toContain("POST /auth/login");
  });

  test("an unverified account sees the check your email state and can resend", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/login 403");
    const { state } = await mockApi(page, unverifiedAccount());
    await page.goto("/auth/login");
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText(EMAIL);
    expect(state.calls.filter((c) => c === "POST /auth/register")).toHaveLength(0);

    await page.getByRole("button", { name: "Resend link" }).click();
    await expect(page.getByRole("status").filter({ hasText: /sent again/i })).toBeVisible();
    expect(state.calls.filter((c) => c === "POST /auth/register")).toHaveLength(1);
    expect(state.bodies.find((b) => b.call === "POST /auth/register")?.body).toMatchObject({ email: EMAIL });

    // Back to the form with the email still filled in.
    await page.getByRole("button", { name: "Back to sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue(EMAIL);
  });

  test("too many attempts shows a specific message", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/login 429");
    const state = signedOut();
    state.forced["POST /auth/login"] = {
      status: 429,
      body: { message: "Too many attempts. Try again in a few minutes." },
    };
    await mockApi(page, state);
    await page.goto("/auth/login");
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Too many attempts. Try again in a few minutes.")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue(EMAIL);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  test("a network failure says so", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.route("**/api/auth/login", (route) => route.abort("connectionrefused"));
    await page.goto("/auth/login");
    await fillLogin(page);
    // The aborted request is expected here; the generic listener would flag it.
    page.removeAllListeners("requestfailed");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Could not reach Shiori. Check your connection.")).toBeVisible();
  });

  test("?verified=1 shows a confirmation banner", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login?verified=1");
    await expect(page.getByRole("status").filter({ hasText: "Your email is confirmed." })).toBeVisible();
  });

  test("the verification link lands on sign in with the banner, and the password then works", async ({ page }) => {
    const state = unverifiedAccount();
    await mockApi(page, state);
    await page.goto(`http://localhost:3000/api/auth/verify?token=valid:${EMAIL}`);
    await expect(page).toHaveURL(/\/auth\/login\?verified=1$/);
    await expect(page.getByRole("status").filter({ hasText: "Your email is confirmed." })).toBeVisible();
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("?verified=0 explains the link is no good and what to do", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login?verified=0");
    const notice = page.getByRole("status").filter({ hasText: /invalid or has expired/i });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("link", { name: /create your account again/i })).toHaveAttribute("href", "/auth/register");
  });

  test("?error=google explains Google sign in did not finish", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login?error=google");
    await expect(page.getByRole("alert").filter({ hasText: /Google sign in did not finish/ })).toBeVisible();
  });

  test("Continue with Google goes to /api/auth/google", async ({ page }) => {
    const { state } = await mockApi(page, signedOut());
    await page.goto("/auth/login");
    const request = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/auth/google");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await request;
    expect(state.calls).toContain("GET /auth/google");
  });

  test("the password can be shown and hidden with a real button", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    const password = page.getByLabel("Password", { exact: true });
    await password.fill(PASSWORD);
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(password).toHaveAttribute("type", "text");
    await expect(password).toHaveValue(PASSWORD);
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(password).toHaveAttribute("type", "password");
  });

  test("keyboard only: tab to the email, type, tab, type, Enter signs in", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const email = page.getByLabel("Email");
    for (let i = 0; i < 6 && !(await email.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(email).toBeFocused();
    await page.keyboard.type(EMAIL);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
    await page.keyboard.type(PASSWORD);
    // Show/hide comes next, then the submit button.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Show password" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("a signed-in visit to the sign in page goes to the dashboard", async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/auth/login");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("fits the viewport with no horizontal scroll", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });
});

test.describe("sign up", () => {
  test("checks the password length before sending anything", async ({ page }) => {
    const { state } = await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "email");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "new-password");
    await expect(page.getByLabel(/^Name/)).toHaveAttribute("autocomplete", "name");
    await expect(page.getByText("At least 10 characters.")).toBeVisible();

    await page.getByLabel("Email").fill("new@example.com");
    await page.getByLabel("Password", { exact: true }).fill("too short");
    await page.getByRole("button", { name: "Create account" }).click();
    const error = page.getByText("Password must be at least 10 characters.");
    await expect(error).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
    expect(state.calls).not.toContain("POST /auth/register");

    // Nine characters is still short; ten goes through.
    await page.getByLabel("Password", { exact: true }).fill("123456789");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(error).toBeVisible();
    expect(state.calls).not.toContain("POST /auth/register");
  });

  test("a bad email is explained inline", async ({ page }) => {
    const { state } = await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByLabel("Password", { exact: true }).fill("long enough password");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    expect(state.calls).not.toContain("POST /auth/register");
  });

  test("a valid sign up shows the check your email state, and resend submits again", async ({ page }) => {
    const { state } = await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await page.getByLabel(/^Name/).fill("Mika");
    await page.getByLabel("Email").fill("  Mika@Example.com ");
    await page.getByLabel("Password", { exact: true }).fill("ten characters!");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("mika@example.com");
    const sent = state.bodies.find((b) => b.call === "POST /auth/register")!;
    expect(sent.body).toMatchObject({ email: "mika@example.com", password: "ten characters!", displayName: "Mika" });

    await page.getByRole("button", { name: "Resend link" }).click();
    await expect(page.getByRole("status").filter({ hasText: /sent again/i })).toBeVisible();
    expect(state.calls.filter((c) => c === "POST /auth/register")).toHaveLength(2);
  });

  test("an address that is already registered gets the same answer", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/register");
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password", { exact: true }).fill("another long password");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
  });

  test("too many sign ups shows a specific message", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/register 429");
    const state = emptyState();
    state.forced["POST /auth/register"] = {
      status: 429,
      body: { message: "Too many attempts. Try again in a few minutes." },
    };
    await mockApi(page, state);
    await page.goto("/auth/register");
    await page.getByLabel("Email").fill("new@example.com");
    await page.getByLabel("Password", { exact: true }).fill("long enough password");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Too many attempts. Try again in a few minutes.")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue("new@example.com");
  });

  test("links between sign up and sign in, and Google is offered", async ({ page }) => {
    await mockApi(page, emptyState());
    await page.goto("/auth/login");
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/auth\/register$/);
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    await page.getByRole("link", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("fits the viewport with no horizontal scroll", async ({ page }) => {
    await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });
});

test.describe("session", () => {
  test("a signed-out visit to a protected page redirects to sign in, then returns to it", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("the root path leads to sign in when signed out", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/");
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("sign out calls the API, returns to sign in and the session is gone", async ({ page, expectResponse }) => {
    expectResponse("GET /auth/me 401");
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    expect(state.calls).toContain("POST /auth/logout");
    const status = await page.evaluate(() =>
      fetch("http://localhost:3000/api/auth/me", { credentials: "include" }).then((r) => r.status),
    );
    expect(status).toBe(401);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/login$/);
  });
});

test.describe("socket", () => {
  // Playwright does not report fully mocked sockets as "websocket" events, so the page records its own sockets.
  const watchSockets = (page: Page) =>
    page.addInitScript(() => {
      const Native = window.WebSocket;
      const log = { opened: 0, closed: 0, sent: [] as string[] };
      (window as unknown as { __wsLog: typeof log }).__wsLog = log;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (!String(url).includes("/socket.io/")) return;
          log.opened++;
          this.addEventListener("close", () => log.closed++);
          const send = this.send.bind(this);
          this.send = (data) => {
            log.sent.push(String(data));
            send(data);
          };
        }
      };
    });
  const readLog = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { __wsLog: { opened: number; closed: number; sent: string[] } }).__wsLog,
    );

  test("no socket is opened while signed out", async ({ page }) => {
    await mockApi(page, signedOut());
    await watchSockets(page);
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect((await readLog(page)).opened).toBe(0);
  });

  test("the socket connects after sign in and never sends a join", async ({ page }) => {
    await mockApi(page, signedOut());
    await watchSockets(page);
    await page.goto("/auth/login");
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect.poll(async () => (await readLog(page)).opened).toBe(1);
    await page.waitForTimeout(500);
    expect((await readLog(page)).sent.filter((p) => p.includes("join"))).toEqual([]);
  });

  test("the socket closes on sign out", async ({ page }) => {
    await mockApi(page, seededState());
    await watchSockets(page);
    await page.goto("/dashboard");
    await expect.poll(async () => (await readLog(page)).opened).toBe(1);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect.poll(async () => (await readLog(page)).closed).toBe(1);
  });
});

test.describe("@shots auth screenshots", () => {
  const snap = async (page: Page, name: string, project: string) => {
    await page.screenshot({ path: `e2e/screenshots/auth-${name}-light-${project}.png`, fullPage: true });
    await page.getByRole("button", { name: /switch to dark theme/i }).click();
    await page.screenshot({ path: `e2e/screenshots/auth-${name}-dark-${project}.png`, fullPage: true });
    await page.getByRole("button", { name: /switch to light theme/i }).click();
  };

  test("login, errors and banners", async ({ page, expectResponse }, testInfo) => {
    expectResponse("POST /auth/login 401");
    const project = testInfo.project.name;
    await mockApi(page, signedOut());

    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await snap(page, "login", project);

    await page.goto("/auth/login?verified=1");
    await expect(page.getByText("Your email is confirmed.")).toBeVisible();
    await snap(page, "login-verified", project);

    await page.goto("/auth/login?verified=0");
    await expect(page.getByText(/invalid or has expired/i)).toBeVisible();
    await snap(page, "login-link-expired", project);

    await page.goto("/auth/login");
    await fillLogin(page, EMAIL, "wrong password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Incorrect email or password.")).toBeVisible();
    await snap(page, "login-error", project);
  });

  test("register and check your email", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await snap(page, "register", project);

    await page.goto("/auth/register");
    await page.getByLabel(/^Name/).fill("Mika");
    await page.getByLabel("Email").fill("mika@example.com");
    await page.getByLabel("Password", { exact: true }).fill("too short");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Password must be at least 10 characters.")).toBeVisible();
    await snap(page, "register-error", project);

    await page.goto("/auth/register");
    await page.getByLabel("Email").fill("mika@example.com");
    await page.getByLabel("Password", { exact: true }).fill("ten characters!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await page.getByRole("button", { name: "Resend link" }).click();
    await expect(page.getByText(/sent again/i)).toBeVisible();
    await snap(page, "check-email", project);
  });
});
