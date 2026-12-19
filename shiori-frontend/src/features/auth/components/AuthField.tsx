import { XCircle } from "lucide-react";
import type { ReactNode } from "react";

interface Props {
  label: string;
  /** The control's id; the label points at it. */
  htmlFor: string;
  hint?: string;
  hintId?: string;
  /** The hint is the thing that is wrong: it turns into the error in the same line, so nothing is said twice and nothing moves. */
  hintInvalid?: boolean;
  children: ReactNode;
}

/**
 * Label, optional hint, control. Errors are not rendered here: the auth forms keep one reserved message line
 * (FormMessage) so an error never moves the fields or the button.
 */
const AuthField = ({ label, htmlFor, hint, hintId, hintInvalid, children }: Props) => (
  <div className="flex flex-col gap-1.5">
    <label htmlFor={htmlFor} className="text-base font-medium text-ink">
      {label}
    </label>
    {children}
    {hint && (
      <p id={hintId} role={hintInvalid ? "alert" : undefined} className={hintInvalid ? "flex items-start gap-1.5 text-sm text-danger" : "text-sm text-muted"}>
        {hintInvalid && <XCircle size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" aria-hidden="true" />}
        <span>{hint}</span>
      </p>
    )}
  </div>
);

export default AuthField;
