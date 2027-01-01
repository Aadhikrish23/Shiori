import type { Dashboard } from "../../../services/emailService";

const FILLS = ["var(--accent)", "var(--conn-3-ink)", "var(--conn-1-ink)", "var(--conn-2-ink)", "var(--conn-4-ink)", "var(--border-strong)"];

/** Every processed message by label: one stacked bar, and the counts in words under it. */
const SortedBar = ({ labels }: { labels: Dashboard["labels"] }) => (
  <section aria-labelledby="sorted-heading">
    <h2 id="sorted-heading" className="mb-2 text-lg text-ink">
      How your mail was sorted
    </h2>
    <div aria-hidden="true" className="flex h-3.5 gap-0.5 overflow-hidden rounded-full">
      {labels.map((l, i) => (
        <span key={l.category ?? ""} data-testid="label-bar" style={{ flexGrow: l.count, flexBasis: 0, background: FILLS[i % FILLS.length] }} />
      ))}
    </div>
    <ul aria-label="Messages by label" className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-base">
      {labels.map((l, i) => (
        <li key={l.category ?? ""} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: FILLS[i % FILLS.length] }} />
          <span className="font-semibold text-ink">{l.count}</span>
          <span className="capitalize text-muted">{l.category ?? "Uncategorized"}</span>
        </li>
      ))}
    </ul>
  </section>
);

export default SortedBar;
