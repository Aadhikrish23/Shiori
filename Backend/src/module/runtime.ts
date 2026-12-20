import type { ShioriSettings } from "./settings";

// The same shape as the host's logger (message plus optional fields).
export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

// What the module graph may ask its host for: settings, a logger, the clock and a random source. Inside Hina these
// come from the module context; standalone binds the same shape from its env. Nothing here connects to anything.
export interface Runtime {
  settings: ShioriSettings;
  logger: Logger;
  now(): Date;
  random(): number;
}

export class RuntimeNotBound extends Error {
  constructor() {
    super("Shiori runtime is not bound: call bindRuntime() first");
    this.name = "RuntimeNotBound";
  }
}

let current: Runtime | null = null;

export function bindRuntime(rt: Runtime): void {
  current = rt;
}

export function unbindRuntime(): void {
  current = null;
}

export function runtime(): Runtime {
  if (!current) throw new RuntimeNotBound();
  return current;
}

export function log(): Logger {
  return runtime().logger;
}
