import { useEffect, useState } from "react";
import axios from "axios";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import API from "../../../services/api";
import { useAuthStore } from "../../../store/authStore";
import { resetSession } from "../../auth/resetSession";
import Button from "../../../shared/ui/components/Button";
import Notice from "../../../shared/ui/components/Notice";
import Panel from "../../../shared/ui/components/Panel";
import { useHinaSignIn } from "../../auth/hooks/useHinaSignIn";

/** What the backend's Hina callback reports after "Link Hina account" (`/settings?hina=...`). */
const OUTCOMES = {
  linked: { tone: "ok", text: "Hina is linked. You can now sign in to Shiori with Hina." },
  taken: { tone: "danger", text: "That Hina account is already linked to another Shiori account." },
  failed: { tone: "danger", text: "Linking Hina did not finish. Try again." },
} as const;

/** Attaches Hina to the signed-in account. Shown only when this server offers Sign in with Hina. */
const HinaLinkPanel = () => {
  const offered = useHinaSignIn();
  const [params, setParams] = useSearchParams();
  const [outcome] = useState(() => params.get("hina"));
  const [opening, setOpening] = useState(false);
  const accountId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const queryKey = ["auth", "hina-link", accountId];
  const status = useQuery({
    queryKey,
    queryFn: async () => (await API.get<{ linked: boolean; canUnlink: boolean }>("/auth/hina/link")).data,
    enabled: offered && !!accountId,
  });
  // A 401 from an /auth/ call is not handled globally: here it means the session is gone.
  const onAuthError = (err: unknown) => {
    if (axios.isAxiosError(err) && err.response?.status === 401) resetSession();
  };
  const link = useMutation({
    mutationFn: async () => (await API.post<{ url: string }>("/auth/hina/link")).data.url,
    onSuccess: (url) => {
      setOpening(true);
      window.location.href = url;
    },
    onError: onAuthError,
  });
  const unlink = useMutation({
    mutationFn: () => API.delete("/auth/hina/link"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: onAuthError,
  });

  // The outcome is shown once: a reload or a copied address does not repeat it.
  useEffect(() => {
    if (!params.has("hina")) return;
    const next = new URLSearchParams(params);
    next.delete("hina");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setOpening(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  if (!offered) return null;
  const result = outcome && Object.hasOwn(OUTCOMES, outcome) ? OUTCOMES[outcome as keyof typeof OUTCOMES] : null;

  return (
    <Panel title="Sign in with Hina" description="Link your Hina account to sign in to this Shiori account with it.">
      {result && (
        <Notice tone={result.tone} className="mb-4">
          {result.text}
        </Notice>
      )}
      {(link.isError || unlink.isError) && (
        <Notice tone="danger" className="mb-4">
          Shiori could not change the link. Try again.
        </Notice>
      )}
      {status.data?.linked ? (
        status.data.canUnlink ? (
          <Button variant="secondary" loading={unlink.isPending} onClick={() => unlink.mutate()}>
            Unlink Hina
          </Button>
        ) : (
          <p className="text-base text-muted">Hina is linked. It is the only way to sign in to this account, so it cannot be removed.</p>
        )
      ) : (
        <Button variant="secondary" loading={opening || link.isPending} disabled={status.isPending} onClick={() => link.mutate()}>
          {opening || link.isPending ? "Opening Hina" : "Link Hina account"}
        </Button>
      )}
    </Panel>
  );
};

export default HinaLinkPanel;
