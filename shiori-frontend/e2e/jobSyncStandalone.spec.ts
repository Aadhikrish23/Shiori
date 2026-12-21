import { threeMailboxes } from "./helpers/inboxData";
import { CONN_A, mockApi, test, expect } from "./helpers/mockApi";

// The standalone page (session mode, socket events) keeps what the socket told it when a late job-status answer describes a
// run that already finished: the answer has no `stage`, so it must not wipe the counts. (The backend now sends stage, fetched
// and processed for active runs in both modes, since standalone runs RunJobsQueue too; this spec pins the stage-less answer.)

test("standalone: a late job-status answer about a finished run does not pull its bar back to zero", async ({ page }) => {
  const state = threeMailboxes();
  state.jobs = [{ connectionId: CONN_A, status: "active", progress: 0 }]; // no stage, fetched or processed
  const { emit } = await mockApi(page, state);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  // The page's first job-status request is held, as a slow answer would be, while the socket reports the whole run.
  await page.route("**/api/email/job-status", async (route) => {
    await gate;
    await route.fallback();
  });
  await page.goto("/emails");
  await expect(page.getByRole("heading", { level: 1, name: "Emails" })).toBeVisible();
  emit("job-progress", { accountId: "x", connectionId: CONN_A, stage: "processing", processed: 8, fetched: 10 });
  const bar = page.getByRole("region", { name: "Processing" }).getByRole("progressbar", { name: /Progress for asha@example\.com/ });
  await expect(bar).toHaveAttribute("aria-valuenow", "84");
  emit("job-complete", { accountId: "x", connectionId: CONN_A });
  await expect(bar).toHaveAttribute("aria-valuenow", "100");
  // The late answer still shows the old job as running: what the store has stays (as before), nothing falls back to the answer's 0.
  release();
  await expect.poll(() => state.calls.filter((c) => c === "GET /email/job-status").length).toBeGreaterThan(0);
  await expect(bar).toHaveAttribute("aria-valuenow", "84");
});
