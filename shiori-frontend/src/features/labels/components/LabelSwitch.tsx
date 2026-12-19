import { useState } from "react";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import type { Connection } from "../../../services/connectionService";
import type { Label } from "../../../services/labelService";
import { useSetLabelOptOut } from "../hooks/useLabels";
import { cn } from "../../../shared/ui/cn";

interface Props {
  label: Label;
  connection: Connection;
  colorIndex: number;
}

/**
 * "Apply in <mailbox>": on means this label sorts that mailbox's mail. It moves at once and moves back, with a
 * plain message, if the server does not accept it. The accessible name is "<label>: Apply in <address>".
 */
const LabelSwitch = ({ label, connection, colorIndex }: Props) => {
  const optOut = useSetLabelOptOut();
  const [failure, setFailure] = useState<string | null>(null);
  const applied = !(label.optedOutConnectionIds ?? []).includes(connection.id);

  const toggle = (nextApplied: boolean) => {
    if (optOut.isPending) return;
    setFailure(null);
    optOut.mutate(
      { labelId: label.id, connectionId: connection.id, optedOut: !nextApplied },
      {
        onError: () =>
          setFailure(
            `Could not switch ${label.name} ${nextApplied ? "on" : "off"} for ${connection.address}. It is still ${nextApplied ? "off" : "on"}.`,
          ),
      },
    );
  };

  return (
    <div className="min-w-0">
      <label
        className={cn(
          "inline-flex min-h-11 max-w-full cursor-pointer items-center gap-3 rounded-control md:min-h-9",
          optOut.isPending && "cursor-progress",
        )}
      >
        <span className="relative inline-flex h-5 w-9 shrink-0">
          <input
            type="checkbox"
            role="switch"
            checked={applied}
            aria-busy={optOut.isPending || undefined}
            onChange={(e) => toggle(e.target.checked)}
            className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0"
          />
          {/* The track: filled with the knob on the right when on. Position and fill show the state, not colour alone. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full border border-line-strong bg-surface transition-[background-color,border-color] duration-[120ms] ease-out-soft peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-checked:[&>span]:translate-x-4 peer-checked:[&>span]:bg-accent-ink"
          >
            <span className="absolute left-0.5 top-0.5 size-3.5 rounded-full bg-muted transition-transform duration-[120ms] ease-out-soft" />
          </span>
        </span>
        <span className="sr-only">{label.name}: </span>
        <span className="shrink-0 whitespace-nowrap text-sm text-muted">Apply in</span>
        <ConnectionChip connection={{ id: connection.id, address: connection.address, provider: connection.provider, status: connection.status }} colorIndex={colorIndex} />
      </label>
      {failure && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {failure}
        </p>
      )}
    </div>
  );
};

export default LabelSwitch;
