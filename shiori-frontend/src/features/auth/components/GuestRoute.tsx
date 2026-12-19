import { Navigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";

/** Sign in and sign up pages: someone who is already signed in goes straight to the dashboard. */
const GuestRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to="/dashboard" replace />;
  return children;
};

export default GuestRoute;
