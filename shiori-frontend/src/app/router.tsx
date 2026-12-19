import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";

import Login from "../features/auth/pages/Login";
import Dashboard from "../features/dashboard/pages/Dashboard";
import Labels from "../features/labels/pages/Labels";
// import Processing from "../features/email/pages/Processing";
import Emails from "../features/email/pages/Emails";
import Settings from "../features/settings/pages/Settings";

import ProtectedRoute from "../features/auth/components/ProtectedRoute";

// Component gallery for development only; the constant folds to null in production builds.
const UiGallery = import.meta.env.DEV ? lazy(() => import("../features/dev/UiGallery")) : null;

const AppRouter = () => {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/auth/login" element={<Login />} />
        <Route path="/" element={<Login />} />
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
      </Routes>
    </BrowserRouter>
  );
};

export default AppRouter;
