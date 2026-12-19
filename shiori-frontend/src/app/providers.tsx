import { useEffect } from "react";
import { useAuth } from "../features/auth/hooks/useAuth";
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

  useEffect(() => {
    if (user?.id) {
      socket.emit("join", user.id.toString()); // 🔥 ensure string
    }
  }, [user]);
  // ✅ APPLY THEME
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
