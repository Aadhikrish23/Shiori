import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import { providers, startUrl } from "../providers";
import type { ProviderConfig } from "../providers";

interface Props {
  provider?: ProviderConfig;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
}

/** "Add Gmail mailbox": a full-page trip to the backend, which redirects to Google and back to Settings. */
const AddMailboxButton = ({ provider = providers[0], variant = "primary", size = "sm" }: Props) => {
  const [opening, setOpening] = useState(false);

  // Coming back with the browser's Back button can restore this page from the back/forward cache with the
  // button still busy; a restored page is a fresh start.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setOpening(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  return (
    <Button
      variant={variant}
      size={size}
      loading={opening}
      onClick={() => {
        setOpening(true);
        window.location.href = startUrl(provider);
      }}
    >
      {!opening && <Plus size={16} strokeWidth={1.75} aria-hidden="true" />}
      {opening ? "Opening Google" : provider.addLabel}
    </Button>
  );
};

export default AddMailboxButton;
