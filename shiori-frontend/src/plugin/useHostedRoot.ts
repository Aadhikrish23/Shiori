import { useContext } from "react";
import { PluginContext } from "./PluginContext";

/**
 * undefined: the standalone app (it owns the page). null: hosted, and the app's root element is not there yet.
 * An element: hosted, and that element is all the app may touch of the page.
 */
export function useHostedRoot(): HTMLElement | null | undefined {
  return useContext(PluginContext).root;
}
