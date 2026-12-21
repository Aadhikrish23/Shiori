import type { Page } from "@playwright/test";

/**
 * A probe for "unmounting leaves nothing behind" (pluginShell.spec.ts). Installed with `page.addInitScript(installLeakProbe)` it runs
 * before any script of the page, so it sees everything the hosted plugin does from the moment plugin.js is loaded:
 *
 *  - every listener added to the window, the document, <html>, <body>, <head> and to non-element targets (a MediaQueryList, visualViewport),
 *    and the ones removed again;
 *  - every setInterval / setTimeout that is still pending (a timeout that fired, or a cleared timer, is gone from the list);
 *  - every ResizeObserver / IntersectionObserver / MutationObserver that observes something and was not disconnected;
 *  - every uncaught error and unhandled rejection the page saw (the probe's own listeners are added first, so they are not in the lists).
 *
 * Each entry says whether the plugin made it: `plugin` is true when the script URL of the plugin bundle (`/_web/plugin.js`) is in the
 * stack of the call. A listener the host's own router adds is not the plugin's, so the lists can be read as "what the plugin left".
 */
export interface LeakEntry {
  kind: "listener" | "interval" | "timeout" | "observer";
  /** window, document, html, body, head, or the constructor name of any other target; for timers the delay in ms; for observers the class. */
  what: string;
  /** The event type, or an empty string. */
  type: string;
  plugin: boolean;
  /** The top frames of the call (for a failure message). */
  where: string;
}

export interface LeakReport {
  entries: LeakEntry[];
  errors: string[];
}

export function installLeakProbe(): void {
  type W = typeof window & { __leak?: unknown };
  const w = window as W;
  if (w.__leak) return;
  const errors: string[] = [];
  window.addEventListener("error", (event) => errors.push(`error: ${event.message}`));
  window.addEventListener("unhandledrejection", (event) => errors.push(`unhandledrejection: ${String(event.reason)}`));

  const fromPlugin = (stack: string) => /\/_web\/plugin\.js/.test(stack);
  const where = (stack: string) =>
    stack
      .split("\n")
      .slice(3, 6)
      .map((l) => l.trim().replace(/^at /, "").replace(/http:\/\/localhost:5173/g, ""))
      .join(" < ");
  const here = () => new Error().stack ?? "";

  // ---- listeners (window, document, <html>, <body>, <head>, and targets that are not nodes) ----
  interface Listener {
    target: EventTarget;
    type: string;
    callback: unknown;
    capture: boolean;
    what: string;
    plugin: boolean;
    where: string;
  }
  const listeners: Listener[] = [];
  const nameOf = (target: EventTarget): string | null => {
    if (target === window) return "window";
    if (target === document) return "document";
    if (target === document.documentElement) return "html";
    if (target === document.body) return "body";
    if (target === document.head) return "head";
    if (target instanceof Node) return null; // an element the page owns: it goes away with its node
    return target.constructor?.name ?? "target";
  };
  const captureOf = (options: unknown) => (typeof options === "boolean" ? options : Boolean((options as AddEventListenerOptions | undefined)?.capture));
  const proto = EventTarget.prototype;
  const originalAdd = proto.addEventListener;
  const originalRemove = proto.removeEventListener;
  proto.addEventListener = function (this: EventTarget, type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    const what = nameOf(this);
    if (what && callback && !(typeof options === "object" && options?.once)) {
      const capture = captureOf(options);
      if (!listeners.some((l) => l.target === this && l.type === type && l.callback === callback && l.capture === capture)) {
        const stack = here();
        listeners.push({ target: this, type, callback, capture, what, plugin: fromPlugin(stack), where: where(stack) });
      }
    }
    return originalAdd.call(this, type, callback, options);
  } as typeof proto.addEventListener;
  proto.removeEventListener = function (this: EventTarget, type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
    const capture = captureOf(options);
    const at = listeners.findIndex((l) => l.target === this && l.type === type && l.callback === callback && l.capture === capture);
    if (at >= 0) listeners.splice(at, 1);
    return originalRemove.call(this, type, callback, options);
  } as typeof proto.removeEventListener;

  // ---- timers ----
  interface Timer {
    id: number;
    kind: "interval" | "timeout";
    delay: number;
    plugin: boolean;
    where: string;
  }
  const timers = new Map<number, Timer>();
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const stack = here();
    const id = nativeSetInterval(handler as () => void, delay, ...args);
    timers.set(id, { id, kind: "interval", delay: delay ?? 0, plugin: fromPlugin(stack), where: where(stack) });
    return id;
  }) as typeof window.setInterval;
  window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const stack = here();
    let id = 0;
    const run = typeof handler === "function" ? () => { timers.delete(id); return (handler as (...a: unknown[]) => unknown)(...args); } : handler;
    id = nativeSetTimeout(run as () => void, delay, ...(typeof handler === "function" ? [] : args));
    timers.set(id, { id, kind: "timeout", delay: delay ?? 0, plugin: fromPlugin(stack), where: where(stack) });
    return id;
  }) as typeof window.setTimeout;
  window.clearInterval = ((id?: number) => {
    if (id !== undefined) timers.delete(id);
    return nativeClearInterval(id);
  }) as typeof window.clearInterval;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined) timers.delete(id);
    return nativeClearTimeout(id);
  }) as typeof window.clearTimeout;

  // ---- observers ----
  interface Observer {
    instance: object;
    what: string;
    plugin: boolean;
    where: string;
    observing: number;
  }
  const observers: Observer[] = [];
  for (const name of ["ResizeObserver", "IntersectionObserver", "MutationObserver"] as const) {
    const Native = (window as unknown as Record<string, { prototype: Record<string, (...a: unknown[]) => unknown> }>)[name];
    if (!Native) continue;
    const originalObserve = Native.prototype.observe;
    const originalUnobserve = Native.prototype.unobserve;
    const originalDisconnect = Native.prototype.disconnect;
    Native.prototype.observe = function (this: object, ...args: unknown[]) {
      let entry = observers.find((o) => o.instance === this);
      if (!entry) {
        const stack = here();
        entry = { instance: this, what: name, plugin: fromPlugin(stack), where: where(stack), observing: 0 };
        observers.push(entry);
      }
      entry.observing += 1;
      return originalObserve.apply(this, args);
    };
    if (originalUnobserve)
      Native.prototype.unobserve = function (this: object, ...args: unknown[]) {
        const entry = observers.find((o) => o.instance === this);
        if (entry) entry.observing -= 1;
        return originalUnobserve.apply(this, args);
      };
    Native.prototype.disconnect = function (this: object) {
      const at = observers.findIndex((o) => o.instance === this);
      if (at >= 0) observers.splice(at, 1);
      return originalDisconnect.call(this);
    };
  }

  w.__leak = {
    report: (): LeakReport => ({
      entries: [
        ...listeners.map((l): LeakEntry => ({ kind: "listener", what: l.what, type: l.type, plugin: l.plugin, where: l.where })),
        ...[...timers.values()].map((t): LeakEntry => ({ kind: t.kind, what: `${t.delay}ms`, type: "", plugin: t.plugin, where: t.where })),
        ...observers.filter((o) => o.observing > 0).map((o): LeakEntry => ({ kind: "observer", what: o.what, type: "", plugin: o.plugin, where: o.where })),
      ],
      errors: [...errors],
    }),
  };
}

/** What the probe holds now. */
export const leakReport = (page: Page): Promise<LeakReport> =>
  page.evaluate(() => (window as unknown as { __leak: { report: () => LeakReport } }).__leak.report());

/** A short line per entry, for the message of a failed assertion. */
export const describeLeaks = (entries: LeakEntry[]): string[] =>
  entries.map((e) => `${e.plugin ? "plugin" : "host"} ${e.kind} ${e.what}${e.type ? ` ${e.type}` : ""}  (${e.where})`);
