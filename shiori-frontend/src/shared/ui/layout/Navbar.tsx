import { LogOut, Menu } from "lucide-react";
import { useContext } from "react";
import { useAuth } from "../../../features/auth/hooks/useAuth";
import Button from "../components/Button";
import ThemeToggle from "../components/ThemeToggle";
import Wordmark from "../components/Wordmark";
import { PluginContext } from "../../../plugin/PluginContext";
import { useHostedRoot } from "../../../plugin/useHostedRoot";

/**
 * Top bar: the menu button and brand on phones, the signed-in address, theme toggle and sign out everywhere. Hosted by
 * Hina (token mode) the host owns the session, so there is no sign out here.
 */
const Navbar = ({ onOpenMenu }: { onOpenMenu: () => void }) => {
  const { user, logout } = useAuth();
  const hostOwnsSession = useContext(PluginContext).mode === "token";
  // The rail and its menu button follow the width of the window; inside a host (which has a rail of its own) the app
  // keeps its rail for wide windows only, so the page still has room beside two rails.
  const hosted = useHostedRoot() !== undefined;

  return (
    <header className={hosted ? "sticky top-0 z-30 h-14 border-b border-line bg-rail lg:bg-bg" : "sticky top-0 z-30 h-14 border-b border-line bg-rail md:bg-bg"}>
      {/* The same measure and gutters as <main>, so the address and Sign out end on the right edge of the content. */}
      <div className="mx-auto flex h-full w-full max-w-[1120px] items-center justify-between gap-3 px-4 md:px-6">
        <div className={hosted ? "flex min-w-0 items-center gap-1 lg:hidden" : "flex min-w-0 items-center gap-1 md:hidden"}>
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Open navigation"
            aria-haspopup="dialog"
            className="-ml-2 inline-flex size-11 items-center justify-center rounded-control text-ink hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)]"
          >
            <Menu size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <Wordmark />
        </div>
  
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {/* Hina's account has no email of its own on this side (GET /me answers null), so the host's display name stands in. */}
          {(user?.email ?? (hostOwnsSession ? user?.displayName : null)) && (
            <span className="hidden min-w-0 truncate text-sm text-muted sm:block">{user?.email ?? user?.displayName}</span>
          )}
          <ThemeToggle />
          {!hostOwnsSession && (
            <Button variant="ghost" size="sm" className="sm:-mr-3" onClick={logout}>
              <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Sign out</span>
              <span className="sr-only sm:hidden">Sign out</span>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
};

export default Navbar;
