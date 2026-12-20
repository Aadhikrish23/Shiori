import type { Page } from "@playwright/test";

/**
 * Waits until the page is visually and logically quiet, instead of sleeping for a guessed time: every finite
 * animation and transition has finished (a drawer sliding in, a dialog fading), then two frames and one task have
 * passed, so effects scheduled by the last render have run. Looping animations (the skeleton pulse) are not waited for.
 */
export const settle = (page: Page) =>
  page.evaluate(async () => {
    const finite = () =>
      document.getAnimations().filter((a) => {
        const iterations = a.effect?.getComputedTiming().iterations ?? 1;
        return Number.isFinite(iterations);
      });
    // Animations can start while others end (a dialog opens a drawer): loop until none is left.
    for (let guard = 0; guard < 10 && finite().length > 0; guard++) {
      await Promise.all(finite().map((a) => a.finished.catch(() => undefined)));
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
