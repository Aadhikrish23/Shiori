import type { Logger } from "../module/runtime";

type Fields = Record<string, unknown>;

// Standalone Shiori's logger: the module's Logger shape on top of console. Inside Hina the host supplies its own.
// console is looked up at call time (not captured), so a test that swaps console.error still sees the line.
// `fields` is passed through as the second argument and left out when there is none.
const make = (base: Fields): Logger => {
  const merge = (fields?: Fields): Fields | undefined => {
    if (!fields) return Object.keys(base).length ? { ...base } : undefined;
    return { ...base, ...fields };
  };
  const write = (sink: "log" | "warn" | "error", message: string, fields?: Fields) => {
    const merged = merge(fields);
    if (merged) console[sink](message, merged);
    else console[sink](message);
  };
  return {
    info: (message, fields) => write("log", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
    child: (fields) => make({ ...base, ...fields }),
  };
};

export const consoleLogger: Logger = make({});
