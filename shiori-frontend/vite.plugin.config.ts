import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import type { Plugin, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import prefixSelector from "postcss-prefix-selector";
import type { Plugin as PostcssPlugin } from "postcss";

// Builds ../Backend/web/dist/plugin.js (+ plugin.css and fonts/): a classic script for the Hina shell that reuses the
// shell's React, ReactDOM and router (window.HinaShared). Recipe: E:\Hina\modules-dev\dummy\web\vite.config.ts.
// Run with `npm run build:plugin`, check with `npm run check:plugin`.

const ROOT = "#shiori-root";

/** Removes every @layer wrapper (and the order statement), keeping the rules in their source order. See plugin/plugin.css. */
const unlayer: PostcssPlugin = {
  postcssPlugin: "shiori-unlayer",
  Once(root) {
    root.walkAtRules("layer", (layer) => {
      if (layer.nodes) layer.replaceWith(layer.nodes);
      else layer.remove();
    });
  },
};

/** Puts #shiori-root in front of a selector: the page-level ones (:root, html, body, :host) become #shiori-root itself. */
const scopeSelector = (_prefix: string, selector: string, prefixed: string): string => {
  const s = selector.trim();
  if (s === ROOT || s.startsWith(`${ROOT} `) || s.startsWith(`${ROOT}.`) || s.startsWith(`${ROOT}:`) || s.startsWith(`${ROOT}[`)) return s;
  if (s === ":root" || s === ":host" || s === "html" || s === "body") return ROOT;
  if (s === ".dark") return `${ROOT}.dark`;
  return prefixed;
};

/**
 * A library build inlines every asset as a base64 string, which would put ~350 kB of fonts into plugin.css. This moves
 * them out again: each font becomes a file in fonts/ next to plugin.css, named by its content, and the CSS points at it
 * with a relative URL, so it resolves against wherever the host serves the folder (/m/<id>/_web/) and the browser only
 * fetches the subsets a page uses.
 */
const extractFonts = (): Plugin => ({
  name: "shiori-extract-fonts",
  apply: "build",
  enforce: "post",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== "asset" || !file.fileName.endsWith(".css")) continue;
      const css = String(file.source).replace(/url\(\s*(["']?)data:font\/(woff2?);base64,([A-Za-z0-9+/=]+)\1\s*\)/g, (_match, quote: string, ext: string, base64: string) => {
        const bytes = Buffer.from(base64, "base64");
        const fileName = `fonts/${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.${ext}`;
        this.emitFile({ type: "asset", fileName, source: bytes });
        return `url(${quote}./${fileName}${quote})`;
      });
      file.source = css;
    }
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), extractFonts()] as PluginOption[],
  define: {
    "process.env.NODE_ENV": '"production"',
    // The hosted app is told where its API is (api.baseUrl from the shell), never by the build: the standalone app's own
    // backend address from the environment must not end up in a bundle that runs inside someone else's page.
    "import.meta.env.VITE_API_BASE_URL": '""',
    "import.meta.env.VITE_SOCKET_URL": '""',
  },
  css: {
    postcss: { plugins: [unlayer, prefixSelector({ prefix: ROOT, transform: scopeSelector })] },
  },
  build: {
    outDir: "../Backend/web/dist",
    emptyOutDir: true,
    // The app's public/ folder (favicon, icons) belongs to the standalone page, not to the plugin.
    copyPublicDir: false,
    cssCodeSplit: false,
    lib: { entry: "src/plugin/plugin-entry.ts", formats: ["iife"], name: "HinaPluginShiori", fileName: () => "plugin.js", cssFileName: "plugin" },
    rollupOptions: {
      external: ["react", "react-dom", "react/jsx-runtime", "react-router-dom"],
      output: {
        // A page without the shell's shared libraries (a host that forgot to set window.HinaShared, or a test page) must not get an uncaught
        // ReferenceError out of this script: the module just does not register, and the console says why. The whole bundle sits in the else branch.
        banner: 'if(!window.HinaShared){console.error("Shiori plugin: window.HinaShared is missing (the shell sets it before it loads plugin.js), so the module was not registered.")}else{',
        footer: "}",
        globals: {
          react: "HinaShared.React",
          "react-dom": "HinaShared.ReactDOM",
          "react/jsx-runtime": "HinaShared.ReactJSXRuntime",
          "react-router-dom": "HinaShared.ReactRouterDOM",
        },
      },
    },
  },
});
