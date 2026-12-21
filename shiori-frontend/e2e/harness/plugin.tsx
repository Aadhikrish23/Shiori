import { createRoot } from "react-dom/client";
import "../../src/index.css";
import API, { configureApi, resetApi } from "../../src/services/api";
import { Harness } from "./Harness";

/**
 * Entry of e2e/harness/plugin.html (dev server only, `vite build` never sees it). Query string: `base` (mount path, default
 * none), `at` (start route, default /dashboard), `target=1` (put the theme class on #shiori-root instead of <html>), `slash=1` (a trailing slash on the context base path).
 */
declare global {
  interface Window {
    __seam: { API: typeof API; configureApi: typeof configureApi; resetApi: typeof resetApi; path: string; search: string };
  }
}

const params = new URLSearchParams(window.location.search);
window.__seam = { API, configureApi, resetApi, path: "", search: "" };

createRoot(document.getElementById("root")!).render(
  <Harness base={params.get("base") ?? ""} at={params.get("at") ?? "/dashboard"} useTarget={params.get("target") === "1"} slash={params.get("slash") === "1"} />,
);
