import type { JobState } from "../../../store/emailStore";

/**
 * How far a run is, 0 to 100. Fetching counts for the first fifth (one tick per fetched message, at most 20), sorting
 * for the rest, as the worker reports them (`stage`, `fetched`, `processed`). Before any event the server's own
 * number is used. A failed run keeps the point it reached.
 */
export const jobPercent = (job: JobState): number => {
  if (job.phase === "completed") return 100;
  let value: number;
  if (job.stage === "fetching") value = Math.min((job.fetched ?? 0) * 0.2, 20);
  else if (job.stage === "processing") value = 20 + ((job.processed ?? 0) / Math.max(job.fetched ?? 0, 1)) * 80;
  else value = job.reported ?? 0;
  return Math.round(Math.min(Math.max(value, 0), 100));
};

/** What the run is doing, in words. */
export const jobLabel = (job: JobState): string => {
  if (job.phase === "completed") return "Done";
  if (job.phase === "failed") return "Failed";
  if (job.phase === "waiting") return "Waiting to start";
  if (job.stage === "fetching") return `Fetching messages (${job.fetched ?? 0})`;
  if (job.stage === "processing") return `Sorting ${job.processed ?? 0} of ${job.fetched ?? 0}`;
  return "Processing";
};
