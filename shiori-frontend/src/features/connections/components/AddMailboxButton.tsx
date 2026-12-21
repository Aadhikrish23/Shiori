import { Plus } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import { PluginContext } from "../../../plugin/PluginContext";
import { startConnect } from "../../../services/connectionService";
import { googleConsentUrl } from "../googleUrl";
import { providers, startUrl } from "../providers";
import type { ProviderConfig } from "../providers";

interface Props {
  provider?: ProviderConfig;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
}

/**
 * "Add Gmail mailbox". Standalone ("redirect"): a full-page trip to the backend, which redirects to Google and back to
 * Settings. Inside Hina ("link"): the backend is asked for the Google URL first (no session cookie, so the page cannot be
 * sent to a backend route), and the browser goes there; Google sends it back to the shell page that finishes the connect.
 */
const AddMailboxButton = ({ provider = providers[0], variant = "primary", size = "sm" }: Props) => {
  const link = useContext(PluginContext).connect === "link";
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  // Coming back with the browser's Back button can restore this page from the back/forward cache with the
  // button still busy; a restored page is a fresh start.
  useEffect(() => {
    mounted.current = true;
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setOpening(false);
    };
    window.addEventListener("pageshow", reset);
    return () => {
      mounted.current = false;
      window.removeEventListener("pageshow", reset);
    };
  }, []);

  const openGoogle = async () => {
    setOpening(true);
    setFailed(false);
    try {
      const target = googleConsentUrl(await startConnect());
      if (!target) throw new Error("not a Google URL");
      window.location.assign(target); // the button stays busy: the browser is on its way to Google
    } catch {
      if (!mounted.current) return;
      setOpening(false);
      setFailed(true);
    }
  };

  const button = (
    <Button
      variant={variant}
      size={size}
      loading={opening}
      onClick={() => {
        if (link) {
          void openGoogle();
          return;
        }
        setOpening(true);
        window.location.href = startUrl(provider);
      }}
    >
      {!opening && <Plus size={16} strokeWidth={1.75} aria-hidden="true" />}
      {opening ? "Opening Google" : provider.addLabel}
    </Button>
  );
  if (!link) return button;

  return (
    <div className="flex flex-col items-start gap-1.5">
      {button}
      {failed && (
        <p role="alert" className="max-w-xs text-sm text-danger">
          Could not open Google. Nothing was changed. Try again.
        </p>
      )}
    </div>
  );
};

export default AddMailboxButton;
