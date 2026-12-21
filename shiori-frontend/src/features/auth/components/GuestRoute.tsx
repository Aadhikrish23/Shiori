import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { returnTarget } from "../authRedirect";
import { useAppPath } from "../../../plugin/useAppPath";

/**
 * Sign in and sign up pages. Someone who is already signed in leaves them: to the page a protected route sent them
 * away from, otherwise the dashboard. Doing this here (not only in the sign in handler) means a sign in that has just
 * succeeded and this redirect always agree, so they cannot race. Providers shows its own spinner until the first
 * session check is done, so `loading` is never true here.
 */
const GuestRoute = ({ children }: { children: React.ReactNode }) => {
  const { user } = useAuth();
  const location = useLocation();
  const appPath = useAppPath();
  if (user) return <Navigate to={returnTarget(location.state, appPath("/dashboard"))} replace />;
  return children;
};

export default GuestRoute;
