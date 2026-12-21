/* eslint-disable react-refresh/only-export-components -- the plugin's public entry: it exports data and a function next to the screens, and is never hot-reloaded. */
import type { ComponentType } from "react";
import { Navigate } from "react-router-dom";
import ConnectGoogleCallback from "../features/connections/pages/ConnectGoogleCallback";
import Dashboard from "../features/dashboard/pages/Dashboard";
import Emails from "../features/email/pages/Emails";
import Labels from "../features/labels/pages/Labels";
import Settings from "../features/settings/pages/Settings";
import ShioriPlugin from "./ShioriPlugin";
import type { ApiClient } from "./ShioriPlugin";

/**
 * What the Hina shell loads (docs/module-contract.md, section 9): `nav`, `routes` and `createApiClient`, registered by
 * plugin-entry.ts as window.__hinaPlugins.shiori. The shell mounts each route under /app/shiori and passes it `api` and `basePath`.
 */
interface ScreenProps {
  api: ApiClient;
  basePath: string;
  /** Not passed by today's shell; a host that has a theme can pass it. */
  theme?: string;
}

export const nav = [
  { label: "Dashboard", path: "/dashboard" },
  { label: "Emails", path: "/emails" },
  { label: "Labels", path: "/labels" },
  { label: "Settings", path: "/settings" },
];

/** One screen: the page inside the app's own root (theme, API, query cache, toasts). */
const screen = (Page: ComponentType) =>
  function ShioriScreen({ api, basePath, theme }: ScreenProps) {
    return (
      <ShioriPlugin api={api} basePath={basePath} theme={theme}>
        <Page />
      </ShioriPlugin>
    );
  };

/** The module's own address (/app/shiori), and any path it has no screen for, lead to the dashboard, as the standalone app does. */
const ToDashboard = ({ basePath }: ScreenProps) => <Navigate to={`${basePath.replace(/\/+$/, "")}/dashboard`} replace />;

export const routes: { path: string; Component: ComponentType<ScreenProps> }[] = [
  { path: "/", Component: ToDashboard },
  { path: "/dashboard", Component: screen(Dashboard) },
  { path: "/emails", Component: screen(Emails) },
  { path: "/labels", Component: screen(Labels) },
  { path: "/settings", Component: screen(Settings) },
  // Where Google sends the person back after they connect a mailbox: the shell page <Hina>/app/shiori/connect/google. It has
  // no nav entry (the shell mounts every route it is given, whether or not it is in `nav`).
  { path: "/connect/google", Component: screen(ConnectGoogleCallback) },
  // The shell has no catch-all of its own under /app/shiori: an unknown path would render nothing. As in the standalone app,
  // it leads to the dashboard. (The shell turns "/*" into the router pattern "*", which ranks below every named route.)
  { path: "/*", Component: ToDashboard },
];

export function createApiClient(baseUrl: string, fetcher: ApiClient["fetch"]): ApiClient {
  return { baseUrl, fetch: fetcher };
}
