import axios from "axios";
import { useEffect } from "react";
import API from "../../../services/api";
import { useAuthStore } from "../../../store/authStore";
import type { User } from "../../../store/authStore";
import { resetSession } from "../resetSession";

/** At most one check this often, however many focus and visibility events a tab switch fires. */
export const SESSION_CHECK_MIN_GAP_MS = 3000;

/**
 * The session cookie is shared by every tab of the browser, so another tab can sign out, or sign in as someone else,
 * while this one sits on an account's data. When the tab becomes visible or gets focus, ask the server who the
 * session belongs to; if that is nobody, or not the account this tab shows, forget the account so the protected
 * routes send the person to sign in. A failed check (offline, 5xx) changes nothing.
 */
export const useSessionWatch = (signedIn: boolean) => {
  useEffect(() => {
    if (!signedIn) return;
    let lastCheck = Date.now(); // the session was just confirmed by sign in or by the first /auth/me
    let checking = false;

    const check = async () => {
      const shown = useAuthStore.getState().user?.id;
      if (!shown || checking || Date.now() - lastCheck < SESSION_CHECK_MIN_GAP_MS) return;
      lastCheck = Date.now();
      checking = true;
      try {
        const res = await API.get<{ user: User | null }>("/auth/me");
        // The answer is about the session as it was when asked; ignore it if this tab's account changed meanwhile.
        if (useAuthStore.getState().user?.id !== shown) return;
        if (res.data.user?.id !== shown) resetSession();
      } catch (err) {
        if (axios.isAxiosError(err) && err.response?.status === 401 && useAuthStore.getState().user?.id === shown) {
          resetSession();
        }
      } finally {
        checking = false;
      }
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, [signedIn]);
};
