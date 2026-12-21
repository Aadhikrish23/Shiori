// hostedSetup first: it has to run before the theme store is created (see hostedSetup.ts).
import "./hostedSetup";
import "./plugin.css";
import * as plugin from "./index";

// A built plugin registers itself where the shell looks for it (docs/module-contract.md, section 9 in the Hina repo).
const w = window as unknown as { __hinaPlugins?: Record<string, unknown> };
(w.__hinaPlugins ??= {}).shiori = plugin;
