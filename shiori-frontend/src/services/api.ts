import axios from "axios";
import { resetSession } from "../features/auth/resetSession";

const API = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
  withCredentials: true, // important for auth cookies
});

// A 401 from anything but the auth endpoints means the session expired (or ended in another tab). Forget the
// account so its data cannot show for whoever signs in next; the protected routes then send the person to sign in.
// The auth endpoints answer 401 for ordinary reasons (wrong password, no session yet) and are handled by their callers.
API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error) && error.response?.status === 401 && !error.config?.url?.startsWith("/auth/")) {
      resetSession();
    }
    return Promise.reject(error);
  },
);

export default API;
