import type { Locator, Page } from "@playwright/test";
import {
  ACCOUNT_ID,
  CONN_A,
  CONN_B,
  defaultSchedule,
  mockApi,
  seededState,
  test,
  expect,
  type MockConnection,
  type MockState,
} from "./helpers/mockApi";
import { settle } from "./helpers/settle";
import { smallTargets } from "./helpers/touch";

// Connections in Settings: list, add, reconnect, remove and the per-connection schedule, against the mocked API
// (shapes copied from Backend connectionController, connectionService and scheduleService).

const A = "asha@example.com";
const B = "studio@example.com";

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The seeded account without any connection. */
const nobody = () => seededState({ connections: [], emails: [] });

/** The ledger row of one mailbox. */
const row = (page: Page, address: string): Locator => page.getByRole("listitem").filter({ hasText: address });

const removeButton = (page: Page, address: string) => page.getByRole("button", { name: `Remove ${address}` });

const makeConnection = (n: number, accountId = ACCOUNT_ID): MockConnection => ({
  id: `${n.toString(16).repeat(8)}-0000-4000-8000-${n.toString(16).repeat(12)}`,
  accountId,
  provider: "gmail",
  address: `box${n}@example.com`,
  status: "active",
  schedule: defaultSchedule(),
  isRunning: false,
  lastProcessedAt: null,
});

const open = async (page: Page, state: MockState = seededState(), path = "/settings") => {
  const api = await mockApi(page, state);
  await page.goto(path);
  return api;
};

test.describe("connections list", () => {
  test("the page has one h1 and a Connections section", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Connections" })).toBeVisible();
  });

  test("no connections: empty state with a primary Add Gmail mailbox", async ({ page }) => {
    await open(page, nobody());
    await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
    const add = page.getByRole("button", { name: "Add Gmail mailbox" });
    await expect(add).toHaveCount(1);
    await expect(add).toBeVisible();
  });

  test("while loading it says what is loading", async ({ page }) => {
    await mockApi(page, seededState());
    await page.route("**/api/connections", async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.fallback();
    });
    await page.goto("/settings");
    await expect(page.getByText("Loading mailboxes")).toBeAttached();
    await expect(row(page, A)).toBeVisible();
    await expect(page.getByText("Loading mailboxes")).toHaveCount(0);
  });

  test("each connection shows its address, status and last processed time", async ({ page }) => {
    await open(page);
    const a = row(page, A);
    await expect(a.getByText("Connected", { exact: true })).toBeVisible();
    // relative text, with the absolute time in the title
    const time = a.locator("time");
    await expect(time).toHaveText(/42 minutes ago/);
    const title = await time.getAttribute("title");
    expect(title).toBeTruthy();
    expect(title).toMatch(/\d{4}/);

    const b = row(page, B);
    await expect(b.getByText("Needs reconnect", { exact: true })).toBeVisible();
    await expect(b.locator("time")).toHaveText(/1 day ago|30 hours ago|yesterday/i);
    // a warning icon sits next to the words (never colour alone)
    await expect(b.locator('svg[class*="lucide-triangle-alert"], svg[class*="lucide-alert-triangle"]').first()).toBeVisible();
  });

  test("a mailbox that never ran says so", async ({ page }) => {
    await open(page, seededState({ connections: [makeConnection(1)] }));
    await expect(row(page, "box1@example.com")).toContainText("Not processed yet");
  });

  test("Reconnect appears only on a connection that needs it", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: `Reconnect ${B}` })).toBeVisible();
    await expect(page.getByRole("button", { name: `Reconnect ${A}` })).toHaveCount(0);
  });

  test("two mailboxes never share a colour, up to eight", async ({ page }) => {
    const eight = Array.from({ length: 8 }, (_, i) => makeConnection(i + 1));
    await open(page, seededState({ connections: eight, emails: [] }));
    const inks: string[] = [];
    for (const c of eight) {
      const chip = row(page, c.address).locator("[style*='--chip-ink']").first();
      inks.push(await chip.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--chip-ink")));
    }
    expect(new Set(inks).size).toBe(8);
  });

  test("the ninth mailbox starts the palette over without error", async ({ page }) => {
    const nine = Array.from({ length: 9 }, (_, i) => makeConnection(i + 1));
    await open(page, seededState({ connections: nine, emails: [] }));
    await expect(page.getByRole("listitem").filter({ hasText: "box9@example.com" })).toBeVisible();
    const first = await row(page, "box1@example.com").locator("[style*='--chip-ink']").first().evaluate((el) => (el as HTMLElement).style.getPropertyValue("--chip-ink"));
    const ninth = await row(page, "box9@example.com").locator("[style*='--chip-ink']").first().evaluate((el) => (el as HTMLElement).style.getPropertyValue("--chip-ink"));
    expect(ninth).toBe(first);
  });
});

test.describe("add a Gmail mailbox", () => {
  test("Add Gmail mailbox goes to the backend start URL, then confirms the new address once", async ({ page }) => {
    const { state } = await open(page, nobody());
    const started = page.waitForRequest((r) => r.url() === "http://localhost:3000/api/connections/google/start");
    await page.getByRole("button", { name: "Add Gmail mailbox" }).click();
    await started;
    await expect(page).toHaveURL(/\/settings$/); // the query is stripped
    expect(state.calls).toContain("GET /connections/google/start");
    const notice = page.getByRole("status").filter({ hasText: "new-1@example.com" });
    await expect(notice).toContainText("connected");
    await expect(row(page, "new-1@example.com")).toBeVisible();
    // one time only
    await page.reload();
    await expect(row(page, "new-1@example.com")).toBeVisible();
    await expect(page.getByText(/is connected/)).toHaveCount(0);
  });

  test("with mailboxes listed there is still exactly one Add Gmail mailbox action", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Add Gmail mailbox" })).toHaveCount(1);
  });

  test("?connected=<id> confirms by address and the query is removed", async ({ page }) => {
    await open(page, seededState(), `/settings?connected=${CONN_A}`);
    await expect(page.getByRole("status").filter({ hasText: A })).toContainText("connected");
    await expect(page).toHaveURL(/\/settings$/);
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: "connected" })).toHaveCount(0);
  });

  test("removing ?connected and ?error from the address keeps every other query parameter", async ({ page }) => {
    await open(page, seededState(), `/settings?connected=${CONN_A}&error=already_connected&keep=1`);
    await expect(row(page, A)).toBeVisible();
    await expect(page).toHaveURL(/\/settings\?keep=1$/);
  });

  test("?connected=<id not in the list> (forged or stale) says nothing and is removed from the address", async ({ page }) => {
    await open(page, seededState(), "/settings?connected=cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    await expect(row(page, A)).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByText("connected", { exact: false }).filter({ hasText: /is connected|Mailbox connected/ })).toHaveCount(0);
  });

  const cases: Array<[string, string, string]> = [
    [
      "already_connected",
      "That mailbox is already connected",
      "A Gmail address can belong to one Shiori account only. Connect a different address, or remove it from the account that has it first.",
    ],
    [
      "address_mismatch",
      "That is a different address",
      "Sign in to Google with the same address as the mailbox you are reconnecting. To use another address, add it as a new mailbox.",
    ],
    ["email_unverified", "Google has not verified that address", "Verify the address with Google, then add the mailbox again."],
    [
      "state",
      "That attempt expired",
      "Connecting has to finish within ten minutes in the same browser. Start again with Add Gmail mailbox.",
    ],
    [
      "google_failed",
      "Google did not finish connecting the mailbox",
      "Try again. If it keeps failing, check your connection and reload the page.",
    ],
    [
      "no_refresh_token",
      "Google did not grant lasting access",
      "Remove Shiori under third-party access in your Google account permissions, then add the mailbox again.",
    ],
    [
      "missing_scope",
      "Mail access was not granted",
      "Shiori needs permission to read and organize this mailbox. Add it again and allow access on Google's screen.",
    ],
    [
      "not_found",
      "That mailbox is no longer connected",
      "It was removed before Google finished. Add it again if you still want it.",
    ],
  ];
  for (const [code, title, next] of cases) {
    test(`?error=${code} says what happened and what to do`, async ({ page }) => {
      await open(page, seededState(), `/settings?error=${code}`);
      const alert = page.getByRole("alert");
      await expect(alert.getByText(title, { exact: true })).toBeVisible();
      await expect(alert.getByText(next, { exact: true })).toBeVisible();
      await expect(page).toHaveURL(/\/settings$/);
      await page.reload();
      await expect(page.getByRole("alert")).toHaveCount(0);
    });
  }

  for (const code of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    test(`?error=${code} (an inherited property name) gets the generic message`, async ({ page }) => {
      await open(page, seededState(), `/settings?error=${code}`);
      await expect(page.getByRole("alert").getByText("The connection did not finish", { exact: true })).toBeVisible();
      await expect(page.getByRole("alert").getByText("Nothing was changed. Try Add Gmail mailbox again.", { exact: true })).toBeVisible();
    });
  }

  test("an unknown error code gets a generic message", async ({ page }) => {
    await open(page, seededState(), "/settings?error=whatever_new");
    await expect(page.getByRole("alert")).toContainText("The connection did not finish");
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("the return notices can be dismissed", async ({ page }) => {
    await open(page, seededState(), "/settings?error=already_connected");
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("an already connected mailbox: Google round trip ends in the specific message", async ({ page }) => {
    const { state } = await open(page, nobody());
    state.connectError = "already_connected";
    await page.getByRole("button", { name: "Add Gmail mailbox" }).click();
    await expect(page.getByRole("alert")).toContainText(/already connected/i);
    await expect(page).toHaveURL(/\/settings$/);
  });
});

test.describe("reconnect", () => {
  test("Reconnect posts to the connection and follows the returned url", async ({ page }) => {
    const { state } = await open(page);
    await page.getByRole("button", { name: `Reconnect ${B}` }).click();
    // the mock's Google sends the person back to Settings, connected
    await expect(page.getByRole("status").filter({ hasText: B })).toContainText("connected", { timeout: 15_000 }); // a full page load
    expect(state.calls).toContain(`POST /connections/${CONN_B}/reconnect`);
    await expect(row(page, B).getByText("Connected", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Reconnect ${B}` })).toHaveCount(0);
  });

  test("the address Google returned is not the mailbox: the message says so", async ({ page }) => {
    const { state } = await open(page);
    state.connectError = "address_mismatch";
    await page.getByRole("button", { name: `Reconnect ${B}` }).click();
    await expect(page.getByRole("alert")).toContainText(/different address/i);
    await expect(row(page, B).getByText("Needs reconnect", { exact: true })).toBeVisible();
  });

  test("a failed reconnect request says so and stays on the page", async ({ page, expectResponse }) => {
    expectResponse(`POST /connections/${CONN_B}/reconnect 500`);
    const { state } = await open(page);
    state.forced[`POST /connections/${CONN_B}/reconnect`] = { status: 500, body: { message: "boom" } };
    await page.getByRole("button", { name: `Reconnect ${B}` }).click();
    await expect(page.getByRole("alert")).toContainText(/Could not start/i);
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("button", { name: `Reconnect ${B}` })).toBeEnabled();
  });
});

test.describe("reconnect safety", () => {
  for (const url of ["https://evil.example/o/oauth2/v2/auth", "http://accounts.google.com/o/oauth2/v2/auth", "javascript:alert(1)", "https://accounts.google.com.evil.example/x", ""]) {
    test(`a returned url of ${url || "nothing"} is refused: notice, no navigation`, async ({ page }) => {
      const { state } = await open(page);
      state.forced[`POST /connections/${CONN_B}/reconnect`] = { status: 200, body: { url } };
      const requested: string[] = [];
      page.on("request", (r) => {
        if (r.isNavigationRequest()) requested.push(r.url());
      });
      await page.getByRole("button", { name: `Reconnect ${B}` }).click();
      await expect(page.getByRole("alert")).toContainText("Could not start the reconnect");
      await expect(page).toHaveURL(/\/settings$/);
      expect(requested).toEqual([]);
      await expect(page.getByRole("button", { name: `Reconnect ${B}` })).toBeEnabled();
    });
  }

  test("a restored page (back/forward cache) resets a busy Reconnect button", async ({ page }) => {
    await open(page);
    await page.route("https://accounts.google.com/**", (route) => route.abort("aborted")); // the trip to Google does not finish: the button stays busy
    await page.getByRole("button", { name: `Reconnect ${B}` }).click();
    await expect(row(page, B).getByRole("button", { name: "Opening Google" })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect(row(page, B).getByRole("button", { name: `Reconnect ${B}` })).toBeVisible();
  });
});

test.describe("sign out while a save is in flight", () => {
  test("the late answer does not leak into the next account", async ({ page, expectResponse }) => {
    // The late PUT reaches the mock after the second account signed in, which does not own this connection.
    expectResponse(`PUT /schedule/${CONN_A} 404`);
    const state = seededState();
    const second = "22222222-2222-4222-8222-222222222222";
    state.accounts.push({
      id: second,
      email: "ben@example.com",
      password: "another long password",
      displayName: "Ben",
      verified: true,
      plan: "free",
    });
    state.connections.push({ ...makeConnection(5, second), address: "ben.work@example.com" });
    await open(page, state);
    await row(page, A).getByRole("button", { name: /^Schedule/ }).click();
    await expect(row(page, A).getByLabel("Every", { exact: true })).toBeVisible();
    // The PUT is held until the test lets it go, then answered through the mock like any other.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let answered!: () => void;
    const lateAnswer = new Promise<void>((resolve) => (answered = resolve));
    await page.route(`**/api/schedule/${CONN_A}`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await gate;
      await route.fallback();
      answered();
    });
    await row(page, A).getByLabel("Every", { exact: true }).fill("5");
    await row(page, A).getByRole("button", { name: "Save schedule" }).click();
    await page.getByRole("button", { name: "Sign out" }).click(); // the PUT is still on its way
    await expect(page).toHaveURL(/\/auth\/login/);
    await page.evaluate((needle) => {
      const w = window as unknown as { __leak: boolean };
      w.__leak = false;
      new MutationObserver(() => {
        if (document.body.innerText.includes(needle)) w.__leak = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }, A);
    await page.getByLabel("Email").fill("ben@example.com");
    await page.getByLabel("Password", { exact: true }).fill("another long password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    release(); // the late answer arrives now
    await lateAnswer;
    await settle(page); // and the page has had its turn to (wrongly) use it
    await page.evaluate(() => {
      history.pushState({}, "", "/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(row(page, "ben.work@example.com")).toBeVisible();
    await expect(page.getByText(A)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __leak: boolean }).__leak)).toBe(false);
  });
});

test.describe("remove", () => {
  test("the dialog names the address and what is deleted, and Esc cancels with focus back on the button", async ({
    page,
  }) => {
    const { state } = await open(page);
    const trigger = removeButton(page, B);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading")).toContainText(B);
    await expect(dialog).toContainText(
      `Shiori deletes the stored emails and results for ${B} and asks Google to revoke its access. Your labels stay. Nothing is deleted in Gmail itself. This cannot be undone.`,
    );
    await expect(dialog.getByRole("button", { name: "Remove mailbox" })).toBeVisible();
    // focus starts on the safe choice
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(state.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    await expect(row(page, B)).toBeVisible();
  });

  test("Tab stays inside the dialog and the page behind is inert", async ({ page }) => {
    await open(page);
    await removeButton(page, B).click();
    const dialog = page.getByRole("dialog");
    const seen = new Set<string>();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
      expect(inside).toBe(true);
      seen.add((await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "")) as string);
    }
    expect([...seen].sort()).toEqual(["Cancel", "Close", "Remove mailbox"].sort());
    await expect(dialog).toBeVisible();
  });

  test("Cancel closes without calling the API", async ({ page }) => {
    const { state } = await open(page);
    await removeButton(page, A).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(state.calls.some((c) => c.startsWith("DELETE"))).toBe(false);
    await expect(removeButton(page, A)).toBeFocused();
  });

  test("confirming deletes, updates the list without a reload and moves focus to the Connections heading", async ({
    page,
  }) => {
    const { state } = await open(page);
    await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
    await removeButton(page, B).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove mailbox" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(state.calls).toContain(`DELETE /connections/${CONN_B}`);
    await expect(row(page, B)).toHaveCount(0);
    await expect(row(page, A)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: B })).toContainText(`${B} was removed`);
    await expect(page.getByRole("heading", { level: 2, name: "Connections" })).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true); // no reload
  });

  test("removing the last mailbox shows the empty state", async ({ page }) => {
    await open(page, seededState({ connections: [makeConnection(1)], emails: [] }));
    await removeButton(page, "box1@example.com").click();
    await page.getByRole("button", { name: "Remove mailbox" }).click();
    await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
  });

  test("a failed delete that did not happen keeps the dialog open, says it could not confirm, and a retry works", async ({
    page,
    expectResponse,
  }) => {
    expectResponse(`DELETE /connections/${CONN_B} 500`);
    const { state } = await open(page);
    state.forced[`DELETE /connections/${CONN_B}`] = { status: 500, body: { message: "Internal error" } };
    await removeButton(page, B).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Remove mailbox" }).click();
    await expect(dialog.getByRole("alert")).toContainText("We could not confirm the removal. Reload to check, then try again.");
    await expect(dialog.getByRole("alert")).not.toContainText("Nothing was deleted");
    await expect(dialog).toBeVisible();
    await expect(row(page, B)).toBeVisible();
    expect(state.calls.filter((c) => c === "GET /connections").length).toBeGreaterThanOrEqual(2); // it asked the server
    delete state.forced[`DELETE /connections/${CONN_B}`];
    await dialog.getByRole("button", { name: "Remove mailbox" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row(page, B)).toHaveCount(0);
  });

  test("a delete whose answer was an error but which did happen closes the dialog with the removed notice", async ({
    page,
    expectResponse,
  }) => {
    expectResponse(`DELETE /connections/${CONN_B} 500`);
    const { state } = await open(page);
    state.forced[`DELETE /connections/${CONN_B}`] = { status: 500, body: { message: "Internal error" } };
    await expect(row(page, B)).toBeVisible();
    await removeButton(page, B).click();
    state.connections = state.connections.filter((c) => c.id !== CONN_B); // the server did delete it, the answer was lost
    await page.getByRole("dialog").getByRole("button", { name: "Remove mailbox" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, B)).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: `${B} was removed` })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Connections" })).toBeFocused();
  });

  test("Esc, the scrim and Close are ignored while the delete is in flight, and a double click sends one DELETE", async ({
    page,
  }) => {
    const { state } = await open(page);
    // The DELETE is held open until the test releases it, so every attempt to close happens while it is in flight
    // (a fixed delay raced the scrim click on a slow machine).
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/connections/${CONN_B}`, async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      await gate;
      return route.fallback();
    });
    await removeButton(page, B).click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Remove mailbox" });
    await confirm.dblclick();
    await expect(dialog.getByRole("button", { name: "Removing mailbox" })).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Close" }).click(); // ignored while removing
    await page.mouse.click(5, 5); // the scrim
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    release();
    await expect(dialog).toHaveCount(0); // closes by itself once the delete is answered
    await expect(row(page, B)).toHaveCount(0);
    expect(state.calls.filter((c) => c.startsWith("DELETE"))).toEqual([`DELETE /connections/${CONN_B}`]);
  });

  test("a connection that is already gone (404) leaves the list correct", async ({ page, expectResponse }) => {
    expectResponse(`DELETE /connections/${CONN_B} 404`);
    const { state } = await open(page);
    await expect(row(page, B)).toBeVisible();
    state.connections = state.connections.filter((c) => c.id !== CONN_B); // removed elsewhere meanwhile
    await removeButton(page, B).click();
    await page.getByRole("button", { name: "Remove mailbox" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, B)).toHaveCount(0);
  });

  test("keyboard only: add a mailbox, then remove it", async ({ page }) => {
    const { state } = await open(page, seededState({ connections: [makeConnection(1)], emails: [] }));
    const tabTo = async (name: RegExp | string) => {
      for (let i = 0; i < 40; i++) {
        const label = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          return el?.getAttribute("aria-label") ?? el?.textContent?.trim() ?? "";
        });
        if (typeof name === "string" ? label === name : name.test(label)) return;
        await page.keyboard.press("Tab");
      }
      throw new Error(`Tab never reached ${name}`);
    };
    const startFromSignOut = () => page.getByRole("button", { name: "Sign out" }).focus(); // a real control just before <main>
    await startFromSignOut();
    await tabTo("Add Gmail mailbox");
    await page.keyboard.press("Enter");
    await expect(row(page, "new-2@example.com")).toBeVisible();
    expect(state.calls).toContain("GET /connections/google/start");

    await startFromSignOut();
    await tabTo("Remove new-2@example.com");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Tab"); // Cancel -> Remove mailbox
    await expect(page.getByRole("button", { name: "Remove mailbox" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row(page, "new-2@example.com")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "Connections" })).toBeFocused();
  });
});

test.describe("schedule", () => {
  const disclose = async (page: Page, address: string) => {
    const r = row(page, address);
    const toggle = r.getByRole("button", { name: /^Schedule/ });
    await toggle.click();
    return { r, toggle };
  };
  const putBodies = (state: MockState, id: string) =>
    state.bodies.filter((b) => b.call === `PUT /schedule/${id}`).map((b) => b.body);

  test("the summary line says when it runs and the editor opens from it", async ({ page }) => {
    await open(page);
    const a = row(page, A);
    await expect(a.getByRole("button", { name: /^Schedule/ })).toContainText("every hour");
    await expect(row(page, B).getByRole("button", { name: /^Schedule/ })).toContainText("off");
    const { toggle } = await disclose(page, A);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(a.getByLabel("Every", { exact: true })).toHaveValue("1");
    await expect(a.getByLabel("Unit")).toHaveValue("hours");
  });

  test("saves an interval through PUT /schedule/:id and shows the saved state", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    await r.getByLabel("Unit").selectOption("minutes");
    await r.getByLabel("Every", { exact: true }).fill("30");
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByRole("status").filter({ hasText: "Schedule saved" })).toBeVisible();
    expect(putBodies(state, CONN_A)).toEqual([{ enabled: true, type: "interval", intervalMinutes: 30 }]);
    expect(state.calls).toContain(`GET /schedule/${CONN_A}`);
    await expect(r.getByRole("button", { name: /^Schedule/ })).toContainText("every 30 minutes");
    // editing again clears the saved mark
    await r.getByLabel("Every", { exact: true }).fill("45");
    await expect(r.getByText("Schedule saved")).toHaveCount(0);
  });

  test("saves a daily schedule: always every day, with a time that is labelled IST", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    await r.getByLabel("Unit").selectOption("days");
    // there is no count to choose: the field shows 1, is disabled and says why
    const every = r.getByLabel("Every", { exact: true });
    await expect(every).toHaveValue("1");
    await expect(every).toBeDisabled();
    await expect(r.getByText("Daily runs happen every day.")).toBeVisible();
    await expect(r.getByLabel("Run at (IST, UTC+05:30)")).toBeVisible();
    await r.getByLabel("Run at").fill("08:30");
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByText("Schedule saved")).toBeVisible();
    expect(putBodies(state, CONN_A)).toEqual([
      { enabled: true, type: "daily", dailyInterval: 1, dailyTime: "08:30" },
    ]);
    await expect(r.getByRole("button", { name: /^Schedule/ })).toContainText("every day at 08:30 IST (UTC+05:30)");
    await expect(r.getByRole("button", { name: /^Schedule/ })).not.toContainText(/every \d+ days/);
  });

  test("a stored dailyInterval above 1 is shown as every day and saved as 1", async ({ page }) => {
    const state = seededState();
    state.connections[0].schedule = defaultSchedule({ enabled: true, type: "daily", dailyInterval: 3, dailyTime: "07:15" });
    await open(page, state);
    const { r } = await disclose(page, A);
    const toggle = r.getByRole("button", { name: /^Schedule/ });
    await expect(toggle).toContainText("every day at 07:15 IST (UTC+05:30)");
    await expect(toggle).not.toContainText("3 days");
    await expect(r.getByLabel("Unit")).toHaveValue("days");
    await expect(r.getByLabel("Every", { exact: true })).toHaveValue("1");
    await expect(r.getByLabel("Run at")).toHaveValue("07:15");
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByText("Schedule saved")).toBeVisible();
    expect(putBodies(state, CONN_A)).toEqual([
      { enabled: true, type: "daily", dailyInterval: 1, dailyTime: "07:15" },
    ]);
  });

  test("leaving days for hours starts again from 1, and the count field is editable again", async ({ page }) => {
    await open(page);
    const { r } = await disclose(page, A);
    await r.getByLabel("Unit").selectOption("days");
    await r.getByLabel("Unit").selectOption("hours");
    const every = r.getByLabel("Every", { exact: true });
    await expect(every).toBeEnabled();
    await expect(every).toHaveValue("1");
    await expect(r.getByText("Daily runs happen every day.")).toHaveCount(0);
    await expect(r.getByLabel("Run at")).toHaveCount(0);
  });

  test("turning automation on and off", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, B);
    await expect(r.getByLabel("Every", { exact: true })).toBeDisabled();
    await r.getByLabel("Process this mailbox automatically").check();
    await expect(r.getByLabel("Every", { exact: true })).toBeEnabled();
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByText("Schedule saved")).toBeVisible();
    expect(putBodies(state, CONN_B)[0]).toMatchObject({ enabled: true, type: "interval" });
    await r.getByLabel("Process this mailbox automatically").uncheck();
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByRole("button", { name: /^Schedule/ })).toContainText("off");
    expect(putBodies(state, CONN_B)[1]).toEqual({ enabled: false });
  });

  const invalid: Array<[string, string, string, RegExp]> = [
    ["minutes", "0", "minutes", /1 to 10080/],
    ["minutes", "10081", "minutes", /1 to 10080/],
    ["minutes", "1.5", "minutes", /whole number/],
    ["minutes", "", "minutes", /whole number/],
    ["hours", "169", "hours", /1 to 168/],
  ];
  for (const [unit, value, , message] of invalid) {
    test(`rejects ${value || "an empty value"} ${unit} before sending`, async ({ page }) => {
      const { state } = await open(page);
      const { r } = await disclose(page, A);
      await r.getByLabel("Unit").selectOption(unit);
      await r.getByLabel("Every", { exact: true }).fill(value);
      await r.getByRole("button", { name: "Save schedule" }).click();
      const field = r.getByLabel("Every", { exact: true });
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(r.getByText(message)).toBeVisible();
      expect(putBodies(state, CONN_A)).toEqual([]);
    });
  }

  test("the bounds themselves are accepted", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    await r.getByLabel("Unit").selectOption("minutes");
    for (const v of ["1", "10080"]) {
      await r.getByLabel("Every", { exact: true }).fill(v);
      await r.getByRole("button", { name: "Save schedule" }).click();
      await expect(r.getByText("Schedule saved")).toBeVisible();
    }
    await r.getByLabel("Unit").selectOption("hours");
    for (const v of ["1", "168"]) {
      await r.getByLabel("Every", { exact: true }).fill(v);
      await r.getByRole("button", { name: "Save schedule" }).click();
      await expect(r.getByText("Schedule saved")).toBeVisible();
    }
    expect(putBodies(state, CONN_A).map((b) => b.intervalMinutes)).toEqual([1, 10080, 60, 10080]);
  });

  test("a daily schedule needs a time", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    await r.getByLabel("Unit").selectOption("days");
    await r.getByLabel("Run at").fill("");
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByText(/time like 09:30/i)).toBeVisible();
    expect(putBodies(state, CONN_A)).toEqual([]);
  });

  test("a 400 from the server shows its message inline and the form stays usable", async ({ page, expectResponse }) => {
    expectResponse(`PUT /schedule/${CONN_A} 400`);
    const { state } = await open(page);
    state.forced[`PUT /schedule/${CONN_A}`] = {
      status: 400,
      body: { message: "intervalMinutes must be a whole number from 1 to 10080" },
    };
    const { r } = await disclose(page, A);
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(r.getByRole("alert")).toContainText("intervalMinutes must be a whole number from 1 to 10080");
    await expect(r.getByRole("button", { name: "Save schedule" })).toBeEnabled();
    await expect(r.getByText("Schedule saved")).toHaveCount(0);
  });

  test("the schedule of a connection removed elsewhere (404) says so", async ({ page, expectResponse }) => {
    expectResponse(`PUT /schedule/${CONN_A} 404`);
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    state.connections = state.connections.filter((c) => c.id !== CONN_A);
    await r.getByRole("button", { name: "Save schedule" }).click();
    await expect(page.getByRole("status").filter({ hasText: /no longer connected/i })).toBeVisible();
    await expect(row(page, A)).toHaveCount(0);
  });

  test("the button is disabled and busy while saving", async ({ page }) => {
    await open(page);
    const { r } = await disclose(page, A);
    // The save is held until the test lets it go, so "while saving" lasts exactly as long as the assertions need.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/api/schedule/${CONN_A}`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await released;
      return route.fallback();
    });
    const save = r.getByRole("button", { name: /Sav(e|ing) schedule/ });
    await save.click();
    await expect(save).toHaveAttribute("aria-busy", "true");
    const every = r.getByLabel("Every", { exact: true });
    await expect(every).toHaveAttribute("readonly", "");
    await expect(r.getByLabel("Unit")).toBeDisabled(); // aria-disabled while saving
    release();
    await expect(r.getByText("Schedule saved")).toBeVisible();
    await expect(every).not.toHaveAttribute("readonly", "");
  });

  test("Enter in Every saves and keeps the focus there", async ({ page }) => {
    const { state } = await open(page);
    const { r } = await disclose(page, A);
    await page.route(`**/api/schedule/${CONN_A}`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 400));
      return route.fallback();
    });
    const every = r.getByLabel("Every", { exact: true });
    await every.fill("2");
    await page.keyboard.press("Enter");
    await expect(r.getByText("Schedule saved")).toBeVisible();
    await expect(every).toBeFocused();
    expect(putBodies(state, CONN_A)).toHaveLength(1);
  });

  test("fresh server data replaces an untouched draft but never one being edited", async ({ page }) => {
    const { state } = await open(page);
    const { r, toggle } = await disclose(page, A);
    const every = r.getByLabel("Every", { exact: true });
    await expect(every).toHaveValue("1");
    // another tab changed it: close and reopen the editor (a refetch on open), untouched draft follows the server
    await toggle.click();
    state.connections.find((c) => c.id === CONN_A)!.schedule.intervalMinutes = 30;
    await toggle.click();
    await expect(every).toHaveValue("30");
    await expect(r.getByLabel("Unit")).toHaveValue("minutes");
  });

  test("the aria-controls of the schedule button only points at something that exists", async ({ page }) => {
    await open(page);
    const toggle = row(page, A).getByRole("button", { name: /^Schedule/ });
    await expect(toggle).not.toHaveAttribute("aria-controls", /.+/);
    await toggle.click();
    const id = await toggle.getAttribute("aria-controls");
    expect(id).toBeTruthy();
    await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
  });
});

test.describe("accounts on one browser", () => {
  test("a second account never sees the first account's cached connections", async ({ page }) => {
    const state = seededState();
    const second = "22222222-2222-4222-8222-222222222222";
    state.accounts.push({
      id: second,
      email: "ben@example.com",
      password: "another long password",
      displayName: "Ben",
      verified: true,
      plan: "free",
    });
    state.connections.push({ ...makeConnection(5, second), address: "ben.work@example.com" });
    await open(page, state);
    await expect(row(page, A)).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    // From here on, note whether the first account's address is ever on screen, and that the page is never reloaded.
    await page.evaluate((needle) => {
      const w = window as unknown as { __kept: boolean; __leak: boolean };
      w.__kept = true;
      w.__leak = false;
      const check = () => {
        if (document.body.innerText.includes(needle)) w.__leak = true;
      };
      new MutationObserver(check).observe(document.body, { childList: true, subtree: true, characterData: true });
    }, A);
    await page.getByLabel("Email").fill("ben@example.com");
    await page.getByLabel("Password", { exact: true }).fill("another long password");
    await page.getByRole("button", { name: "Sign in" }).click();
    // A deliberate sign out does not remember the page, so the next sign in (maybe someone else) starts at the dashboard.
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.evaluate(() => {
      history.pushState({}, "", "/settings"); // in-app move, no reload
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(row(page, "ben.work@example.com")).toBeVisible();
    await expect(page.getByText(A)).toHaveCount(0);
    await expect(page.getByText(B)).toHaveCount(0);
    const seen = await Promise.resolve().then(() =>
      page.evaluate(() => {
        const w = window as unknown as { __kept?: boolean; __leak?: boolean };
        return { kept: w.__kept, leak: w.__leak };
      }),
    );
    expect(seen).toEqual({ kept: true, leak: false });
  });
});

test.describe("layout", () => {
  test("no horizontal overflow: list, schedule editor, notices and the remove dialog", async ({ page }) => {
    await open(page, seededState(), "/settings?error=already_connected");
    await expect(page.getByRole("alert")).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await row(page, A).getByRole("button", { name: /^Schedule/ }).click();
    await row(page, A).getByLabel("Unit").selectOption("days");
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await removeButton(page, B).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("a very long address does not break the row", async ({ page }) => {
    const long = `${"a".repeat(40)}.${"b".repeat(30)}@subdomain.example-company.example`;
    await open(page, seededState({ connections: [{ ...makeConnection(1), address: long }], emails: [] }));
    await expect(page.getByRole("button", { name: `Remove ${long}` })).toBeVisible();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("on phones every button, link and field in the section is at least 44 px tall", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "touch sizes apply under 768 px");
    await open(page);
    await row(page, A).getByRole("button", { name: /^Schedule/ }).click();
    const small = await smallTargets(page, "main");
    expect(small).toEqual([]);
  });
});

test.describe("card layout", () => {
  test("on a phone the actions are the last thing in the card, Reconnect first and filled", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-phone", "the bottom action row is the phone layout");
    await open(page);
    const card = row(page, B);
    const schedule = card.getByText("Schedule", { exact: true });
    const reconnect = card.getByRole("button", { name: `Reconnect ${B}` });
    const remove = removeButton(page, B);
    const [s, r, d] = [(await schedule.boundingBox())!, (await reconnect.boundingBox())!, (await remove.boundingBox())!];
    expect(r.y, "Reconnect is under the schedule row").toBeGreaterThan(s.y);
    expect(Math.abs(r.y - d.y), "both actions share one row").toBeLessThan(2);
    expect(r.x, "Reconnect comes first").toBeLessThan(d.x);
    expect(await reconnect.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("from 640 px Remove is quiet text beside the chip, and gets its outline on hover and focus", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-desktop", "hover and the top-right action row are the desktop layout");
    await open(page);
    const remove = removeButton(page, A);
    const chip = row(page, A).locator('[title*="@"]').first();
    const [c, d] = [(await chip.boundingBox())!, (await remove.boundingBox())!];
    expect(Math.abs(c.y + c.height / 2 - (d.y + d.height / 2)), "same line as the chip").toBeLessThan(6);
    const border = () => remove.evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(await border()).toBe("rgba(0, 0, 0, 0)");
    await remove.hover();
    await expect.poll(border).not.toBe("rgba(0, 0, 0, 0)");
    await page.mouse.move(0, 0);
    await remove.focus();
    await page.keyboard.press("Shift+Tab"); // keyboard focus, not pointer
    await page.keyboard.press("Tab");
    await expect.poll(border).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("the section says it once: no second line under Connections", async ({ page }) => {
    await open(page);
    await expect(page.getByText("The mailboxes Shiori reads and sorts")).toHaveCount(0);
    await expect(page.getByText("Your mailboxes and when Shiori processes them.")).toBeVisible();
  });

  test("the top bar ends on the same right edge as the content", async ({ page }, info) => {
    test.skip(info.project.name !== "chrome-desktop", "the content is a centred column from 768 px");
    await open(page);
    await expect(page.getByRole("heading", { level: 2, name: "Connections" })).toBeVisible();
    const edges = await page.evaluate(() => {
      const bar = document.querySelector("header > div")!.getBoundingClientRect();
      const main = document.querySelector("main")!.getBoundingClientRect();
      return { bar: Math.round(bar.right), main: Math.round(main.right), barLeft: Math.round(bar.left), mainLeft: Math.round(main.left) };
    });
    expect(edges.bar).toBe(edges.main);
    expect(edges.barLeft).toBe(edges.mainLeft);
  });
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`connections ${theme}`, async ({ page, expectResponse }, info) => {
      test.slow(); // several pages and screenshots in one test
      expectResponse(`DELETE /connections/${CONN_B} 500`);
      const snap = async (name: string, fullPage = true) => {
        await settle(page);
        await page.screenshot({ path: `e2e/screenshots/connections-${name}-${theme}-${info.project.name}.png`, fullPage });
      };
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const { state } = await open(page);
      state.connections.push({ ...makeConnection(3), address: "billing@longer-company-domain.example", lastProcessedAt: new Date(Date.now() - 5 * 86_400_000).toISOString() });
      await page.reload();
      await expect(row(page, A)).toBeVisible();
      await snap("list");

      await row(page, A).getByRole("button", { name: /^Schedule/ }).click();
      await snap("schedule");
      await row(page, A).getByLabel("Unit").selectOption("hours");
      await row(page, A).getByLabel("Every", { exact: true }).fill("0");
      await row(page, A).getByRole("button", { name: "Save schedule" }).click();
      await snap("schedule-error");

      await removeButton(page, B).click();
      await snap("remove", false);
      state.forced[`DELETE /connections/${CONN_B}`] = { status: 500, body: { message: "Internal error" } };
      await page.getByRole("dialog").getByRole("button", { name: "Remove mailbox" }).click();
      await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
      await snap("remove-failed", false);
      delete state.forced[`DELETE /connections/${CONN_B}`];
      await page.getByRole("dialog").getByRole("button", { name: "Remove mailbox" }).click();
      await expect(page.getByRole("status").filter({ hasText: "was removed" })).toBeVisible();
      await snap("removed");

      await page.goto("/settings?error=already_connected");
      await expect(page.getByRole("alert")).toBeVisible();
      await snap("error");

      state.connections = [];
      await page.goto("/settings");
      await expect(page.getByRole("heading", { name: "Connect your first mailbox" })).toBeVisible();
      await snap("empty");
    });
  }
});
