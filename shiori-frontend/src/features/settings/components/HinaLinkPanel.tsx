import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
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
      <Button
        variant="secondary"
        loading={opening}
        onClick={() => {
          setOpening(true);
          window.location.href = `${import.meta.env.VITE_API_BASE_URL}/auth/hina?link=1`;
        }}
      >
        {opening ? "Opening Hina" : "Link Hina account"}
      </Button>
    </Panel>
  );
};

export default HinaLinkPanel;
