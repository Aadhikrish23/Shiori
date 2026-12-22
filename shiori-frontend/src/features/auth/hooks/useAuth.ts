import axios from "axios";
import { useNavigate } from "react-router-dom";
import { useAuthStore } from "../../../store/authStore";
import type { User } from "../../../store/authStore";
import API from "../../../services/api";
import { resetSession } from "../resetSession";
import { useAppPath } from "../../../plugin/useAppPath";

export const SIGN_OUT_FAILED = "Could not sign out. Check your connection and try again.";

export const useAuth = () => {
  const { user, loading, setUser, setLoading } = useAuthStore();
  const navigate = useNavigate();
  const appPath = useAppPath();

  const fetchUser = async () => {
    try {
      setLoading(true);
      const res = await API.get<{ user: User | null }>("/auth/me");
      if (res.data.user) setUser(res.data.user);
      else resetSession();
    } catch {
      // No session (or it expired): nothing from an earlier one may stay in memory.
      resetSession();
    } finally {
      setLoading(false);
    }
  };

  /** Signs in. Resolves with the user; rejects with the axios error so the page can tell 401, 403 and 429 apart. */
  const login = async (email: string, password: string) => {
    const res = await API.post<{ user: User }>("/auth/login", { email, password });
    resetSession(); // a new session starts empty, whoever was here before
    useAuthStore.setState({ signedOutOnPurpose: false });
    setUser(res.data.user);
    return res.data.user;
  };

  /** Creates the account the person asked for after "Continue with Hina" found none. */
  const createWithHina = async () => {
    const res = await API.post<{ user: User }>("/auth/hina/create");
    resetSession();
    useAuthStore.setState({ signedOutOnPurpose: false });
    setUser(res.data.user);
  };

  /**
   * Starts a sign up. The server answers the same way whether or not the address is already registered, and mails
   * the confirmation link. Calling it again for the same email and password is how a link is sent again.
   * Nobody is signed in by this (the link has to be confirmed first), so no session state changes.
   */
  const register = async (email: string, password: string, displayName?: string) => {
    const res = await API.post<{ message: string }>("/auth/register", {
      email,
      password,
      ...(displayName ? { displayName } : {}),
    });
    return res.data.message;
  };

  /**
   * Ends the session on the server, then forgets the account and goes to sign in. A 401 means the session was
   * already gone, which is the goal. Any other failure (network, 5xx) leaves the person signed in on this page with
   * a message, because pretending to be signed out while the server session lives on would be worse.
   */
  const logout = async () => {
    useAuthStore.setState({ signOutError: null });
    try {
      await API.post("/auth/logout");
    } catch (err) {
      if (!(axios.isAxiosError(err) && err.response?.status === 401)) {
        useAuthStore.setState({ signOutError: SIGN_OUT_FAILED });
        return;
      }
    }
    useAuthStore.setState({ signedOutOnPurpose: true });
    resetSession();
    navigate(appPath("/auth/login"), { replace: true });
  };

  return {
    user,
    loading,
    fetchUser,
    login,
    createWithHina,
    register,
    logout,
  };
};
