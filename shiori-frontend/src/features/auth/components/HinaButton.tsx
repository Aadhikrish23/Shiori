import { useEffect, useState } from "react";
import Button from "../../../shared/ui/components/Button";
import { useHinaSignIn } from "../hooks/useHinaSignIn";

/** "Continue with Hina": a full-page trip to the backend, which redirects to Hina and back to the dashboard. */
const HinaButton = ({ disabled }: { disabled?: boolean }) => {
  const [opening, setOpening] = useState(false);
  const offered = useHinaSignIn();

  // Same as GoogleButton: a page restored from the back/forward cache is a fresh start.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setOpening(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  if (!offered) return null;

  return (
    <Button
      variant="secondary"
      className="mt-3 w-full"
      disabled={disabled}
      loading={opening}
      onClick={() => {
        setOpening(true);
        window.location.href = `${import.meta.env.VITE_API_BASE_URL}/auth/hina`;
      }}
    >
      {opening ? "Opening Hina" : "Continue with Hina"}
    </Button>
  );
};

export default HinaButton;
