import { CheckCircle2, XCircle } from "lucide-react";
import { useState } from "react";
import { cancelJob } from "../../../services/emailService";
import type { Connection } from "../../../services/connectionService";
import { isLive, useEmailStore } from "../../../store/emailStore";
import type { JobState } from "../../../store/emailStore";
import { cn } from "../../../shared/ui/cn";
import Button from "../../../shared/ui/components/Button";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import { apiStatus } from "../../connections/apiError";
import { jobLabel, jobPercent } from "../lib/jobProgress";

interface RowProps {
  connection: Connection;
  colorIndex: number;
  job: JobState;
}

/** Why a cancel did not work, in words. A job a worker already holds cannot be removed (the backend answers 409). */
const cancelMessage = (status: number): string | null => {
  if (status === 409) return "This run has already started and cannot be cancelled. It will finish by itself.";
  if (status === 0) return "Could not reach Shiori. Check your connection and try again.";
  if (status === 404 || status === 400) return null; // it is gone already
  return "Could not cancel this run. Try again in a moment.";
};

const JobRow = ({ connection, colorIndex, job }: RowProps) => {
  const clearJob = useEmailStore((s) => s.clearJob);
  const [cancelling, setCancelling] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const percent = jobPercent(job);
  const finished = job.phase === "completed" || job.phase === "failed";

  const cancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setProblem(null);
    try {
      await cancelJob(connection.id);
      clearJob(connection.id);
    } catch (err) {
      const message = cancelMessage(apiStatus(err));
      if (message) setProblem(message);
      else clearJob(connection.id);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      {/*
        A fixed grid, so the figures never move: the chip, then what it is doing (it wraps, it does not push), then the
        percentage in a column of its own. On phones the status takes a second line under the chip.
      */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
        <div className="min-w-0 max-w-full">
          <ConnectionChip connection={{ id: connection.id, address: connection.address, provider: connection.provider }} colorIndex={colorIndex} />
        </div>
        <div className="col-span-2 row-start-2 flex min-w-0 items-center justify-between gap-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          <span
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 text-sm",
              job.phase === "failed" ? "font-medium text-danger" : job.phase === "completed" ? "font-medium text-ok" : "text-muted",
            )}
          >
            {job.phase === "completed" && <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />}
            {job.phase === "failed" && <XCircle size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />}
            <span className="min-w-0">{jobLabel(job)}</span>
          </span>
          {/* Only a queued run can be removed: the backend refuses once a worker holds it. */}
          {job.phase === "waiting" && (
            <Button size="sm" variant="ghost" className="shrink-0" loading={cancelling} aria-label={`Cancel ${connection.address}`} onClick={() => void cancel()}>
              Cancel
            </Button>
          )}
        </div>
        <span className="col-start-2 row-start-1 min-w-[4ch] whitespace-nowrap text-right text-sm tabular-nums text-muted sm:col-start-3">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={`Progress for ${connection.address}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="mt-2 h-2 overflow-hidden rounded-full bg-line"
      >
        {/* Grows with transform, not width: nothing here animates layout. */}
        <div
          className={cn(
            "h-full origin-left rounded-full transition-transform duration-200 ease-out-soft",
            job.phase === "failed" ? "bg-danger" : job.phase === "completed" ? "bg-ok" : "bg-accent",
          )}
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>
      {finished && job.phase === "failed" && (
        <p className="mt-1.5 text-sm text-muted">This run stopped before it finished. Run it again from Process mailboxes.</p>
      )}
      {problem && (
        <p role="alert" className="mt-1.5 text-sm text-danger">
          {problem}
        </p>
      )}
    </li>
  );
};

interface Props {
  connections: Connection[];
  colors: Record<string, number>;
  className?: string;
}

/**
 * One progress bar per mailbox that has a run: queued, running, or finished in this session. Driven by the job store
 * (process answers, job-status, socket events). The bars are plain `progressbar`s; what is announced is decided by
 * JobAnnouncer, so a screen reader is told about starts and ends, not every tick.
 */
const JobProgress = ({ connections, colors, className }: Props) => {
  const jobs = useEmailStore((s) => s.jobs);
  const clearFinished = useEmailStore((s) => s.clearFinished);
  const shown = connections.filter((c) => jobs[c.id]);
  if (shown.length === 0) return null;
  const anyFinished = shown.some((c) => !isLive(jobs[c.id]));

  return (
    <section aria-label="Processing" className={className}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold">Processing</h3>
        {anyFinished && (
          <Button size="sm" variant="ghost" className="-mr-3" onClick={clearFinished}>
            Clear finished
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line">
        {shown.map((c) => (
          <JobRow key={c.id} connection={c} colorIndex={colors[c.id] ?? 0} job={jobs[c.id]} />
        ))}
      </ul>
    </section>
  );
};

export default JobProgress;
