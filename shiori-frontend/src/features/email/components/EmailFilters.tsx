import { Select } from "../../../shared/ui/components/Field";
import { useLabels } from "../../labels/hooks/useLabels";
import type { ActionFilter, EmailFilters as Filters } from "../hooks/useEmailFilters";
import type { EmailType } from "../../../services/emailService";

interface Props {
  filters: Filters;
  onChange: (patch: Partial<Filters>) => void;
}

const sr = "sr-only";

const SHOW: Array<[ActionFilter, string]> = [
  ["", "All"],
  ["needs_action", "Needs action"],
  ["waiting", "Waiting"],
  ["info", "Info"],
  ["noise", "Noise"],
  ["archived", "Archived"],
  ["important", "Important"],
];

/** What to show (as buttons), then label and type. They live in the URL (useEmailFilters). */
const EmailFilters = ({ filters, onChange }: Props) => {
  const { data: labels = [] } = useLabels();
  // A label from the URL that no longer exists still has to show as chosen, or the select would lie about the list.
  const names = labels.some((l) => l.name === filters.label) || !filters.label ? labels.map((l) => l.name) : [...labels.map((l) => l.name), filters.label];

  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
      <fieldset className="col-span-2 flex w-full flex-wrap gap-1.5">
        <legend className={sr}>Show</legend>
        {SHOW.map(([value, name]) => (
          <label
            key={value}
            className="relative inline-flex min-h-11 cursor-pointer items-center rounded-control border border-line-strong bg-surface px-3 text-sm font-medium text-ink has-checked:border-accent has-checked:bg-accent has-checked:text-accent-ink sm:min-h-8"
          >
            <input type="radio" name="filter-action" id={`filter-action-${value || "all"}`} className="absolute inset-0 cursor-pointer appearance-none rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" checked={filters.action === value} onChange={() => onChange({ action: value })} />
            {name}
          </label>
        ))}
      </fieldset>

      <label htmlFor="filter-label" className={sr}>
        Label
      </label>
      <Select id="filter-label" className="sm:w-44" value={filters.label} onChange={(e) => onChange({ label: e.target.value })}>
        <option value="">All labels</option>
        {names.map((name) => (
          <option key={name} value={name}>
            {name.charAt(0).toUpperCase() + name.slice(1)}
          </option>
        ))}
      </Select>

      <label htmlFor="filter-type" className={sr}>
        Type
      </label>
      <Select id="filter-type" className="sm:w-44" value={filters.type} onChange={(e) => onChange({ type: e.target.value as EmailType | "" })}>
        <option value="">All types</option>
        <option value="primary">Primary</option>
        <option value="alert">Alert</option>
        <option value="update">Update</option>
        <option value="promotion">Promotion</option>
      </Select>
    </div>
  );
};

export default EmailFilters;
