import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import type { KeyboardEvent } from "react";
import Button from "../../../shared/ui/components/Button";
import { Input } from "../../../shared/ui/components/Field";
import { LABEL_LIMITS } from "../../../services/labelService";
import { useTagSuggestions } from "../hooks/useLabels";

interface Props {
  /** The label name: suggestions are tags other labels with this name used. */
  keyword: string;
  tags: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}

/** Normalises a typed tag the way the backend stores it (trimmed, lower case). */
const clean = (value: string) => value.trim().toLowerCase();

const TagInput = ({ keyword, tags, onChange, disabled }: Props) => {
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const uid = useId();
  const suggestions = useTagSuggestions(keyword).filter((t) => !tags.includes(t));

  const add = (raw: string): boolean => {
    const tag = clean(raw);
    if (!tag) return false;
    if (tags.includes(tag)) {
      setProblem(`“${tag}” is already added.`);
      return false;
    }
    if (tag.length > LABEL_LIMITS.tag) {
      setProblem(`A tag can be up to ${LABEL_LIMITS.tag} characters.`);
      return false;
    }
    if (tags.length >= LABEL_LIMITS.tags) {
      setProblem(`A label can have up to ${LABEL_LIMITS.tags} tags.`);
      return false;
    }
    setProblem(null);
    onChange([...tags, tag]);
    return true;
  };

  const addDraft = () => {
    if (add(draft)) setDraft("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter adds the tag; it must not submit the label form around this field.
    if (e.key === "Enter") {
      e.preventDefault();
      addDraft();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${uid}-tag`} className="text-base font-medium text-ink">
        Tags
      </label>
      <p id={`${uid}-hint`} className="-mt-1 text-sm text-muted">
        Words that tell Shiori which messages belong here. Up to {LABEL_LIMITS.tags}.
      </p>

      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Tags of this label">
          {tags.map((tag) => (
            <li
              key={tag}
              className="inline-flex h-7 items-center gap-1 rounded-control border border-line-strong bg-rail pl-2 text-sm text-ink"
            >
              <span className="max-w-[16rem] truncate">{tag}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove tag ${tag}`}
                onClick={() => onChange(tags.filter((t) => t !== tag))}
                className="inline-flex size-11 items-center justify-center rounded-control text-muted hover:text-ink md:size-7"
              >
                <X size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex gap-2">
        <Input
          id={`${uid}-tag`}
          value={draft}
          disabled={disabled}
          autoComplete="off"
          placeholder="Add a tag"
          aria-describedby={`${uid}-hint${problem ? ` ${uid}-problem` : ""}`}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem(null);
          }}
          onKeyDown={onKeyDown}
        />
        <Button variant="secondary" disabled={disabled || !draft.trim()} onClick={addDraft}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Add tag
        </Button>
      </div>
      {problem && (
        <p id={`${uid}-problem`} className="text-sm text-danger">
          {problem}
        </p>
      )}

      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm text-muted">Others used:</span>
          {suggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              disabled={disabled}
              aria-label={`Add tag ${tag}`}
              onClick={() => add(tag)}
              className="inline-flex h-11 items-center rounded-control border border-dashed border-line-strong px-2 text-sm text-ink hover:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] md:h-7"
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default TagInput;
