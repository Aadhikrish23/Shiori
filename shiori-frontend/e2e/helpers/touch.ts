import type { Page } from "@playwright/test";

/**
 * Visible buttons, links, selects and fields under 44 px tall (the phone touch size), as "tag "name" 40px" strings.
 * A checkbox or radio is a touch target through its label, so it is measured by the label that wraps it (or points at
 * it with `for`); one with no label at all is measured by its own box and fails. `root` limits the check to a part of
 * the page (a CSS selector, default the whole page). The skip link is 1 px until focused and so is not visible here.
 */
export const smallTargets = (page: Page, root = "body") =>
  page.evaluate((scope) => {
    const controls = document.querySelectorAll(`${scope} :is(button, a[href], input, select, textarea, [role="button"])`);
    const found: string[] = [];
    for (const el of controls) {
      const input = el as HTMLInputElement;
      if (input.type === "hidden") continue;
      const boxed = input.type === "checkbox" || input.type === "radio";
      const target = boxed ? (el.closest("label") ?? (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null) ?? el) : el;
      const r = target.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue; // not shown (or the 1 px skip link)
      if (r.height < 43.5) {
        const name = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || el.id || el.tagName).trim().slice(0, 30);
        found.push(`${el.tagName.toLowerCase()}${boxed ? `[${input.type}]` : ""} "${name}" ${Math.round(r.height)}px`);
      }
    }
    return found;
  }, root);
