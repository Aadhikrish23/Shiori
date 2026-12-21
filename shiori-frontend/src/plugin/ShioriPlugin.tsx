import { QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { configureApi, resetApi } from "../services/api";
import { queryClient } from "../services/queryClient";
import { ToastProvider } from "../shared/ui/components/Toast";
import { adoptHostTheme, useThemeStore } from "../store/themeStore";
import { hostFetch } from "./hostFetch";
import type { HostFetcher } from "./hostFetch";
import PluginAuth from "./PluginAuth";
import { PluginContext } from "./PluginContext";
import type { PluginEnv } from "./PluginContext";

/** What the Hina shell hands a module's screens: where its API is and the fetch that adds the sign-in. */
export interface ApiClient {
  baseUrl: string;
  fetch: HostFetcher;
}

interface Props {
  api: ApiClient;
  /** Where the host mounted this module, such as `/app/shiori`. */
  basePath: string;
  /** The host's theme ("light" or "dark"), when the host has one to give. */
  theme?: string;
  children: ReactNode;
}

/**
 * Everything a Shiori page needs inside a host page: its own root element (the only part of the page it styles and
 * the place its dialogs open), the theme class on that element, the API pointed at the module through the host's
 * fetch, the query cache (this bundle's own, never the host's) and the toasts. No socket and no /auth/me call: who
 * the person is comes from the host (PluginAuth asks GET /me through the host's fetch), not from a Shiori session
 * (Providers, which does both, is not used here).
 */
const ShioriPlugin = ({ api, basePath, theme: hostTheme, children }: Props) => {
  // The element exists only after the first commit; the app renders into it from the second one, so nothing ever
  // looks for its root before it is there.
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const theme = useThemeStore((s) => s.theme);

  const fetcher = useMemo(() => hostFetch(api.fetch), [api.fetch]);
  const env = useMemo<PluginEnv>(
    () => ({ basePath, mode: "token", connect: "link", apiBaseUrl: api.baseUrl, fetcher, root }),
    [basePath, api.baseUrl, fetcher, root],
  );

  useLayoutEffect(() => {
    adoptHostTheme(hostTheme);
  }, [hostTheme]);

  useLayoutEffect(() => {
    configureApi(env);
    return resetApi;
  }, [env]);

  return (
    <PluginContext.Provider value={env}>
      <div id="shiori-root" ref={setRoot} className={theme}>
        {root && (
          <QueryClientProvider client={queryClient}>
            <div data-shiori-app="" className="flex min-w-0 flex-1 flex-col">
              <ToastProvider>
                <PluginAuth>{children}</PluginAuth>
              </ToastProvider>
            </div>
          </QueryClientProvider>
        )}
      </div>
    </PluginContext.Provider>
  );
};

export default ShioriPlugin;
