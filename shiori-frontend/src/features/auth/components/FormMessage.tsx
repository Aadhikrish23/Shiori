import { XCircle } from "lucide-react";

/**
 * The single error line of an auth form. Its height is always reserved (one line), so showing or clearing an
 * error never moves the controls. The region exists before it has text, so screen readers announce the change.
 */
const FormMessage = ({ id, message }: { id: string; message?: string }) => (
  <p id={id} role="alert" className="flex min-h-5 items-start gap-1.5 text-sm text-danger">
    {message && (
      <>
        <XCircle size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </>
    )}
  </p>
);

export default FormMessage;
