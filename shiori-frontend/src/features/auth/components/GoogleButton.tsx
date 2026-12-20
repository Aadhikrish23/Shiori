import { useEffect, useState } from "react";
import { FcGoogle } from "react-icons/fc";
import Button from "../../../shared/ui/components/Button";

/** "Continue with Google": a full-page trip to the backend, which redirects to Google and back to the dashboard. */
const GoogleButton = ({ disabled }: { disabled?: boolean }) => {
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
      variant="secondary"
      className="w-full"
      disabled={disabled}
      loading={opening}
      onClick={() => {
        setOpening(true);
        window.location.href = `${import.meta.env.VITE_API_BASE_URL}/auth/google`;
      }}
    >
      {!opening && <FcGoogle size={18} aria-hidden="true" />}
      {opening ? "Opening Google" : "Continue with Google"}
    </Button>
  );
};

export default GoogleButton;
