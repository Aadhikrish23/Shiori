import { Pencil, Trash2 } from "lucide-react";
import Button from "../../../shared/ui/components/Button";
import LinkButton from "../../../shared/ui/components/LinkButton";
import type { Connection } from "../../../services/connectionService";
import type { Label } from "../../../services/labelService";
import LabelSwitch from "./LabelSwitch";
import { useAppPath } from "../../../plugin/useAppPath";

interface Props {
  label: Label;
  connections: Connection[];
  colors: Record<string, number>;
  /** How many messages were sorted into it; undefined while unknown. */
  sorted?: number;
  onEdit: (label: Label) => void;
  onDelete: (label: Label) => void;
}

/**
 * One label as a ledger row: name, tags and its actions, then one switch per mailbox. The actions are always on
 * screen (not revealed on hover), so keyboard and touch reach them.
 */
const LabelCard = ({ label, connections, colors, sorted, onEdit, onDelete }: Props) => {
  const appPath = useAppPath();
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="font-sans text-md font-semibold capitalize text-ink">{label.name}</h2>
            {sorted !== undefined && <span className="text-sm text-muted">{sorted === 1 ? "1 message" : `${sorted} messages`}</span>}
          </div>
          {label.tags.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Tags of ${label.name}`}>
              {label.tags.map((tag) => (
                <li key={tag} className="inline-flex h-6 items-center rounded-control border border-line bg-rail px-2 text-xs text-muted">
                  {tag}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted">No tags yet. Add some so Shiori knows what belongs here.</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" aria-label={`Edit ${label.name}`} onClick={() => onEdit(label)}>
            <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
            Edit
          </Button>
          <Button size="sm" variant="danger-quiet" aria-label={`Delete ${label.name}`} onClick={() => onDelete(label)}>
            <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
            Delete
          </Button>
        </div>
      </div>

      <div className="mt-3 border-t border-line pt-3">
        {connections.length > 0 ? (
          <div>
            <p className="text-sm text-muted">Apply in these mailboxes</p>
            <div className="mt-0.5 flex flex-col gap-x-6 sm:flex-row sm:flex-wrap">
              {connections.map((c) => (
                <LabelSwitch key={c.id} label={label} connection={c} colorIndex={colors[c.id] ?? 0} />
              ))}
            </div>
          </div>
        ) : (
          <p className="py-1 text-sm text-muted">
            Connect a mailbox to choose where this label applies.{" "}
            <LinkButton to={appPath("/settings")} variant="ghost" size="sm" className="-ml-1 text-accent">
              Open Settings
            </LinkButton>
          </p>
        )}
      </div>
    </li>
  );
};

export default LabelCard;
