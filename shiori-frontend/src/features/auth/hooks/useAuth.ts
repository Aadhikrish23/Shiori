import { useNavigate } from "react-router-dom";
import { useAuthStore } from "../../../store/authStore";
import type { User } from "../../../store/authStore";
import API from "../../../services/api";

export const useAuth = () => {
  const { user, loading, setUser, setLoading } = useAuthStore();
  const navigate = useNavigate();

  const fetchUser = async () => {
    try {
      setLoading(true);
      const res = await API.get<{ user: User | null }>("/auth/me");
      setUser(res.data.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  /** Signs in. Resolves with the user; rejects with the axios error so the page can tell 401, 403 and 429 apart. */
  const login = async (email: string, password: string) => {
    const res = await API.post<{ user: User }>("/auth/login", { email, password });
    setUser(res.data.user);
    return res.data.user;
  };

  /**
   * Starts a sign up. The server answers the same way whether or not the address is already registered, and mails
   * the confirmation link. Calling it again for the same email and password is how a link is sent again.
   */
  const register = async (email: string, password: string, displayName?: string) => {
    const res = await API.post<{ message: string }>("/auth/register", {
      email,
      password,
      ...(displayName ? { displayName } : {}),
    });
    return res.data.message;
  };

  /** Ends the session on the server, then clears the store and goes to sign in. The local state is cleared even if the call fails. */
  const logout = async () => {
    try {
      await API.post("/auth/logout");
    } catch {
      // Already signed out (401) or the network is down: either way this browser should stop acting signed in.
    } finally {
      setUser(null);
      navigate("/auth/login", { replace: true });
    }
  };

  return {
    user,
    loading,
    fetchUser,
    login,
    register,
    logout,
  };
};
