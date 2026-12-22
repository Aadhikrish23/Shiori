import { useId, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import Button from "../../../shared/ui/components/Button";
import { Input } from "../../../shared/ui/components/Field";
import Notice from "../../../shared/ui/components/Notice";
import AuthLayout from "../../../shared/ui/layout/AuthLayout";
import AuthField from "../components/AuthField";
import CheckEmail from "../components/CheckEmail";
import FormMessage from "../components/FormMessage";
import GoogleButton from "../components/GoogleButton";
import HinaButton from "../components/HinaButton";
import NewHinaAccount from "../components/NewHinaAccount";
import OrDivider from "../components/OrDivider";
import PasswordInput from "../components/PasswordInput";
import { toAuthFailure } from "../authErrors";
import { returnTarget } from "../authRedirect";
import { useAuth } from "../hooks/useAuth";
import { useAppPath } from "../../../plugin/useAppPath";

type Field = "email" | "password";

const Login = () => {
  const { login, createWithHina } = useAuth();
  const navigate = useNavigate();
  const appPath = useAppPath();
  const location = useLocation();
  const [params] = useSearchParams();
  const ids = useId();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; field?: Field }>();
  const [waitingForLink, setWaitingForLink] = useState(false);

  const emailId = `${ids}-email`;
  const passwordId = `${ids}-password`;
  const messageId = `${ids}-message`;

  const focusField = (form: HTMLFormElement, name: Field) =>
    (form.elements.namedItem(name) as HTMLInputElement | null)?.focus();

  const fail = (form: HTMLFormElement, message: string, field?: Field) => {
    setError({ message, field });
    if (field) focusField(form, field);
  };

  // Editing the field an error points at (or any field, for an error that is not about one) clears it.
  const clearErrorOn = (name: Field) =>
    setError((current) => (current && (!current.field || current.field === name) ? undefined : current));

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const address = email.trim();
    if (!address) return fail(form, "Enter your email address.", "email");
    if (!password) return fail(form, "Enter your password.", "password");

    setError(undefined);
    setSubmitting(true);
    try {
      await login(address, password);
      setPassword("");
      navigate(returnTarget(location.state, appPath("/dashboard")), { replace: true });
    } catch (err) {
      const failure = toAuthFailure(err);
      if (failure.kind === "unverified") {
        setWaitingForLink(true);
      } else if (failure.kind === "invalid") {
        // One message for a wrong password and an unknown email. Keep the email, clear the password, retype.
        setPassword("");
        fail(form, failure.message, "password");
      } else {
        fail(form, failure.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (waitingForLink) {
    return (
      <AuthLayout title="Check your email">
        <CheckEmail
          email={email.trim().toLowerCase()}
          password={password}
          backLabel="Back to sign in"
          onBack={() => {
            setPassword("");
            setWaitingForLink(false);
          }}
        />
      </AuthLayout>
    );
  }

  const verified = params.get("verified");
  const fromGoogleError = params.get("error") === "google";
  const fromHinaError = params.get("error") === "hina";
  const hinaLimited = params.get("error") === "hina_limited";
  const unknownHina = params.get("hina") === "new";

  return (
    <AuthLayout
      title="Sign in to Shiori"
      footer={
        <>
          New to Shiori?{" "}
          <Link to={appPath("/auth/register")} className="font-medium text-accent underline underline-offset-4">
            Create an account
          </Link>
        </>
      }
    >
      {verified === "1" && (
        <Notice tone="ok" className="mb-5">
          Your email is confirmed. Sign in to continue.
        </Notice>
      )}
      {verified === "0" && (
        <Notice tone="warn" className="mb-5">
          That confirmation link is invalid or has expired.{" "}
          <Link to={appPath("/auth/register")} className="font-medium text-accent underline underline-offset-4">
            Create your account again to get a new link.
          </Link>
        </Notice>
      )}
      {fromGoogleError && (
        <Notice tone="danger" className="mb-5">
          Google sign in did not finish. Try again, or sign in with your email and password.
        </Notice>
      )}

      {fromHinaError && (
        <Notice tone="danger" className="mb-5">
          Hina sign in did not finish. Try again, or sign in another way.
        </Notice>
      )}
      {hinaLimited && (
        <Notice tone="danger" className="mb-5">
          Too many attempts. Try again in a few minutes.
        </Notice>
      )}
      {unknownHina && <NewHinaAccount create={createWithHina} />}

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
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
        <AuthField label="Password" htmlFor={passwordId}>
          <PasswordInput
            id={passwordId}
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              clearErrorOn("password");
            }}
            aria-invalid={error?.field === "password" || undefined}
            aria-describedby={error?.field === "password" ? messageId : undefined}
          />
        </AuthField>
        <div className="-mt-2">
          <FormMessage id={messageId} message={error?.message} />
          <Button type="submit" className="mt-2 w-full" loading={submitting}>
            {submitting ? "Signing in" : "Sign in"}
          </Button>
        </div>
      </form>

      <OrDivider />
      <GoogleButton disabled={submitting} />
      <HinaButton disabled={submitting} />
    </AuthLayout>
  );
};

export default Login;
