import type { ScheduleView } from "../../services/connectionService";

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "42 minutes ago", "yesterday", "5 days ago". Whole units, rounded down, so it never claims more time than passed. */
export const relativeTime = (iso: string, now = Date.now()): string => {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "just now";
  for (const [unit, size] of UNITS) {
    if (abs >= size) return relative.format(Math.trunc(seconds / size), unit);
  }
  return "just now";
};

/** Date and time for the tooltip, in the reader's locale. */
export const absoluteTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * One line that says when a mailbox is processed: "Runs every hour", "Runs every day at 08:30 IST (UTC+05:30)", "Automatic processing is off".
 * The backend runs a daily schedule every day (it ignores `dailyInterval`) and reads the time on a UTC+05:30 clock, so that is what is said.
 */
export const describeSchedule = (s: Pick<ScheduleView, "enabled" | "type" | "intervalMinutes" | "dailyTime">): string => {
  if (!s.enabled) return "Automatic processing is off";
  if (s.type === "daily") return `Runs every day at ${s.dailyTime} IST (UTC+05:30)`;
  const minutes = s.intervalMinutes;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "Runs every hour" : `Runs every ${hours} hours`;
  }
  return `Runs every ${minutes} ${plural(minutes, "minute", "minutes")}`;
};
