import { queryClient } from "../../services/queryClient";
import { useAuthStore } from "../../store/authStore";
import { useEmailStore } from "../../store/emailStore";
import { useLabelConfigStore } from "../../store/labelConfigStore";

/**
 * Forgets everything that belongs to the signed-in account: the user, the zustand stores that hold its mail and
 * label data, and the whole query cache. Called whenever a session ends or a new one starts (sign out, sign in,
 * an expired session), so one account's data can never show up for the next person on the same browser tab.
 *
 * Every per-account store must be listed here. The theme store is a device preference and stays.
 */
export const resetSession = () => {
  // Not the store's initial state: `loading` must stay false, or the app would show its start-up spinner again.
  useAuthStore.setState({ user: null, signOutError: null });
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useLabelConfigStore.setState(useLabelConfigStore.getInitialState(), true);
  queryClient.clear();
};
