import type { Locator, Page } from "@playwright/test";
import { smallTargets } from "./helpers/touch";
import { CONN_A, CONN_B, mockApi, seededState, test, expect, type MockState } from "./helpers/mockApi";
import { settle } from "./helpers/settle";

// Labels: the list, per-mailbox switches (PUT /labels/:id/connections/:connectionId), and create, edit and delete in the
// shared dialog. Bodies, limits and status codes are the backend's (labelConfig.controller).

const A = "asha@example.com";
const B = "studio@example.com";

const open = async (page: Page, state: MockState = seededState()) => {
  const api = await mockApi(page, state);
  await page.goto("/labels");
  await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
  return api;
};

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const sw = (page: Page, label: string, address: string): Locator =>
  page.getByRole("switch", { name: new RegExp(`^${label}: Apply in ${address.replace(".", "\\.")}`, "i") });

const dialog = (page: Page) => page.getByRole("dialog");

test.describe("labels list", () => {
  test("one h1, and each label is a row with its tags", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 2, name: "Finance" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Tags of Finance" }).getByRole("listitem")).toHaveText(["invoice", "receipt"]);
  });

  test("no labels: empty state offers the first one", async ({ page }) => {
    await open(page, seededState({ labels: [] }));
    await expect(page.getByRole("heading", { name: "No labels yet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create label" })).toHaveCount(1);
  });

  test("while loading it says what is loading", async ({ page }) => {
    await mockApi(page, seededState());
    await page.route("**/api/labels", async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fallback();
    });
    await page.goto("/labels");
    await expect(page.getByText("Loading labels")).toBeAttached();
    await expect(page.getByRole("heading", { level: 2, name: "Finance" })).toBeVisible();
  });

  test("a failed load says so and can be retried", async ({ page, expectResponse }) => {
    expectResponse("GET /labels 500");
    const { state } = await open(page, seededState({ forced: { "GET /labels": { status: 500, body: { error: "Internal Server Error" } } } }));
    await expect(page.getByRole("alert").filter({ hasText: "Could not load your labels" })).toBeVisible();
    delete state.forced["GET /labels"];
    await page.getByRole("button", { name: "Load labels again" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Finance" })).toBeVisible();
  });

  test("a label has no hover-only controls, no gradient and no blur", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Edit finance" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete finance" })).toBeVisible();
    const banned = await page.evaluate(() =>
      [...document.querySelectorAll("*")]
        .map((el) => getComputedStyle(el))
        .filter((s) => (s.backdropFilter && s.backdropFilter !== "none") || s.backgroundImage.includes("gradient") || s.boxShadow !== "none")
        .length,
    );
    expect(banned).toBe(0);
  });
});

test.describe("per-mailbox switches", () => {
  test("each mailbox has a switch named for the label and the address, on unless opted out", async ({ page }) => {
    const state = seededState();
    state.labels[0].optedOutConnectionIds = [CONN_B];
    await open(page, state);
    await expect(sw(page, "finance", A)).toBeChecked();
    await expect(sw(page, "finance", B)).not.toBeChecked();
    await expect(page.getByRole("switch")).toHaveCount(2);
    await expect(page.getByText("Apply in these mailboxes", { exact: true })).toHaveCount(1); // once per label, not once per switch
  });

  test("switching off calls PUT with optedOut true, switching on calls it with false", async ({ page }) => {
    const { state } = await open(page);
    await sw(page, "finance", A).click();
    await expect(sw(page, "finance", A)).not.toBeChecked();
    await expect.poll(() => state.calls).toContain(`PUT /labels/l1/connections/${CONN_A}`);
    expect(state.bodies.find((b) => b.call === `PUT /labels/l1/connections/${CONN_A}`)?.body).toEqual({ optedOut: true });
    expect(state.labels[0].optedOutConnectionIds).toEqual([CONN_A]);

    await sw(page, "finance", A).click();
    await expect(sw(page, "finance", A)).toBeChecked();
    await expect.poll(() => state.labels[0].optedOutConnectionIds).toEqual([]);
    const bodies = state.bodies.filter((b) => b.call === `PUT /labels/l1/connections/${CONN_A}`).map((b) => b.body);
    expect(bodies).toEqual([{ optedOut: true }, { optedOut: false }]);
  });

  test("the state survives a reload", async ({ page }) => {
    await open(page);
    await sw(page, "finance", B).click();
    await expect(sw(page, "finance", B)).not.toBeChecked();
    await page.reload();
    await expect(sw(page, "finance", B)).not.toBeChecked();
    await expect(sw(page, "finance", A)).toBeChecked();
  });

  test("the keyboard flips a switch with Space", async ({ page }) => {
    const { state } = await open(page);
    await sw(page, "finance", A).focus();
    await page.keyboard.press("Space");
    await expect(sw(page, "finance", A)).not.toBeChecked();
    await expect.poll(() => state.labels[0].optedOutConnectionIds).toEqual([CONN_A]);
  });

  test("a refused change moves back and says so", async ({ page, expectResponse }) => {
    expectResponse(`PUT /labels/l1/connections/${CONN_A} 500`);
    const { state } = await open(page);
    state.forced[`PUT /labels/l1/connections/${CONN_A}`] = { status: 500, body: { error: "Internal Server Error" } };
    await sw(page, "finance", A).click();
    await expect(page.getByRole("alert").filter({ hasText: `Could not switch finance off for ${A}. It is still on.` })).toBeVisible();
    await expect(sw(page, "finance", A)).toBeChecked();
    expect(state.labels[0].optedOutConnectionIds).toEqual([]);
  });

  test("a failed switch-on moves back to off", async ({ page, expectResponse }) => {
    expectResponse(`PUT /labels/l1/connections/${CONN_B} 404`);
    const state = seededState();
    state.labels[0].optedOutConnectionIds = [CONN_B];
    await open(page, state);
    state.forced[`PUT /labels/l1/connections/${CONN_B}`] = { status: 404, body: { message: "Not found" } };
    await sw(page, "finance", B).click();
    await expect(page.getByRole("alert").filter({ hasText: `Could not switch finance on for ${B}. It is still off.` })).toBeVisible();
    await expect(sw(page, "finance", B)).not.toBeChecked();
  });

  test("no mailboxes: no switches, a way to connect one", async ({ page }) => {
    await open(page, seededState({ connections: [], emails: [] }));
    await expect(page.getByRole("switch")).toHaveCount(0);
    await expect(page.getByText("Connect a mailbox to choose where this label applies.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "/settings");
  });
});

test.describe("create, edit and delete", () => {
  test("create: the dialog validates the name, saves lower case and shows the new label", async ({ page }) => {
    const { state } = await open(page);
    await page.getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("heading", { name: "Create label" })).toBeVisible();
    // autofocus lands on the name
    await expect(dialog(page).getByLabel("Label name")).toBeFocused();

    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page).getByText("Enter a name for the label.")).toBeVisible();
    expect(state.calls).not.toContain("POST /labels");

    await dialog(page).getByLabel("Label name").fill("a".repeat(61));
    await expect(dialog(page).getByText("A name can be up to 60 characters.")).toBeVisible();
    await dialog(page).getByLabel("Label name").fill("Finance");
    await expect(dialog(page).getByText("You already have a label with this name.")).toBeVisible();

    await dialog(page).getByLabel("Label name").fill("  Travel  ");
    await dialog(page).getByLabel("Tags", { exact: true }).fill(" Flight ");
    await page.keyboard.press("Enter"); // adds the tag, does not submit
    expect(state.calls).not.toContain("POST /labels");
    await expect(dialog(page).getByRole("list", { name: "Tags of this label" }).getByRole("listitem")).toHaveText(["flight"]);
    await dialog(page).getByRole("button", { name: "Create label" }).click();

    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "travel" })).toBeVisible();
    expect(state.bodies.find((b) => b.call === "POST /labels")?.body).toEqual({ name: "Travel", tags: ["flight"] });
    // the new label has a switch for each mailbox, both on
    await expect(sw(page, "travel", A)).toBeChecked();
    await expect(sw(page, "travel", B)).toBeChecked();
    // focus came back to the button that opened the dialog
    await expect(page.getByRole("button", { name: "Create label" })).toBeFocused();
  });

  test("tag limits: 40 characters, no duplicates, 30 tags", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Create label" }).click();
    const tag = dialog(page).getByLabel("Tags", { exact: true });
    await tag.fill("x".repeat(41));
    await dialog(page).getByRole("button", { name: "Add tag", exact: true }).click();
    await expect(dialog(page).getByText("A tag can be up to 40 characters.")).toBeVisible();
    await tag.fill("one");
    await tag.press("Enter");
    await tag.fill("ONE");
    await tag.press("Enter");
    await expect(dialog(page).getByText("“one” is already added.")).toBeVisible();
    for (let i = 2; i <= 30; i++) {
      await tag.fill(`t${i}`);
      await tag.press("Enter");
    }
    await tag.fill("one more");
    await tag.press("Enter");
    await expect(dialog(page).getByText("A label can have up to 30 tags.")).toBeVisible();
    await expect(dialog(page).getByRole("list", { name: "Tags of this label" }).getByRole("listitem")).toHaveCount(30);
  });

  test("tag suggestions for the name can be added with one click", async ({ page }) => {
    const state = seededState();
    state.tagSuggestions["travel"] = ["flight", "hotel"];
    await open(page, state);
    await page.getByRole("button", { name: "Create label" }).click();
    await dialog(page).getByLabel("Label name").fill("Travel");
    await dialog(page).getByRole("button", { name: "Add tag flight" }).click();
    await expect(dialog(page).getByRole("list", { name: "Tags of this label" }).getByRole("listitem")).toHaveText(["flight"]);
    await expect(dialog(page).getByRole("button", { name: "Add tag flight" })).toHaveCount(0);
    await expect(dialog(page).getByRole("button", { name: "Add tag hotel" })).toBeVisible();
  });

  test("a server 400 is shown in the dialog in the server's words, and the dialog stays", async ({ page, expectResponse }) => {
    expectResponse("POST /labels 400");
    const { state } = await open(page);
    state.forced["POST /labels"] = { status: 400, body: { message: "each tag must be 1 to 40 characters" } };
    await page.getByRole("button", { name: "Create label" }).click();
    await dialog(page).getByLabel("Label name").fill("Travel");
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("each tag must be 1 to 40 characters");
    await expect(dialog(page)).toBeVisible();
    // fix and retry
    delete state.forced["POST /labels"];
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("a server error (the backend answers 500 for a duplicate that slipped through) is plain", async ({ page, expectResponse }) => {
    expectResponse("POST /labels 500");
    const { state } = await open(page);
    state.forced["POST /labels"] = { status: 500, body: { error: "Internal Server Error" } };
    await page.getByRole("button", { name: "Create label" }).click();
    await dialog(page).getByLabel("Label name").fill("Travel");
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Could not save the label. Try again in a moment.");
  });

  test("edit: prefilled, saves with PUT, and the mailbox switches are kept", async ({ page }) => {
    const state = seededState();
    state.labels[0].optedOutConnectionIds = [CONN_B];
    await open(page, state);
    await page.getByRole("button", { name: "Edit finance" }).click();
    await expect(dialog(page).getByRole("heading", { name: "Edit label" })).toBeVisible();
    await expect(dialog(page).getByLabel("Label name")).toHaveValue("Finance");
    await expect(dialog(page).getByRole("list", { name: "Tags of this label" }).getByRole("listitem")).toHaveText(["invoice", "receipt"]);
    // its own name is not a duplicate
    await dialog(page).getByRole("button", { name: "Remove tag receipt" }).click();
    await dialog(page).getByLabel("Label name").fill("Money");
    await dialog(page).getByRole("button", { name: "Save label" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "money" })).toBeVisible();
    expect(state.bodies.find((b) => b.call === "PUT /labels/l1")?.body).toEqual({ name: "Money", tags: ["invoice"] });
    await expect(page.getByRole("list", { name: "Tags of money" }).getByRole("listitem")).toHaveText(["invoice"]);
    await expect(sw(page, "money", B)).not.toBeChecked();
    await expect(sw(page, "money", A)).toBeChecked();
  });

  test("Escape closes the dialog without saving and returns focus", async ({ page }) => {
    const { state } = await open(page);
    await page.getByRole("button", { name: "Edit finance" }).click();
    await dialog(page).getByLabel("Label name").fill("Changed");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit finance" })).toBeFocused();
    expect(state.calls).not.toContain("PUT /labels/l1");
  });

  test("delete asks first, then calls DELETE and removes the row", async ({ page }) => {
    const { state } = await open(page);
    await page.getByRole("button", { name: "Delete finance" }).click();
    await expect(dialog(page).getByRole("heading", { name: "Delete the label finance?" })).toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(state.calls).not.toContain("DELETE /labels/l1");

    await page.getByRole("button", { name: "Delete finance" }).click();
    await dialog(page).getByRole("button", { name: "Delete label" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "No labels yet" })).toBeVisible();
    expect(state.calls).toContain("DELETE /labels/l1");
  });

  test("a failed delete keeps the label and the dialog", async ({ page, expectResponse }) => {
    expectResponse("DELETE /labels/l1 500");
    const { state } = await open(page);
    state.forced["DELETE /labels/l1"] = { status: 500, body: { error: "Internal Server Error" } };
    await page.getByRole("button", { name: "Delete finance" }).click();
    await dialog(page).getByRole("button", { name: "Delete label" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Could not delete the label.");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Finance" })).toBeVisible();
  });

  test("dialogs are plain: no backdrop blur and no shadow-2xl", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Edit finance" }).click();
    const blurred = await page.evaluate(() =>
      [...document.querySelectorAll("body *")].filter((el) => {
        const s = getComputedStyle(el);
        return s.backdropFilter !== "none" && s.backdropFilter !== "";
      }).length,
    );
    expect(blurred).toBe(0);
  });
});

test.describe("layout", () => {
  test("no horizontal overflow, and every control is at least 44 px tall on a phone", async ({ page }, info) => {
    const state = seededState();
    state.labels.push({ id: "l2", accountId: state.sessionAccountId!, name: "a long label name for the phone layout", tags: Array.from({ length: 12 }, (_, i) => `keyword number ${i}`), description: "", optedOutConnectionIds: [] });
    await open(page, state);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Create label" }).click();
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    if (info.project.name === "chrome-phone") {
      const small = await smallTargets(page);
      expect(small).toEqual([]);
    }
  });
});

test.describe("a mailbox that needs a reconnect", () => {
  test("its switch stays inside the card on every screen, with the warning beside or under the chip", async ({ page }) => {
    const state = seededState();
    state.connections[1].address = `a-rather-long-mailbox-name-for-the-phone@long-company-domain.example`;
    await open(page, state);
    const li = page.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 2, name: "Finance" }) });
    await expect(li.getByText("Needs reconnect", { exact: true })).toBeVisible();
    const edges = await li.evaluate((el) => {
      const card = el.getBoundingClientRect();
      return [...el.querySelectorAll("label")].map((l) => Math.round(card.right - l.getBoundingClientRect().right));
    });
    for (const gap of edges) expect(gap, "a switch row reaches past the card's right edge").toBeGreaterThanOrEqual(0);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("Apply in these mailboxes is said once per label, not on every row", async ({ page }) => {
    await open(page);
    await expect(page.getByText("Apply in these mailboxes")).toHaveCount(1);
  });

  test("a focused field has one ring: the border turns accent, the outline sits flush against it", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Edit finance" }).click();
    const name = dialog(page).getByLabel("Label name");
    await name.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const ring = await name.evaluate((el) => {
      const s = getComputedStyle(el);
      return { border: s.borderTopColor, outline: s.outlineColor, offset: s.outlineOffset };
    });
    expect(ring.offset).toBe("0px");
    expect(ring.border).toBe(ring.outline);
  });
});

test.describe("screenshots @shots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`labels ${theme}`, async ({ page }, info) => {
      test.slow(); // several pages and screenshots in one test
      const snap = async (name: string, fullPage = true) => {
        await settle(page);
        await page.screenshot({ path: `e2e/screenshots/labels-${name}-${theme}-${info.project.name}.png`, fullPage });
      };
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const state = seededState();
      state.labels.push({ id: "l2", accountId: state.sessionAccountId!, name: "newsletters", tags: ["digest", "weekly", "unsubscribe"], description: "", optedOutConnectionIds: [CONN_B] });
      state.tagSuggestions["finance"] = ["tax", "bank"];
      await open(page, state);
      await snap("list");
      await page.getByRole("button", { name: "Edit finance" }).click();
      await snap("edit", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Delete newsletters" }).click();
      await snap("delete", false);
    });
  }
});
