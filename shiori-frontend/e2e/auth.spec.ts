import type { Page } from "@playwright/test";
import { ACCOUNT_ID, emptyState, mockApi, seededState, test, expect, type MockState } from "./helpers/mockApi";
import { settle } from "./helpers/settle";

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

const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_EMAIL = "bo@example.com";

/** Account A (asha, with mailboxes and mail) is signed in; account B (bo, empty) exists and can sign in. */
const twoAccounts = (): MockState => {
  const state = seededState();
  state.accounts.push({
    id: OTHER_ID,
    email: OTHER_EMAIL,
    password: PASSWORD,
    displayName: "Bo",
    verified: true,
    plan: "free",
  });
  return state;
};

/** Moves inside the running app (no reload), so in-memory state survives, like clicking a link would. */
const spaGo = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);

/** Holds every request matching `pattern` until `release()`, then lets the mock answer it. */
const hold = async (page: Page, pattern: string) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(pattern, async (route) => {
    await gate;
    await route.fallback();
  });
  return release;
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

  test("editing the field clears the error and its aria-invalid", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/login 401");
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await fillLogin(page, EMAIL, "not the password");
    await page.getByRole("button", { name: "Sign in" }).click();
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await password.pressSequentially("x");
    await expect(page.getByText("Incorrect email or password.")).toHaveCount(0);
    await expect(password).not.toHaveAttribute("aria-invalid", "true");
  });

  test("Enter in the password field signs in", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await page.getByLabel("Email").fill(EMAIL);
    const password = page.getByLabel("Password", { exact: true });
    await password.fill(PASSWORD);
    await password.press("Enter");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  // Every message has its line reserved: none of them moves the button, also with the longest ones at 390 px.
  const messages: Array<{ name: string; setup: (state: MockState, page: Page) => Promise<void> | void; text: string; response?: string }> = [
    { name: "wrong password", setup: () => undefined, text: "Incorrect email or password.", response: "POST /auth/login 401" },
    {
      name: "too many attempts",
      setup: (state) => {
        state.forced["POST /auth/login"] = { status: 429, body: { message: "Too many attempts. Try again in a few minutes." } };
      },
      text: "Too many attempts. Try again in a few minutes.",
      response: "POST /auth/login 429",
    },
    {
      name: "network failure",
      setup: async (_state, page) => {
        await page.route("**/api/auth/login", (route) => route.abort("connectionrefused"));
        page.removeAllListeners("requestfailed"); // the aborted request is the point of this case
      },
      text: "Could not reach Shiori. Check your connection.",
    },
    {
      name: "server error",
      setup: (state) => {
        state.forced["POST /auth/login"] = { status: 500, body: { message: "boom" } };
      },
      text: "Shiori had a problem. Try again in a moment.",
      response: "POST /auth/login 500",
    },
  ];
  for (const m of messages) {
    test(`${m.name}: the message fits its reserved line and nothing moves`, async ({ page, expectResponse }) => {
      if (m.response) expectResponse(m.response);
      const state = signedOut();
      await mockApi(page, state);
      await m.setup(state, page);
      await page.goto("/auth/login");
      const submit = page.getByRole("button", { name: "Sign in" });
      const google = page.getByRole("button", { name: "Continue with Google" });
      await fillLogin(page, EMAIL, "not the password");
      const before = { submit: (await submit.boundingBox())!.y, google: (await google.boundingBox())!.y };
      await submit.click();
      const alert = page.getByRole("alert").filter({ hasText: m.text });
      await expect(alert).toBeVisible();
      const lineHeight = await alert.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
      expect((await alert.boundingBox())!.height, "the message wrapped onto a second line").toBeLessThanOrEqual(lineHeight + 1);
      expect((await submit.boundingBox())!.y).toBe(before.submit);
      expect((await google.boundingBox())!.y).toBe(before.google);
    });
  }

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
    // The backend keeps the password with the new link, so the resend must carry it again.
    expect(state.bodies.find((b) => b.call === "POST /auth/register")?.body).toMatchObject({
      email: EMAIL,
      password: PASSWORD,
    });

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

  test("there is no Hina button unless the server offers it", async ({ page }) => {
    const { state } = await mockApi(page, signedOut());
    await page.goto("/auth/login");
    await expect.poll(() => state.calls).toContain("GET /auth/providers");
    await expect(page.getByRole("button", { name: "Continue with Hina" })).toHaveCount(0);
  });

  test("Continue with Hina goes to /api/auth/hina", async ({ page }) => {
    const { state } = await mockApi(page, signedOut({ hinaSignIn: true }));
    await page.goto("/auth/login");
    await page.getByRole("button", { name: "Continue with Hina" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(state.calls).toContain("GET /auth/hina");
  });

  test("?error=hina explains Hina sign in did not finish", async ({ page }) => {
    await mockApi(page, signedOut({ hinaSignIn: true }));
    await page.goto("/auth/login?error=hina");
    await expect(page.getByRole("alert").filter({ hasText: /Hina sign in did not finish/ })).toBeVisible();
  });

  test("Settings links a Hina account, says so once, and reports a refusal", async ({ page }) => {
    await mockApi(page, seededState({ hinaSignIn: true }));
    await page.goto("/settings");
    await page.getByRole("button", { name: "Link Hina account" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Hina is linked/ })).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole("button", { name: "Unlink Hina" }).click();
    await expect(page.getByRole("button", { name: "Link Hina account" })).toBeVisible();
    await page.goto("/settings?hina=taken");
    await expect(page.getByRole("alert").filter({ hasText: /already linked to another/ })).toBeVisible();
  });

  test("an unknown Hina user is asked before an account is created", async ({ page }) => {
    const { state } = await mockApi(page, signedOut({ hinaSignIn: true }));
    await page.goto("/auth/login?hina=new");
    expect(state.calls).not.toContain("POST /auth/hina/create");
    await page.getByRole("button", { name: "Create a new account" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(state.calls).toContain("POST /auth/hina/create");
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

test.describe("sign up wording", () => {
  test("a short password is said once, in the hint's own line, and nothing moves", async ({ page }) => {
    await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await page.getByLabel("Email").fill("new@example.com");
    await page.getByLabel("Password", { exact: true }).fill("too short");
    const submit = page.getByRole("button", { name: "Create account" });
    const before = (await submit.boundingBox())!.y;
    await submit.click();
    await expect(page.getByText("Password must be at least 10 characters.")).toHaveCount(1);
    await expect(page.getByText("At least 10 characters.", { exact: true })).toHaveCount(0);
    expect((await submit.boundingBox())!.y).toBe(before);
    await page.getByLabel("Password", { exact: true }).fill("long enough password");
    await expect(page.getByText("At least 10 characters.", { exact: true })).toBeVisible(); // the hint is back once it is fixed
    expect((await submit.boundingBox())!.y).toBe(before);
  });

  test("Use a different email looks like a link", async ({ page }) => {
    await mockApi(page, emptyState());
    await page.goto("/auth/register");
    await page.getByLabel("Email").fill("mika@example.com");
    await page.getByLabel("Password", { exact: true }).fill("ten characters!");
    await page.getByRole("button", { name: "Create account" }).click();
    const back = page.getByRole("button", { name: "Use a different email" });
    await expect(back).toBeVisible();
    expect(await back.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });
});

test.describe("session", () => {
  for (const target of ["/settings?x=1#y", "/emails?label=Finance"]) {
    test(`a signed-out visit to ${target} signs in and returns to exactly that page`, async ({ page }) => {
      await mockApi(page, signedOut());
      await page.goto(target);
      await expect(page).toHaveURL(/\/auth\/login$/);
      await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
      await fillLogin(page);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`http://localhost:5173${target}`);
      await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    });
  }

  test("a signed-out visit to the dashboard returns to the dashboard", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/login$/);
    await fillLogin(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("a signed-in visit to sign in or sign up lands on the dashboard", async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/auth/login");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/auth/register");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("the root path leads to sign in when signed out", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/");
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("sign out calls the API and returns to sign in; the next visit is signed out", async ({ page, expectResponse }) => {
    expectResponse("GET /auth/me 401");
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    expect(state.calls.filter((c) => c === "POST /auth/logout")).toHaveLength(1);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("a 401 from sign out counts as signed out", async ({ page, expectResponse }) => {
    expectResponse("POST /auth/logout 401");
    const { state } = await mockApi(page, seededState());
    state.forced["POST /auth/logout"] = { status: 401, body: { message: "Unauthorized" } };
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
  });

  test("when sign out fails the person stays signed in, is told, and can try again", async ({ page, expectResponse }, testInfo) => {
    expectResponse("POST /auth/logout 500");
    const { state } = await mockApi(page, seededState());
    state.forced["POST /auth/logout"] = { status: 500, body: { message: "boom" } };
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Could not sign out. Check your connection and try again." }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.screenshot({ path: `e2e/screenshots/auth-signout-failed-${testInfo.project.name}.png` });
    expect(state.sessionAccountId).toBe(ACCOUNT_ID);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
    await expect(page.getByRole("main")).toContainText("Dashboard"); // still the signed-in app

    delete state.forced["POST /auth/logout"];
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    expect(state.sessionAccountId).toBeNull();
  });

  test("when sign out cannot reach the server the person stays signed in", async ({ page }) => {
    await mockApi(page, seededState());
    await page.route("**/api/auth/logout", (route) => route.abort("connectionrefused"));
    page.removeAllListeners("requestfailed"); // the aborted request is the point of this case
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not sign out." })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe("one account's data never shows for the next", () => {
  // Account B has no mailboxes, so its dashboard is the empty state: nothing of account A may be on it.
  const dashboardNumbers = (page: Page) => page.getByText("Connect your first mailbox").first();

  test("sign out, then sign in as another account", async ({ page }) => {
    const { state } = await mockApi(page, twoAccounts());
    await page.goto("/dashboard");
    // Account A: dashboard counts and a label list.
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();
    await spaGo(page, "/labels");
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);

    // Account B's answers are held, so anything left in memory from A would be on screen right now.
    const releaseDashboard = await hold(page, "**/api/email/dashboard");
    const releaseLabels = await hold(page, "**/api/labels");
    await fillLogin(page, OTHER_EMAIL);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(OTHER_EMAIL)).toHaveCount(1); // shown from 640 px up, in the DOM always
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
    await expect(page.getByText("asha@example.com")).toHaveCount(0); // none of account A's mailboxes

    await spaGo(page, "/labels");
    await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
    await expect(page.getByText("asha@example.com")).toHaveCount(0);

    releaseLabels();
    await expect(page.getByText("No labels yet")).toBeVisible();
    releaseDashboard();
    await spaGo(page, "/dashboard");
    await expect(dashboardNumbers(page)).toBeVisible();
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
    expect(state.sessionAccountId).toBe(OTHER_ID);
  });

  test("the session expires, then another account signs in", async ({ page, expectResponse }) => {
    expectResponse("GET /connections 401");
    const { state } = await mockApi(page, twoAccounts());
    await page.goto("/dashboard");
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();

    // The server forgets the session; the next call the app makes finds out.
    state.sessionAccountId = null;
    // The 401 can send the app to the sign-in page before this call has returned: that navigation is the point, not an error.
    await spaGo(page, "/settings").catch((err: Error) => {
      if (!/Execution context was destroyed/.test(err.message)) throw err;
    });
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();

    const releaseDashboard = await hold(page, "**/api/email/dashboard");
    await fillLogin(page, OTHER_EMAIL);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/settings$/); // back to where it was going
    await spaGo(page, "/dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
    await expect(page.getByText("asha@example.com")).toHaveCount(0);
    releaseDashboard();
    await expect(dashboardNumbers(page)).toBeVisible();
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
  });
});

test.describe("unknown paths", () => {
  test("a signed-in visit to an unknown path lands on the dashboard", async ({ page }) => {
    await mockApi(page, seededState());
    await page.goto("/no/such/page?x=1");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await spaGo(page, "/also-nothing");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("signed out, an unknown path ends on the sign in page", async ({ page }) => {
    await mockApi(page, signedOut());
    await page.goto("/no/such/page");
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to Shiori" })).toBeVisible();
  });
});

test.describe("a late 401 belongs to the session that sent it", () => {
  test("account A's slow request fails with 401 after B signed in: B stays signed in", async ({ page, expectResponse }) => {
    expectResponse("GET /labels 401");
    const { state } = await mockApi(page, twoAccounts());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/labels", async (route) => {
      await gate; // A's request is on its way; the server answers only after B has signed in
      await route.fulfill({ status: 401, json: { message: "Unauthorized" } });
    });

    await page.goto("/labels"); // A asks for its labels and waits
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    await fillLogin(page, OTHER_EMAIL);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(state.sessionAccountId).toBe(OTHER_ID);

    const late = page.waitForResponse((r) => r.url().endsWith("/api/labels") && r.status() === 401);
    release();
    await late;
    await settle(page);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByText(OTHER_EMAIL)).toHaveCount(1);
  });

  test("a 401 for the signed-in account's own request still ends its session", async ({ page, expectResponse }) => {
    expectResponse("GET /connections 401");
    const { state } = await mockApi(page, twoAccounts());
    await page.goto("/dashboard");
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();
    state.sessionAccountId = null;
    await spaGo(page, "/settings").catch((err: Error) => {
      if (!/Execution context was destroyed/.test(err.message)) throw err;
    });
    await expect(page).toHaveURL(/\/auth\/login$/);
  });
});

test.describe("another tab changes the session", () => {
  /** Makes the app believe the throttle window has passed, without touching its timers. */
  const later = (page: Page) =>
    page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 60_000;
    });
  const tabBack = (page: Page) =>
    page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
  const meCalls = (calls: string[]) => calls.filter((c) => c === "GET /auth/me").length;

  test("another tab signed out: coming back to this one sends it to sign in", async ({ page }) => {
    const { state } = await mockApi(page, twoAccounts());
    await page.goto("/dashboard");
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();
    state.sessionAccountId = null;
    await later(page);
    await tabBack(page);
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
  });

  test("another tab signed in as someone else: this tab forgets the old account", async ({ page }) => {
    const { state } = await mockApi(page, twoAccounts());
    await page.goto("/dashboard");
    await expect(page.getByText("Finance", { exact: true })).toBeVisible();
    state.sessionAccountId = OTHER_ID;
    await later(page);
    await tabBack(page);
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByText("Finance", { exact: true })).toHaveCount(0);
    await expect(page.getByText("asha@example.com")).toHaveCount(0);
  });

  test("the same account: nothing changes, and a burst of events asks the server once", async ({ page }) => {
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    const before = meCalls(state.calls);
    await later(page);
    for (let i = 0; i < 4; i++) await tabBack(page);
    await expect.poll(() => meCalls(state.calls)).toBe(before + 1);
    await settle(page);
    expect(meCalls(state.calls)).toBe(before + 1);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  });

  test("a failed check (server error) does not sign anyone out", async ({ page, expectResponse }) => {
    expectResponse("GET /auth/me 500");
    const { state } = await mockApi(page, seededState());
    await page.goto("/dashboard");
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    state.forced["GET /auth/me"] = { status: 500, body: { message: "boom" } };
    const before = meCalls(state.calls);
    await later(page);
    await tabBack(page);
    await expect.poll(() => meCalls(state.calls)).toBe(before + 1);
    await settle(page);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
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
    await settle(page);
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
    await expect.poll(async () => (await readLog(page)).sent.length).toBeGreaterThan(0); // the connect packet went out
    await settle(page);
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
    test.slow(); // several pages and screenshots in one test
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
    test.slow(); // several pages and screenshots in one test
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
