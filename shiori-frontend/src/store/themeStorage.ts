/**
 * The localStorage key the theme is kept under. "theme" when Shiori runs on its own. The Hina plugin changes it to its
 * own name (plugin/hostedSetup.ts, the first thing the plugin bundle runs) before the theme store reads it, so a hosted
 * Shiori never reads or writes a key the host page may use for itself.
 */
export const themeStorage = { key: "theme" };
