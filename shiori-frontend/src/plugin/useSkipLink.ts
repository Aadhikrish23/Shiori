import { useState } from "react";
import type { MouseEvent } from "react";
import { useHostedRoot } from "./useHostedRoot";

/**
 * What a "Skip to main content" link and the element it jumps to need. Standalone: the plain `#main` anchor, as always.
 * Hosted: a link must not change the host's URL hash (the host's router and other modules read it), and `id="main"` may
 * already belong to the host, so the target has its own id and the click moves focus there without touching the address.
 * `attachMain` goes on the target element (a callback ref, so the click handler can reach it).
 */
export function useSkipLink() {
  const hosted = useHostedRoot() !== undefined;
  const [main, setMain] = useState<HTMLElement | null>(null);
  const id = hosted ? "shiori-main" : "main";
  return {
    id,
    attachMain: setMain,
    href: `#${id}`,
    onClick: hosted
      ? (event: MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          main?.focus();
        }
      : undefined,
  };
}
