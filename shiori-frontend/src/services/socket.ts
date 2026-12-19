import { io } from "socket.io-client";
import { useEmailStore } from "../store/emailStore";

export const socket = io(import.meta.env.VITE_SOCKET_URL, {
  withCredentials: true,
  transports: ["websocket"],
  // Connected by Providers once someone is signed in (the server reads the session cookie on connect).
  autoConnect: false,
});

export const initSocketListeners = () => {
  socket.off("connect");
  socket.off("connect_error");
  socket.off("job-progress");
  socket.off("job-complete");
  socket.off("job-failed");

  socket.on("connect", () => {
    console.log("Socket connected:", socket.id);
  });

  socket.on("connect_error", (err) => {
    console.log("Socket error:", err.message);
  });

  socket.on("job-progress", (data) => {
    useEmailStore.setState((state) => ({
      job: {
        ...(state.job || {}),
        status: "active",
        ...data,
      },
    }));
  });

  socket.on("job-complete", () => {
    useEmailStore.setState((state) => ({
      job: {
        ...(state.job || {}),
        status: "completed",
      },
    }));
  });

  socket.on("job-failed", () => {
    useEmailStore.setState((state) => ({
      job: {
        ...(state.job || {}),
        status: "failed",
      },
    }));
  });
};