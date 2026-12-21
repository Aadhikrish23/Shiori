/* eslint-disable react-refresh/only-export-components -- an entry point (nothing imports it), never hot-reloaded */
import * as React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as ReactJSXRuntime from "react/jsx-runtime";
import * as ReactRouterDOM from "react-router-dom";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { StrictMode, useMemo } from "react";
import type { ComponentType } from "react";

/**
 * Entry of e2e/harness/host.html (dev server only): a stand-in for the Hina shell around a hosted Shiori.
 *
 * Query string: `at` (start route under /app/shiori, default /dashboard), `bundle=1` (load the BUILT plugin.js from
 * ../Backend/web/dist, the way the shell does; default: the plugin's source, whose stores a spec can reach as window.__shiori), `theme`
 * (a theme prop passed to the screens), `attr` (a data-theme attribute on the host's <html>), `fixed` (a pixel height: the host's
 * content area then has that height and scrolls itself; without it the page is as tall as its content and the window scrolls, as in the real shell),
 * `strict=1` (React.StrictMode around the host, as the real shell has: every effect runs twice on mount), `base` (the baseUrl the shell gives
 * the module's api client, default /m/shiori; pluginShell.spec.ts uses another to prove nothing is hard-coded), `reject=1` (a fetcher that
 * rejects, as a shell with no network does, until a spec sets window.__hostOffline = false), `home=1` (start on the shell's home page, with no module mounted). A spec can change who the shell signs in as by setting window.__hostAuth (the
 * Authorization header value its fetcher adds, default "Bearer host-test-token") and can leave the page with window.__hostGo(path).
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
    /** The Authorization header value the host's fetcher adds. A spec sets it to switch the signed-in person. */
    __hostAuth?: string;
    /** While true the host's fetcher rejects (a shell with no network). Starts true with `reject=1`. */
    __hostOffline?: boolean;
    /** Moves the host to another route without a page load (as the shell's own links do): the module unmounts or mounts. */
    __hostGo: (path: string) => void;
  }
}

const params = new URLSearchParams(window.location.search);
window.__host = { keys: [], hashes: [] };
window.__hostOffline = params.get("reject") === "1";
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
  // Specs that need the signed-in store before the page opens (a host user switch) reach it through here.
  const { useAuthStore } = await import("../../src/store/authStore");
  const { queryClient } = await import("../../src/services/queryClient");
  const { useEmailStore } = await import("../../src/store/emailStore");
  (window as unknown as { __shiori: unknown }).__shiori = { useAuthStore, queryClient, useEmailStore };
}

// The shell's fetcher: it builds its own `headers` (adding the bearer token) for whatever init it is given.
const fetcher: Api["fetch"] = (path, init = {}) =>
  window.__hostOffline
    ? Promise.reject(new TypeError("Failed to fetch"))
    : fetch(path, { ...init, headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), authorization: window.__hostAuth ?? "Bearer host-test-token" } });

const Module = () => {
  const api = useMemo(() => plugin.createApiClient(params.get("base") ?? "/m/shiori", fetcher), []);
  const theme = params.get("theme") ?? undefined;
  return (
    <Routes>
      {plugin.routes.map((r) => (
        <Route key={r.path} path={r.path === "/" ? undefined : r.path.replace(/^\//, "")} index={r.path === "/"} element={<r.Component api={api} basePath="/app/shiori" theme={theme} />} />
      ))}
    </Routes>
  );
};

// `home=1`: start on the shell's home page (no module mounted), so a spec can look at the page before Shiori ever mounts.
window.history.replaceState(null, "", params.get("home") === "1" ? "/" : `/app/shiori${params.get("at") ?? "/dashboard"}`);
window.__hostGo = (path) => {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate")); // what the router listens to (BrowserRouter)
};

// `fixed=<px>`: a host whose content area has a height of its own and scrolls itself (the shell's is as tall as its content,
// so the window scrolls; both kinds of host must work).
const fixed = Number(params.get("fixed")) || undefined;

const Wrapper = params.get("strict") === "1" ? StrictMode : ({ children }: { children: React.ReactNode }) => <>{children}</>;

createRoot(document.getElementById("root")!).render(
  <Wrapper>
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
  </BrowserRouter>
  </Wrapper>,
);
