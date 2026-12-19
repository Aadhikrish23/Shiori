import type { ReactNode } from "react";

interface Props {
  label: string;
  /** The control's id; the label points at it. */
  htmlFor: string;
  hint?: string;
  hintId?: string;
  children: ReactNode;
}

/**
 * Label, optional hint, control. Errors are not rendered here: the auth forms keep one reserved message line
 * (FormMessage) so an error never moves the fields or the button.
 */
const AuthField = ({ label, htmlFor, hint, hintId, children }: Props) => (
  <div className="flex flex-col gap-1.5">
    <label htmlFor={htmlFor} className="text-base font-medium text-ink">
      {label}
    </label>
    {children}
    {hint && (
      <p id={hintId} className="text-sm text-muted">
        {hint}
      </p>
    )}
  </div>
);

export default AuthField;
