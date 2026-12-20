import axios from "axios";
import { resetSession } from "../features/auth/resetSession";
import { useAuthStore } from "../store/authStore";

const API = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
  withCredentials: true, // important for auth cookies
});

// Which account was signed in when a request left. A 401 only says something about THAT session.
declare module "axios" {
  interface InternalAxiosRequestConfig {
    accountIdAtRequest?: string | null;
  }
}

const signedInAccountId = () => useAuthStore.getState().user?.id ?? null;

API.interceptors.request.use((config) => {
  config.accountIdAtRequest = signedInAccountId();
  return config;
});

// A 401 from anything but the auth endpoints means the session expired (or ended in another tab). Forget the
// account so its data cannot show for whoever signs in next; the protected routes then send the person to sign in.
// The auth endpoints answer 401 for ordinary reasons (wrong password, no session yet) and are handled by their callers.
// A late 401 is ignored when another account has signed in since the request left: it belongs to the old session
// (a slow request of account A must not sign out account B).
API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error) && error.response?.status === 401 && !error.config?.url?.startsWith("/auth/")) {
      if ((error.config?.accountIdAtRequest ?? null) === signedInAccountId()) resetSession();
    }
    return Promise.reject(error);
  },
);

export default API;
