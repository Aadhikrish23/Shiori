import { useState } from "react";
import { FcGoogle } from "react-icons/fc";
import Button from "../../../shared/ui/components/Button";
import AuthLayout from "../../../shared/ui/layout/AuthLayout";

// Email and password sign in is added in the accounts task; until then Google is the only way in.
const Login = () => {
  const [loading, setLoading] = useState(false);

  const handleLogin = () => {
    setLoading(true);
    window.location.href = `${import.meta.env.VITE_API_BASE_URL}/auth/google`;
  };

  return (
    <AuthLayout
      title="Sign in to Shiori"
      intro="Shiori reads the mailboxes you connect, sorts what needs you first, and keeps the rest out of the way."
    >
      <Button variant="secondary" className="w-full" onClick={handleLogin} loading={loading}>
        {!loading && <FcGoogle size={18} aria-hidden="true" />}
        {loading ? "Opening Google" : "Continue with Google"}
      </Button>
      <p className="mt-4 text-sm text-muted">
        Google sign in asks for your name and email address only. Connecting a mailbox is a separate step you
        choose later.
      </p>
    </AuthLayout>
  );
};

export default Login;
