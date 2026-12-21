import { themeStorage } from "../store/themeStorage";

/**
 * Runs first in the plugin bundle (plugin-entry.ts imports it before anything that touches the theme), so the theme
 * store, which reads its stored value when it is created, looks under Shiori's own key and never at the host's "theme".
 */
themeStorage.key = "shiori:theme";
