import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import Scheduler from "../../email/components/Scheduler";
import { describeSchedule } from "../format";
import type { Connection } from "../../../services/connectionService";

interface Props {
  connection: Connection;
  onGone: () => void;
}

/**
 * The Schedule row of a mailbox's description list: one dd that says when it runs and toggles the editor,
 * and a second dd (spanning both columns) holding the editor while it is open.
 */
const ConnectionSchedule = ({ connection, onGone }: Props) => {
  const [open, setOpen] = useState(false);
  const regionId = useId();

  return (
    <>
      <dd className="min-w-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? regionId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="-my-1 inline-flex min-h-11 items-center gap-1.5 rounded-control py-1 pr-2 text-left text-base text-ink hover:text-accent md:min-h-8"
        >
          <span className="sr-only">Schedule: </span>
          {describeSchedule(connection.schedule)}
          <ChevronDown
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className={open ? "shrink-0 rotate-180 text-muted" : "shrink-0 text-muted"}
          />
          <span className="sr-only">{open ? "Hide schedule" : "Edit schedule"}</span>
        </button>
      </dd>
      {open && (
        <dd id={regionId} className="col-span-2 mt-1 rounded-panel border border-line bg-bg p-4">
          <Scheduler connectionId={connection.id} onGone={onGone} />
        </dd>
      )}
    </>
  );
};

export default ConnectionSchedule;
