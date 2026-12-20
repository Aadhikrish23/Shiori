import { useEffect } from "react";
import { useAuth } from "../features/auth/hooks/useAuth";
import { useSessionWatch } from "../features/auth/hooks/useSessionWatch";
import { useThemeStore } from "../store/themeStore";
import { socket, initSocketListeners } from "../services/socket";
import Spinner from "../shared/ui/components/Spinner";
import { ToastProvider } from "../shared/ui/components/Toast";

const Providers = ({ children }: { children: React.ReactNode }) => {
  const { fetchUser, loading, user } = useAuth();
  const { theme } = useThemeStore();

  useEffect(() => {
    fetchUser();
    // fetchUser is recreated on every render; this must run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    initSocketListeners();
  }, []);

  // The socket is for signed-in people only. The server puts each connection in its account's room from the
  // session cookie, so the client sends nothing to join; signing out closes it.
  const signedIn = !!user;
  useSessionWatch(signedIn);
  useEffect(() => {
    if (!signedIn) return;
    socket.connect();
    return () => {
      socket.disconnect();
    };
  }, [signedIn]);

  useEffect(() => {
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.classList.add(theme);
  }, [theme]);

  if (loading) {
    return (
      <div className="p-6">
        <Spinner className="text-muted" label="Loading Shiori" />
      </div>
    );
  }

  return <ToastProvider>{children}</ToastProvider>;
};

export default Providers;
