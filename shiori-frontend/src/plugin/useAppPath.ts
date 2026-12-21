import { useCallback, useContext } from "react";
import { PluginContext } from "./PluginContext";

/** Turns an in-app path ("/settings") into the path to link to: the host's base path in front, nothing when standalone. */
export function useAppPath(): (path: string) => string {
  const { basePath } = useContext(PluginContext);
  return useCallback((path: string) => basePath + path, [basePath]);
}
