import { QueryClient } from "@tanstack/react-query";
import axios from "axios";
import { useAuthStore } from "../store/authStore";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A 4xx answer will not change by asking again; a dropped connection might.
      retry: (failures, error) => !(axios.isAxiosError(error) && (error.response?.status ?? 500) < 500) && failures < 2,
      refetchOnWindowFocus: false,
    },
  },
});

// Query keys also carry the account id, but when the signed-in account changes (sign out, then another sign in on the
// same browser) nothing cached for the old one should stay in memory at all.
useAuthStore.subscribe((state, previous) => {
  if ((state.user?.id ?? null) !== (previous.user?.id ?? null)) queryClient.clear();
});
