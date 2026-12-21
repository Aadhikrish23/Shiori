import { defineConfig } from "@playwright/test";

// UI tests run against the Vite dev server with the API and socket mocked (e2e/helpers/mockApi.ts),
// in the installed Google Chrome (no browser download).
export default defineConfig({
  testDir: "./e2e",
  // Builds the Hina plugin when it is missing or stale: the hosted-plugin specs load its stylesheet (and, for one spec, its script).
  globalSetup: "./e2e/helpers/ensurePluginBuild.ts",
  outputDir: "./test-results",
  fullyParallel: true,
  // Eight real Chromes plus the dev server saturate a CPU: a page that takes 2 s alone takes 6 s then, and the 5 s default
  // made specs fail on speed, not on behaviour (every one of them passed alone). A passing assertion still returns at once.
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev -- --port 5173",
    url: "http://localhost:5173",
    reuseExistingServer: true,
    env: {
      VITE_API_BASE_URL: "http://localhost:3000/api",
      VITE_SOCKET_URL: "http://localhost:3000",
    },
  },
  projects: [
    {
      name: "chrome-desktop",
      use: { channel: "chrome", viewport: { width: 1440, height: 900 } },
    },
    {
      name: "chrome-phone",
      use: {
        channel: "chrome",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        // 1, not 2: with an emulated device scale factor of 2 Chrome lays the sandboxed message frame out at half its
        // size (a 349 px frame gets a 174 px viewport; checked: the same page at factor 1 gets 347). A real phone does
        // not do that, so the emulation would only show a layout nobody sees.
        deviceScaleFactor: 1,
      },
    },
  ],
});
