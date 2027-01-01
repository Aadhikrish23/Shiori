import { useEffect, useState } from "react";
import { useAuthStore } from "../../../store/authStore";
import { useHostedRoot } from "../../../plugin/useHostedRoot";
import { useSkipLink } from "../../../plugin/useSkipLink";
import Dialog from "../components/Dialog";
import Notice from "../components/Notice";
import Navbar from "./Navbar";
import Sidebar from "./Sidebar";
import SidebarNav from "./SidebarNav";

/**
 * App shell: skip link, navigation rail (drawer under 768 px), top bar, and one main landmark.
 * Pages render inside <main id="main">; they supply their own h1/h2.
 * Inside a host page the rail shows from 1024 px, not 768 px: the host has its own rail, and the page needs room beside both.
 * Inside a host page the shell is at least as tall as the host's content area and grows with the page; it has no scroll
 * container of its own (a host may be one that scrolls the window, as the Hina shell does, or one that scrolls its own
 * content area, and the app must work in both). The rail and the top bar are sticky, so they stay in view whichever
 * element scrolls.
 */
const Layout = ({ children }: { children: React.ReactNode }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const signOutError = useAuthStore((s) => s.signOutError);
  const hosted = useHostedRoot() !== undefined;
  const { id: mainId, href: skipHref, onClick: onSkip, attachMain } = useSkipLink();

  // The drawer only exists below 768 px: close it if the viewport grows past that (rotation, resizing).
  useEffect(() => {
    const wide = window.matchMedia(hosted ? "(min-width: 1024px)" : "(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMenuOpen(false);
    };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, [hosted]);

  return (
    <div className={hosted ? "flex min-h-screen flex-1 bg-bg" : "min-h-screen bg-bg md:flex"}>
      <a
        href={skipHref}
        onClick={onSkip}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-accent focus:px-4 focus:py-2 focus:text-base focus:font-medium focus:text-accent-ink"
      >
        Skip to main content
      </a>

      <Sidebar />

      <Dialog open={menuOpen} onClose={() => setMenuOpen(false)} title="Navigation" variant="drawer" hideTitle>
        <SidebarNav onNavigate={() => setMenuOpen(false)} />
      </Dialog>

      <div className="min-w-0 flex-1">
        <Navbar onOpenMenu={() => setMenuOpen(true)} />
        <main id={mainId} ref={attachMain} tabIndex={-1} className="mx-auto w-full max-w-[1120px] px-4 py-6 outline-none md:px-6 md:py-8">
          {signOutError && (
            <Notice tone="danger" className="mb-6">
              {signOutError}
            </Notice>
          )}
          {children}
        </main>
      </div>
    </div>
  );
};

export default Layout;
