import { useId, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import Button from "../../../shared/ui/components/Button";
import { Input } from "../../../shared/ui/components/Field";
import AuthLayout from "../../../shared/ui/layout/AuthLayout";
import AuthField from "../components/AuthField";
import CheckEmail from "../components/CheckEmail";
import FormMessage from "../components/FormMessage";
import GoogleButton from "../components/GoogleButton";
import HinaButton from "../components/HinaButton";
import OrDivider from "../components/OrDivider";
import PasswordInput from "../components/PasswordInput";
import { toAuthFailure } from "../authErrors";
import { useAuth } from "../hooks/useAuth";
import { useAppPath } from "../../../plugin/useAppPath";

type Field = "email" | "password";

// Same minimum as the server (Backend authService MIN_PASSWORD_LENGTH); the server stays the authority.
const MIN_PASSWORD = 10;
const TOO_SHORT = `Password must be at least ${MIN_PASSWORD} characters.`;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const Register = () => {
  const { register } = useAuth();
  const appPath = useAppPath();
  const ids = useId();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; field?: Field }>();
  const [sentTo, setSentTo] = useState<string>();

  const nameId = `${ids}-name`;
  const emailId = `${ids}-email`;
  const passwordId = `${ids}-password`;
  const hintId = `${ids}-hint`;
  const messageId = `${ids}-message`;

  // The length rule is already printed under the field as its hint: when it is broken the hint says so, in the same line.
  const shortPassword = error?.field === "password" && error.message === TOO_SHORT;

  const fail = (form: HTMLFormElement, message: string, field?: Field) => {
    setError({ message, field });
    if (field) (form.elements.namedItem(field) as HTMLInputElement | null)?.focus();
  };

  // Editing the field an error points at (or any field, for an error that is not about one) clears it.
  const clearErrorOn = (name: Field) =>
    setError((current) => (current && (!current.field || current.field === name) ? undefined : current));

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const address = email.trim().toLowerCase();
    if (!address) return fail(form, "Enter your email address.", "email");
    if (!EMAIL_PATTERN.test(address)) return fail(form, "Enter a valid email address.", "email");
    if (password.length < MIN_PASSWORD) {
      return fail(form, TOO_SHORT, "password");
    }

    setError(undefined);
    setSubmitting(true);
    try {
      await register(address, password, name.trim() || undefined);
      setSentTo(address);
    } catch (err) {
      const failure = toAuthFailure(err);
      if (failure.kind === "bad-input") {
        fail(form, failure.message, /email/i.test(failure.message) ? "email" : "password");
      } else {
        fail(form, failure.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (sentTo) {
    return (
      <AuthLayout title="Check your email">
        <CheckEmail
          email={sentTo}
          password={password}
          displayName={name.trim() || undefined}
          backLabel="Use a different email"
          onBack={() => {
            setPassword(""); // it was only kept to send the link again
            setSentTo(undefined);
          }}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      intro="You connect mailboxes after you sign in."
      footer={
        <>
          Already have an account?{" "}
          <Link to={appPath("/auth/login")} className="font-medium text-accent underline underline-offset-4">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <AuthField label="Name (optional)" htmlFor={nameId}>
          <Input
            id={nameId}
            name="name"
            type="text"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
          />
        </AuthField>
        <AuthField label="Email" htmlFor={emailId}>
          <Input
            id={emailId}
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              clearErrorOn("email");
            }}
            aria-invalid={error?.field === "email" || undefined}
            aria-describedby={error?.field === "email" ? messageId : undefined}
          />
        </AuthField>
        <AuthField
          label="Password"
          htmlFor={passwordId}
          hint={shortPassword ? TOO_SHORT : `At least ${MIN_PASSWORD} characters.`}
          hintId={hintId}
          hintInvalid={shortPassword}
        >
          <PasswordInput
            id={passwordId}
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              clearErrorOn("password");
            }}
            aria-invalid={error?.field === "password" || undefined}
            aria-describedby={error?.field === "password" && !shortPassword ? `${hintId} ${messageId}` : hintId}
          />
        </AuthField>
        <div className="-mt-2">
          <FormMessage id={messageId} message={shortPassword ? undefined : error?.message} />
          <Button type="submit" className="mt-2 w-full" loading={submitting}>
            {submitting ? "Creating account" : "Create account"}
          </Button>
        </div>
      </form>

      <OrDivider />
      <GoogleButton disabled={submitting} />
      <HinaButton disabled={submitting} />
    </AuthLayout>
  );
};

export default Register;
