import { useState } from "react";
import type { Connection } from "../../../services/connectionService";
import { useEmailStore } from "../../../store/emailStore";
import type { JobState } from "../../../store/emailStore";

interface Props {
  connections: Connection[];
  /** A message to say now (a run was just started). A new `id` says it again. */
  started?: { id: number; text: string } | null;
}

/** "asha@example.com finished", "billing@example.com failed": what changed between two states of the job store. */
const transitions = (before: Record<string, JobState>, after: Record<string, JobState>, connections: Connection[]): string => {
  const said: string[] = [];
  for (const c of connections) {
    const was = before[c.id]?.phase;
    const now = after[c.id]?.phase;
    if (was === now) continue;
    if (now === "completed") said.push(`${c.address} finished`);
    else if (now === "failed") said.push(`${c.address} failed`);
  }
  return said.join(". ");
};

/**
 * The one polite live region for processing. It speaks when a run is started, finishes or fails, never on a progress
 * tick (the bars are not live). Changes are noticed while rendering, so there is no effect and no extra render pass.
 */
const JobAnnouncer = ({ connections, started }: Props) => {
  const jobs = useEmailStore((s) => s.jobs);
  const [seenJobs, setSeenJobs] = useState(jobs);
  const [seenStart, setSeenStart] = useState(started?.id);
  const [spoken, setSpoken] = useState("");

  if (jobs !== seenJobs) {
    setSeenJobs(jobs);
    const text = transitions(seenJobs, jobs, connections);
    if (text) setSpoken(text);
  }
  if (started?.id !== seenStart) {
    setSeenStart(started?.id);
    if (started) setSpoken(started.text);
  }

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {spoken}
    </div>
  );
};

export default JobAnnouncer;
