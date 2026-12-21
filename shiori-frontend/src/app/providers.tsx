import { useEffect } from "react";
import { useAuth } from "../features/auth/hooks/useAuth";
import { useSessionWatch } from "../features/auth/hooks/useSessionWatch";
import { applyTheme, useThemeStore } from "../store/themeStore";
import { socket, initSocketListeners } from "../services/socket";
import Spinner from "../shared/ui/components/Spinner";
import { ToastProvider } from "../shared/ui/components/Toast";

interface Props {
  children: React.ReactNode;
  /**
   * Where the theme class goes. Left out (standalone): the page's <html>. A host passes its wrapper element, or null
   * while that element does not exist yet (nothing is styled until it does).
   */
  themeTarget?: HTMLElement | null;
}

const Providers = ({ children, themeTarget }: Props) => {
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
    if (themeTarget === null) return;
    applyTheme(theme, themeTarget);
  }, [theme, themeTarget]);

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
