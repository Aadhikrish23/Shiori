import { Select } from "../../../shared/ui/components/Field";
import { useLabels } from "../../labels/hooks/useLabels";
import type { ActionFilter, EmailFilters as Filters } from "../hooks/useEmailFilters";
import type { EmailType } from "../../../services/emailService";

interface Props {
  filters: Filters;
  onChange: (patch: Partial<Filters>) => void;
}

const sr = "sr-only";

/** Label, action and type filters. They live in the URL (useEmailFilters); each has a hidden but real label. */
const EmailFilters = ({ filters, onChange }: Props) => {
  const { data: labels = [] } = useLabels();
  // A label from the URL that no longer exists still has to show as chosen, or the select would lie about the list.
  const names = labels.some((l) => l.name === filters.label) || !filters.label ? labels.map((l) => l.name) : [...labels.map((l) => l.name), filters.label];

  return (
    <div className="grid w-full grid-cols-1 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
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

      <label htmlFor="filter-action" className={sr}>
        Action
      </label>
      <Select id="filter-action" className="sm:w-44" value={filters.action} onChange={(e) => onChange({ action: e.target.value as ActionFilter })}>
        <option value="">All actions</option>
        <option value="needs_action">Needs action</option>
        <option value="info">Info</option>
        <option value="waiting">Waiting</option>
        <option value="noise">Noise</option>
        <option value="archived">Archived</option>
        <option value="important">Important</option>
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
