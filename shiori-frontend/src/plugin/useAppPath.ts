import { useCallback, useContext } from "react";
import { PluginContext } from "./PluginContext";

/**
 * Turns an in-app path ("/settings") into the path to link to: the host's base path in front, nothing when standalone.
 * A trailing slash on the base path is ignored ("/shiori/" and "/shiori" are the same; "" and "/" mean no prefix), so a
 * link is never "//settings". The host must not ALSO give its router a basename: the prefix would be applied twice.
 */
export function useAppPath(): (path: string) => string {
  const { basePath } = useContext(PluginContext);
  const prefix = basePath.replace(/\/+$/, "");
  return useCallback((path: string) => prefix + path, [prefix]);
}
