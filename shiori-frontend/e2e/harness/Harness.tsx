import { useEffect, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import AppRouter from "../../src/app/router";
import Providers from "../../src/app/providers";
import { queryClient } from "../../src/services/queryClient";
import { PluginContext, type PluginEnv } from "../../src/plugin/PluginContext";

/** Tells the test where the router is (a MemoryRouter has no address bar to read). */
const LocationProbe = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    window.__seam.path = pathname;
  }, [pathname]);
  return null;
};

/**
 * The app the way a host mounts it: inside a router the host owns, under `base`, with the theme class on a wrapper
 * element (`useTarget`) instead of <html>.
 */
export const Harness = ({ base, at, useTarget }: { base: string; at: string; useTarget: boolean }) => {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const env: PluginEnv = { basePath: base, mode: "session", connect: "redirect" };
  const app = (
    <Routes>
      <Route path={`${base}/*`} element={<AppRouter />} />
    </Routes>
  );
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`${base}${at}`]}>
        <PluginContext.Provider value={env}>
          <LocationProbe />
          {useTarget ? (
            <div id="shiori-root" ref={setTarget}>
              <Providers themeTarget={target}>{app}</Providers>
            </div>
          ) : (
            <Providers>{app}</Providers>
          )}
        </PluginContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};
