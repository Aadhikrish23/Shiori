import { io } from "socket.io-client";
import { connectionKeys } from "../features/connections/hooks/useConnections";
import { jobKeys, messageKeys } from "../features/email/queryKeys";
import { useAuthStore } from "../store/authStore";
import { useEmailStore } from "../store/emailStore";
import { queryClient } from "./queryClient";

export const socket = io(import.meta.env.VITE_SOCKET_URL, {
  withCredentials: true,
  transports: ["websocket"],
  // Connected by Providers once someone is signed in. The server reads the session cookie on connect and puts the
  // socket in its account's room, so the client never sends a join.
  autoConnect: false,
});

interface JobEvent {
  accountId?: string;
  connectionId?: string;
  stage?: string;
  fetched?: number;
  processed?: number;
  /** `job-complete` with `error: true` is how the backend reports a failed run. */
  error?: boolean;
}

/** An event is only for this tab's account, and only when it names a mailbox. */
const forThisAccount = (event: JobEvent | undefined): event is JobEvent & { connectionId: string } =>
  !!event && typeof event.connectionId === "string" && !!useAuthStore.getState().user;

export const initSocketListeners = () => {
  socket.off("connect");
  socket.off("job-progress");
  socket.off("job-complete");

  // A (re)connect may have missed events: ask the server where the runs stand.
  socket.on("connect", () => {
    void queryClient.invalidateQueries({ queryKey: jobKeys.status(useAuthStore.getState().user?.id) });
  });

  socket.on("job-progress", (event: JobEvent) => {
    if (!forThisAccount(event)) return;
    useEmailStore.getState().applyProgress(event.connectionId, event);
  });

  socket.on("job-complete", (event: JobEvent) => {
    if (!forThisAccount(event)) return;
    useEmailStore.getState().finishJob(event.connectionId, event.error === true);
    // New messages, new totals, and the mailbox's own last run and running flag.
    const accountId = useAuthStore.getState().user?.id;
    void queryClient.invalidateQueries({ queryKey: messageKeys.all(accountId) });
    void queryClient.invalidateQueries({ queryKey: connectionKeys.list(accountId) });
  });
};
