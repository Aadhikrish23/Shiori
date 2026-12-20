import { mockApi, seededState, test, expect } from "./helpers/mockApi";
import { mockSocket } from "./helpers/socketMock";
import { settle } from "./helpers/settle";

// The `consoleErrors` fixture (auto) must really fail a test. `test.fail` passes only when the inner test fails,
// so these pass exactly when the collector catches the problem. The last two are positive controls.

test.describe("console-error collector", () => {
  test.fail("fails the test on a console.error", async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
    await page.evaluate(() => console.error("boom"));
  });

  test.fail("fails the test on an uncaught page error", async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
    await page.evaluate(() => setTimeout(() => { throw new Error("uncaught"); }, 0));
    await settle(page);
  });

  test.fail("fails the test on an unexpected HTTP 500", async ({ page }) => {
    await mockApi(page);
    await page.route("**/api/boom", (route) =>
      route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" }, body: "{}" }),
    );
    await page.goto("/auth/login");
    await page.evaluate(() => fetch("http://localhost:3000/api/boom"));
  });

  test("passes when the 500 is declared with expectResponse", async ({ page, expectResponse }) => {
    expectResponse("GET /boom 500");
    await mockApi(page);
    await page.route("**/api/boom", (route) =>
      route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" }, body: "{}" }),
    );
    await page.goto("/auth/login");
    await page.evaluate(() => fetch("http://localhost:3000/api/boom"));
  });

  test("passes on a quiet page", async ({ page }) => {
    await mockApi(page);
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});

test.describe("socket mock", () => {
  test("connects and stays open without console errors", async ({ page }) => {
    // The app opens its socket only for a signed-in user.
    await mockApi(page, seededState());
    await mockSocket(page); // registered last, so it handles the connection
    // Playwright does not report fully mocked sockets as "websocket" events, so watch them from inside the page.
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      const seen: WebSocket[] = [];
      (window as unknown as { __sockets: WebSocket[] }).__sockets = seen;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          seen.push(this);
        }
      };
    });
    await page.goto("/dashboard");
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __sockets: WebSocket[] }).__sockets
            .filter((s) => s.url.includes("/socket.io/"))
            .map((s) => s.readyState),
        ),
      )
      .toContain(1); // OPEN
    await settle(page);
    const states = await page.evaluate(() =>
      (window as unknown as { __sockets: WebSocket[] }).__sockets.map((s) => s.readyState),
    );
    expect(states).not.toContain(3); // CLOSED
  });
});
