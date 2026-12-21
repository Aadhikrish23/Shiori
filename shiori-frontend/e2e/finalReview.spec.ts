import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { threeMailboxes } from "./helpers/inboxData";
import { mockApi, seededState, test, expect, type MockState } from "./helpers/mockApi";

// The Stage C final-review fixes: inside Hina the "Show images" button is gone (the host's page rules only allow a few image
// hosts, so it could not work), an unknown path under /app/shiori goes to the dashboard, and a label save that fails with
// 503 ai_unavailable says so. The standalone image behaviour stays pinned by inbox.spec.ts.

const DIST = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "..", "Backend", "web", "dist");

const serveDist = (page: Page) =>
  page.route("**/m/shiori/_web/**", (route) => {
    const file = join(DIST, new URL(route.request().url()).pathname.replace(/^.*\/_web\//, ""));
    return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "not in the plugin folder" });
  });

const openHost = async (page: Page, state: MockState, at: string, bundle = false) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveDist(page);
  await mockApi(page, state);
  await page.goto(`/e2e/harness/host.html?at=${encodeURIComponent(at)}${bundle ? "&bundle=1" : ""}`);
};

const dialog = (page: Page) => page.getByRole("dialog");

for (const bundle of [false, true]) {
  test.describe(bundle ? "the built plugin.js in the fake shell" : "the plugin source in the fake shell", () => {
    test("hosted: a message with remote pictures has no Show images button, only a note, and the frame never allows https images", async ({ page, expectConsole }) => {
      expectConsole(/violates the following Content Security Policy|Blocked script execution in 'about:srcdoc'/);
      const state = threeMailboxes();
      state.emails[0].body = `<p>Photo</p><img src="https://tracker.example/pixel.gif">`;
      const requests: string[] = [];
      await page.route(/^https:\/\/tracker\.example\//, (route) => {
        requests.push(route.request().url());
        return route.fulfill({ status: 200, contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64") });
      });
      await openHost(page, state, "/emails", bundle);
      await page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
      const frame = dialog(page).locator("iframe");
      await expect(frame).toBeVisible();
      await expect(dialog(page).getByText("Images are not loaded in Hina.")).toBeVisible();
      await expect(dialog(page).getByRole("button", { name: "Show images" })).toHaveCount(0);
      const srcdoc = (await frame.getAttribute("srcdoc")) ?? "";
      expect(srcdoc).toContain("img-src data:;");
      expect(srcdoc).not.toContain("https:;");
      // Nothing can bring it back: the note stays and no request reaches the sender's host.
      const handle = await frame.elementHandle();
      await (await handle!.contentFrame())!.waitForLoadState("load");
      expect(requests).toEqual([]);
      await expect(dialog(page).getByText("Images are not loaded in Hina.")).toBeVisible();
    });

    test("hosted: a message with no remote pictures shows no note", async ({ page }) => {
      const state = threeMailboxes();
      state.emails[0].body = `<p>Just words</p>`;
      await openHost(page, state, "/emails", bundle);
      await page.getByRole("button", { name: "Invoice 2214 is due Friday", exact: true }).click();
      await expect(dialog(page).locator("iframe")).toBeVisible();
      await expect(dialog(page).getByText("Images are not loaded in Hina.")).toHaveCount(0);
    });

    test("hosted: a path the plugin has no screen for leads to the dashboard", async ({ page }) => {
      await openHost(page, threeMailboxes(), "/nothing/here", bundle);
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe("/app/shiori/dashboard");
    });
  });
}

test.describe("labels with the AI off", () => {
  test("a 503 ai_unavailable is explained in the dialog, which stays open and recovers when the AI is back", async ({ page, expectResponse }) => {
    expectResponse("POST /labels 503");
    const state = seededState();
    await mockApi(page, state);
    await page.goto("/labels");
    await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
    state.forced["POST /labels"] = { status: 503, body: { message: "The label assistant is not available right now.", code: "ai_unavailable" } };
    await page.getByRole("button", { name: "Create label" }).click();
    await dialog(page).getByLabel("Label name").fill("Travel");
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("The AI is not available right now, so labels cannot be saved yet.");
    await expect(dialog(page).getByRole("alert")).not.toContainText("Could not save the label");
    await expect(dialog(page)).toBeVisible();
    delete state.forced["POST /labels"];
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("a 503 without that code keeps the plain message", async ({ page, expectResponse }) => {
    expectResponse("POST /labels 503");
    const state = seededState();
    await mockApi(page, state);
    await page.goto("/labels");
    await expect(page.getByRole("heading", { level: 1, name: "Labels" })).toBeVisible();
    state.forced["POST /labels"] = { status: 503, body: { message: "Service Unavailable" } };
    await page.getByRole("button", { name: "Create label" }).click();
    await dialog(page).getByLabel("Label name").fill("Travel");
    await dialog(page).getByRole("button", { name: "Create label" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Could not save the label. Try again in a moment.");
  });
});
