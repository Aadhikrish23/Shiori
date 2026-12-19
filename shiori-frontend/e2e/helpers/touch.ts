import type { Page } from "@playwright/test";

/** Visible buttons, links and text fields under 44 px tall (the phone touch size). The skip link and checkboxes are exempt. */
export const smallTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a[href], input:not([type=checkbox]):not([type=radio]), select, textarea")]
      .filter((el) => (el as HTMLElement).offsetParent !== null && !el.classList.contains("sr-only"))
      .map((el) => ({ el: (el as HTMLElement).outerHTML.slice(0, 100), h: el.getBoundingClientRect().height }))
      .filter((x) => x.h < 43.5),
  );
