import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useAuthStore } from "../../../store/authStore";
import Spinner from "../../../shared/ui/components/Spinner";

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth();
  const location = useLocation();
  const signedOutOnPurpose = useAuthStore((s) => s.signedOutOnPurpose);
  if (loading) {
    return (
      <div className="p-6">
        <Spinner className="text-muted" label="Checking your session" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth/login" replace state={signedOutOnPurpose ? undefined : { from: { pathname: location.pathname, search: location.search, hash: location.hash } }} />;
  }

  return children;
};

export default ProtectedRoute;
