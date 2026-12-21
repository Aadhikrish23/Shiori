/* eslint-disable react-refresh/only-export-components -- an entry point (nothing imports it), never hot-reloaded */
import * as React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as ReactJSXRuntime from "react/jsx-runtime";
import * as ReactRouterDOM from "react-router-dom";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { useMemo } from "react";
import type { ComponentType } from "react";

/**
 * Entry of e2e/harness/host.html (dev server only): a stand-in for the Hina shell around a hosted Shiori.
 *
 * Query string: `at` (start route under /app/shiori, default /dashboard), `bundle=1` (load the BUILT plugin.js from
 * ../Backend/web/dist, the way the shell does; default: the plugin's source, so a spec can seed the signed-in account), `theme`
 * (a theme prop passed to the screens), `attr` (a data-theme attribute on the host's <html>), `fixed` (a pixel height: the host's
 * content area then has that height and scrolls itself; without it the page is as tall as its content and the window scrolls, as in the real shell).
 * The plugin's stylesheet is always the built one (plugin.css). The specs serve /m/shiori/_web/* from that folder.
 */
interface Api {
  baseUrl: string;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
}
interface Screen {
  path: string;
  Component: ComponentType<{ api: Api; basePath: string; theme?: string }>;
}
interface Plugin {
  routes: Screen[];
  createApiClient: (baseUrl: string, fetcher: Api["fetch"]) => Api;
}

declare global {
  interface Window {
    HinaShared?: unknown;
    __hinaPlugins?: Record<string, Plugin>;
    /** Keys the host's own document listener saw (the page's keys: a hosted app must not swallow them). */
    __host: { keys: string[]; hashes: string[] };
  }
}

const params = new URLSearchParams(window.location.search);
window.__host = { keys: [], hashes: [] };
document.addEventListener("keydown", (event) => window.__host.keys.push(event.key));
window.addEventListener("hashchange", () => window.__host.hashes.push(window.location.hash));
const attr = params.get("attr");
if (attr) document.documentElement.setAttribute("data-theme", attr);

// What the shell does: the shared copies of React, and the plugin's own stylesheet.
window.HinaShared = { React, ReactDOM, ReactJSXRuntime, ReactRouterDOM };
const link = document.createElement("link");
link.rel = "stylesheet";
link.href = "/m/shiori/_web/plugin.css";
document.head.appendChild(link);
await new Promise<void>((resolve) => {
  link.onload = () => resolve();
  link.onerror = () => resolve();
});

const loadScript = (src: string) =>
  new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(el);
  });

let plugin: Plugin;
if (params.get("bundle") === "1") {
  await loadScript("/m/shiori/_web/plugin.js");
  plugin = window.__hinaPlugins!.shiori;
} else {
  await import("../../src/plugin/hostedSetup");
  plugin = (await import("../../src/plugin/index")) as unknown as Plugin;
  // The source build has no sign-in of its own (the host's identity arrives in a later task): put the account in the store.
  const { useAuthStore } = await import("../../src/store/authStore");
  useAuthStore.setState({ user: { id: "11111111-1111-4111-8111-111111111111", email: "asha@example.com" }, loading: false });
}

// The shell's fetcher: it builds its own `headers` (adding the bearer token) for whatever init it is given.
const fetcher: Api["fetch"] = (path, init = {}) =>
  fetch(path, { ...init, headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), authorization: "Bearer host-test-token" } });

const Module = () => {
  const api = useMemo(() => plugin.createApiClient("/m/shiori", fetcher), []);
  const theme = params.get("theme") ?? undefined;
  return (
    <Routes>
      {plugin.routes.map((r) => (
        <Route key={r.path} path={r.path === "/" ? undefined : r.path.replace(/^\//, "")} index={r.path === "/"} element={<r.Component api={api} basePath="/app/shiori" theme={theme} />} />
      ))}
    </Routes>
  );
};

window.history.replaceState(null, "", `/app/shiori${params.get("at") ?? "/dashboard"}`);

// `fixed=<px>`: a host whose content area has a height of its own and scrolls itself (the shell's is as tall as its content,
// so the window scrolls; both kinds of host must work).
const fixed = Number(params.get("fixed")) || undefined;

createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    {/* The structure of the shell's own Shell.tsx: .shell > aside.rail + main.content(.full) */}
    <div className="shell">
      <aside className="rail">
        <div className="rail-head">
          <span className="wordmark small">Hina</span>
          <span className="workspace" title="Workspace">
            Test workspace
          </span>
        </div>
        <h1 id="host-title">Hina</h1>
        <nav aria-label="Modules">
          <a href="/">Home</a>
          <a href="/app/shiori/dashboard" className="active">
            <span className="swatch" aria-hidden="true" />
            Shiori
          </a>
        </nav>
        <label>
          Host search
          <input id="host-input" placeholder="host search" />
        </label>
        <div className="rail-foot">
          <span className="who">Asha</span>
          <button type="button" className="link">
            Sign out
          </button>
        </div>
      </aside>
      <main id="main" className="content full" style={fixed ? { height: fixed, overflow: "auto" } : undefined}>
        <Routes>
          <Route path="/app/:moduleId/*" element={<Module />} />
        </Routes>
      </main>
    </div>
  </BrowserRouter>,
);
