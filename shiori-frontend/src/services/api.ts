import axios from "axios";
import { resetSession } from "../features/auth/resetSession";
import { useAuthStore } from "../store/authStore";
import type { PluginEnv } from "../plugin/PluginContext";

const API = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
  withCredentials: true, // important for auth cookies
});

// What the instance is when the app runs on its own. configureApi / resetApi put exactly this back.
const standalone = {
  baseURL: API.defaults.baseURL,
  withCredentials: API.defaults.withCredentials,
  adapter: API.defaults.adapter,
  env: API.defaults.env,
};

/** Back to the standalone instance. Safe to call at any time, and when nothing was configured. */
export function resetApi(): void {
  API.defaults.baseURL = standalone.baseURL;
  API.defaults.withCredentials = standalone.withCredentials;
  API.defaults.adapter = standalone.adapter;
  API.defaults.env = standalone.env;
}

/**
 * Points the app's API calls at where its host serves them. Starts from the standalone instance every time, so
 * calling this with the default environment (session mode, no `apiBaseUrl`, no `fetcher`) is the same as never calling
 * it, and it also undoes an earlier plugin configuration. Each setting applies on its own: an `apiBaseUrl` sends calls
 * to `${apiBaseUrl}/api` (unset: the build-time URL stays); token mode sends no cookie; a `fetcher` (the host's fetch,
 * which adds its auth header) replaces the browser's transport.
 */
export function configureApi(env: PluginEnv): void {
  resetApi();
  if (env.apiBaseUrl !== undefined) API.defaults.baseURL = `${env.apiBaseUrl}/api`;
  if (env.mode === "token") API.defaults.withCredentials = false;
  if (env.fetcher) {
    API.defaults.adapter = "fetch";
    API.defaults.env = { ...standalone.env, fetch: env.fetcher };
  }
}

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
