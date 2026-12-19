import { useEffect, useRef, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import { toAuthFailure } from "../authErrors";
import { useAuth } from "../hooks/useAuth";

interface Props {
  email: string;
  /** Held in memory only, to send the link again: the server keeps the password with the link it mails. */
  password: string;
  displayName?: string;
  backLabel: string;
  onBack: () => void;
}

/** "We sent a link": shown after sign up, and after a sign in that is waiting on the confirmation link. */
const CheckEmail = ({ email, password, displayName, backLabel, onBack }: Props) => {
  const { register } = useAuth();
  const [sending, setSending] = useState(false);
  const [sentAgain, setSentAgain] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // Replacing the form with this panel would drop keyboard focus; put it on the message instead.
  useEffect(() => {
    root.current?.focus();
  }, []);

  const resend = async () => {
    setSending(true);
    setError("");
    setSentAgain(false);
    try {
      await register(email, password, displayName);
      setSentAgain(true);
    } catch (err) {
      setError(toAuthFailure(err).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div ref={root} tabIndex={-1} role="group" aria-label="Confirmation link sent" className="outline-none">
        <p className="text-base text-ink">
          We sent a link to <strong className="break-all font-semibold">{email}</strong>. Open it to confirm your
          address, then sign in.
        </p>
        <p className="mt-2 text-sm text-muted">The link works for 24 hours. If it has not arrived, check spam or send it again.</p>
      </div>
      {/* One live region for the whole life of the panel, so both outcomes are announced. */}
      <p role="status" className={`mt-4 min-h-5 text-sm ${error ? "text-danger" : "text-ok"}`}>
        {error || (sentAgain ? `Link sent again to ${email}.` : "")}
      </p>
      <div className="mt-3 flex flex-col gap-2">
        <Button variant="secondary" className="w-full" onClick={resend} loading={sending}>
          {sending ? "Sending link" : "Resend link"}
        </Button>
        {/* A link look (underline, accent), like the "Sign in" and "Create account" links on the form it replaces. */}
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 items-center justify-center rounded-control text-base font-medium text-accent underline underline-offset-4 transition-colors duration-[120ms] ease-out-soft hover:text-[color-mix(in_srgb,var(--accent)_80%,var(--text))]"
        >
          {backLabel}
        </button>
      </div>
    </div>
  );
};

export default CheckEmail;
