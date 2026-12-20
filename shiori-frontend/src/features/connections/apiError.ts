import axios from "axios";

/** HTTP status of a failed API call, or 0 when there was no answer at all (offline, blocked). */
export const apiStatus = (err: unknown): number => (axios.isAxiosError(err) ? (err.response?.status ?? 0) : 0);

/** The backend's own sentence (`{ message }`) when it sent one. */
export const apiMessage = (err: unknown): string | undefined => {
  if (!axios.isAxiosError(err)) return undefined;
  const message = (err.response?.data as { message?: unknown } | undefined)?.message;
  return typeof message === "string" && message ? message : undefined;
};
