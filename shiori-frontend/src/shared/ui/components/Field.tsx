import { cloneElement, useId } from "react";
import type { ComponentProps, InputHTMLAttributes, ReactElement, SelectHTMLAttributes } from "react";
import { cn } from "../cn";

interface FieldProps {
  label: string;
  hint?: string;
  /** Error text for this field. Shown under the control and announced to screen readers. */
  error?: string;
  /** Exactly one control (Input or Select). It receives id, aria-describedby and aria-invalid. */
  children: ReactElement<{ id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }>;
  className?: string;
}

/** A visible label, optional hint, the control, and its own error underneath. */
export const Field = ({ label, hint, error, children, className }: FieldProps) => {
  const uid = useId();
  const controlId = children.props.id ?? `${uid}-control`;
  const hintId = hint ? `${uid}-hint` : undefined;
  const errorId = error ? `${uid}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={controlId} className="text-base font-medium text-ink">
        {label}
      </label>
      {hint && (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      )}
      {cloneElement(children, { id: controlId, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {error && (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
};

const fieldBase =
  "w-full rounded-control border border-line-strong bg-surface px-3 text-base text-ink placeholder:text-faint " +
  "transition-[border-color] duration-[120ms] ease-out-soft hover:border-ink aria-[invalid=true]:border-danger " +
  // One ring, not a border and a ring side by side: the border turns accent and the outline sits flush against it.
  "focus-visible:border-accent focus-visible:outline-offset-0 aria-[invalid=true]:focus-visible:border-danger aria-[invalid=true]:focus-visible:outline-danger " +
  "disabled:cursor-not-allowed disabled:opacity-50";
const control = `${fieldBase} h-11 md:h-9`;

export const Input = ({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) => (
  <input className={cn(control, className)} {...rest} />
);

export const Select = ({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cn(control, "pr-8", className)} {...rest}>
    {children}
  </select>
);

/** Several lines of text. Same border and focus rules as Input; grows with the person's drag, never past the column. */
export const Textarea = ({ className, ...rest }: ComponentProps<"textarea">) => (
  <textarea className={cn(fieldBase, "min-h-40 resize-y py-2 leading-normal", className)} {...rest} />
);

export default Field;
