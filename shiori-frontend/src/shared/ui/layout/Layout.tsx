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
 * Inside a host page the shell fills the host's content area (height of the app's root, not of the viewport) and the
 * column beside the rail is its own scroll container, so the host's page does not get a second scrollbar.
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
    <div className={hosted ? "flex h-full min-h-0 bg-bg" : "min-h-screen bg-bg md:flex"}>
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

      <div className={hosted ? "min-w-0 flex-1 overflow-y-auto" : "min-w-0 flex-1"} data-shiori-scroll={hosted ? "" : undefined}>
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
