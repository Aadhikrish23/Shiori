import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAppPath } from "../../../plugin/useAppPath";
import { completeConnect, ConnectError } from "../../../services/connectionService";
import { useAuthStore } from "../../../store/authStore";
import Layout from "../../../shared/ui/layout/Layout";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import Spinner from "../../../shared/ui/components/Spinner";
import { googleErrorCode, isConnectCode } from "../connectErrors";
import { connectionKeys } from "../hooks/useConnections";

/**
 * Where Google sends the person back inside Hina (the shell page /app/shiori/connect/google): `?code=..&state=..`, or
 * `?error=..` when they said no. It finishes the connect by posting the code and state to the backend (the host's fetch adds
 * the sign-in), then moves on to Settings, which shows the result (`?connected=<id>` or `?error=<code>`) the same way the
 * standalone app's own return trip does.
 *
 * The code and state are single-use secrets: they are read once, taken out of the address before anything is awaited (so they
 * never stay in history, a reload or a shared link), and posted exactly once even when React runs the effect twice.
 */
const ConnectGoogleCallback = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const appPath = useAppPath();
  const queryClient = useQueryClient();
  // The first render's values: the address is cleaned in the effect, and the page must keep working from what it was opened with.
  const [given] = useState(() => ({ code: params.get("code"), state: params.get("state"), error: params.get("error") }));
  const [here] = useState(() => appPath("/connect/google"));
  const started = useRef(false);
  // False once the page is really left (not between React's two effect runs): a late answer must not pull the person back here.
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    navigate(here, { replace: true }); // code and state out of the address, before the first await

    const finish = (query: string) => {
      if (mounted.current) navigate(appPath(`/settings?${query}`), { replace: true });
    };

    void (async () => {
      if (given.error) return finish(`error=${googleErrorCode(given.error)}`);
      if (!given.code) return finish("error=google_failed");
      if (!given.state) return finish("error=state");
      try {
        const { connectionId } = await completeConnect(given.code, given.state);
        void queryClient.invalidateQueries({ queryKey: connectionKeys.list(useAuthStore.getState().user?.id) });
        finish(`connected=${encodeURIComponent(connectionId)}`);
      } catch (err) {
        const code = err instanceof ConnectError ? err.code : "google_failed";
        finish(`error=${isConnectCode(code) ? code : "google_failed"}`);
      }
    })();
  }, [given, here, appPath, navigate, queryClient]);

  return (
    <Layout>
      <SectionHeader as="h1" title="Connecting your mailbox" subtitle="Finishing the connection with Google. This takes a moment." />
      <Spinner className="text-muted" label="Connecting" />
    </Layout>
  );
};

export default ConnectGoogleCallback;
