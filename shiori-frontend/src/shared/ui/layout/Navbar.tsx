import { LogOut, Menu } from "lucide-react";
import { useAuth } from "../../../features/auth/hooks/useAuth";
import Button from "../components/Button";
import ThemeToggle from "../components/ThemeToggle";
import Wordmark from "../components/Wordmark";

/** Top bar: the menu button and brand on phones, the signed-in address, theme toggle and sign out everywhere. */
const Navbar = ({ onOpenMenu }: { onOpenMenu: () => void }) => {
  const { user, logout } = useAuth();

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-rail md:bg-bg">
      {/* The same measure and gutters as <main>, so the address and Sign out end on the right edge of the content. */}
      <div className="mx-auto flex h-full w-full max-w-[1120px] items-center justify-between gap-3 px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-1 md:hidden">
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
          {user?.email && <span className="hidden min-w-0 truncate text-sm text-muted sm:block">{user.email}</span>}
          <ThemeToggle />
          <Button variant="ghost" size="sm" className="sm:-mr-3" onClick={logout}>
            <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="hidden sm:inline">Sign out</span>
            <span className="sr-only sm:hidden">Sign out</span>
          </Button>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
