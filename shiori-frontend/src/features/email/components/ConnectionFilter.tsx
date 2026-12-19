import { cn } from "../../../shared/ui/cn";
import ConnectionChip from "../../../shared/ui/components/ConnectionChip";
import { useConnectionColors, useConnections } from "../../connections/hooks/useConnections";
import type { ConnectionSelection } from "../hooks/useConnectionSelection";

const pill =
  "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-control border border-transparent px-2 sm:inline-flex sm:w-auto sm:max-w-full md:min-h-8 " +
  "transition-[background-color,border-color] duration-[120ms] ease-out-soft hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] " +
  "has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent";

interface Props {
  selection: ConnectionSelection;
  className?: string;
}

/**
 * Which mailboxes to show: "All mailboxes" (the default, which also covers mailboxes added later) or any subset.
 * Each mailbox is a checkbox that wears its chip, so the colour in the list and in the filter match. The choice
 * lives in the URL (useConnectionSelection).
 */
const ConnectionFilter = ({ selection, className }: Props) => {
  const { data: connections } = useConnections();
  const colors = useConnectionColors();
  // With one mailbox there is nothing to choose between.
  if (!connections || connections.length < 2) return null;

  const allChosen = selection.selected.length === 0;
  const toggle = (id: string, on: boolean) =>
    selection.select((ticked) => (on ? [...ticked, id] : ticked.filter((x) => x !== id)));

  return (
    <fieldset className={cn("m-0 min-w-0 border-0 p-0", className)}>
      <legend className="mb-1 p-0 text-sm text-muted">Show messages from</legend>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
        <label className={pill}>
          <input
            type="checkbox"
            checked={allChosen}
            // Unticking "All mailboxes" would leave nothing chosen, which is the same thing: the box simply stays ticked.
            onChange={() => selection.select([])}
            className="size-4 shrink-0 accent-[var(--accent)]"
          />
          <span className="text-sm font-medium text-ink">All mailboxes</span>
        </label>
        {connections.map((c) => (
          <label key={c.id} className={pill}>
            <input
              type="checkbox"
              checked={selection.selected.includes(c.id)}
              onChange={(e) => toggle(c.id, e.target.checked)}
              className="size-4 shrink-0 accent-[var(--accent)]"
            />
            <ConnectionChip
              connection={{ id: c.id, address: c.address, provider: c.provider, status: c.status }}
              colorIndex={colors[c.id] ?? 0}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
};

export default ConnectionFilter;
