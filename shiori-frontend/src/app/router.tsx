import { lazy, Suspense } from "react";
import { Navigate, Routes, Route } from "react-router-dom";

import Login from "../features/auth/pages/Login";
import Register from "../features/auth/pages/Register";
import Dashboard from "../features/dashboard/pages/Dashboard";
import Labels from "../features/labels/pages/Labels";
import Emails from "../features/email/pages/Emails";
import Settings from "../features/settings/pages/Settings";

import ProtectedRoute from "../features/auth/components/ProtectedRoute";
import GuestRoute from "../features/auth/components/GuestRoute";
import { useAppPath } from "../plugin/useAppPath";

// Component gallery for development only; the constant folds to null in production builds.
const UiGallery = import.meta.env.DEV ? lazy(() => import("../features/dev/UiGallery")) : null;

const AppRouter = () => {
  const appPath = useAppPath();
  return (
    <Routes>
        <Route
          path="/auth/login"
          element={
            <GuestRoute>
              <Login />
            </GuestRoute>
          }
        />
        <Route
          path="/auth/register"
          element={
            <GuestRoute>
              <Register />
            </GuestRoute>
          }
        />
        <Route path="/" element={<Navigate to={appPath("/dashboard")} replace />} />
        {UiGallery && (
          <Route
            path="/dev/ui"
            element={
              <ProtectedRoute>
                <Suspense fallback={null}>
                  <UiGallery />
                </Suspense>
              </ProtectedRoute>
            }
          />
        )}

        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />

        <Route
          path="/labels"
          element={
            <ProtectedRoute>
              <Labels />
            </ProtectedRoute>
          }
        />

        <Route
          path="/emails"
          element={
            <ProtectedRoute>
              <Emails />
            </ProtectedRoute>
          }
        />

        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <Settings />
            </ProtectedRoute>
          }
        />

        {/* An unknown path leads to the dashboard; signed out, the guard sends it on to sign in. */}
        <Route path="*" element={<Navigate to={appPath("/dashboard")} replace />} />
    </Routes>
  );
};

export default AppRouter;
